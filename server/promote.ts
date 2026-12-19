// Promote one finding to a Meute ticket. The write is `meute promote <report> -f <n>`, which has no
// request key, no expected revision and no JSON, and which can fail AFTER it wrote. So this module
// supplies the guards Meute lacks, and fails closed:
//  - the setting is checked first, before anything is resolved or spawned;
//  - the revision the operator looked at must still be the finding's revision, and the finding must
//    still be `new`, or nothing is spawned (the revision changes once promote succeeds, so it is the
//    idempotency token: a second send of the same request reads as stale);
//  - one promote per finding at a time in this process;
//  - an answer is read from a fixed table of Meute's own wording, never echoed: stderr is untrusted
//    text that carries host paths and report content;
//  - "recorded" needs Meute's ticket line AND a re-read showing the finding actioned with a new
//    revision. Everything else that might have written is "indeterminate", which offers no retry.
// A second writer (meute web, the CLI) can still race between the check and Meute's own lock: a
// documented limit, see docs/proposals/promote.md.
import type { Envelope, FindingsData, PromoteResult } from "../shared/contracts";
import { parseFindingId } from "../shared/validate";
import { isTicketId, promoteProblem, type PromoteRequest } from "../shared/promote";
import type { FleetConfig } from "./config";
import { listFindings } from "./fleet";
import { runAllowlisted } from "./runner";

const now = () => new Date().toISOString();
const done = (data: PromoteResult): Envelope<PromoteResult> => ({ ok: true, observedAt: now(), data });
const result = (outcome: PromoteResult["outcome"], message: string, extra: Partial<PromoteResult> = {}): Envelope<PromoteResult> =>
  done({ outcome, unpicked: false, message, ...extra });

const STALE = "This finding changed since you opened it, or is no longer new. Nothing was written. Reload and look again.";
const INDETERMINATE = "Meute may or may not have written a ticket. Do not promote again. Check state/tickets.yaml on the Meute host.";

// Meute (ec8a523) writes these to stderr, one per line, each starting with "meute: ".
const TICKET_LINE = /^meute: ticket ([A-Z0-9]{1,16}-[0-9]{1,6}) written to state\/tickets\.yaml \(specced: true\)$/m;
const UNPICKED_LINE = /^meute: WARNING: .* has no task wired to draft specced tickets -- [A-Z0-9]{1,16}-[0-9]{1,6} will sit unpicked$/m;
/** Exit 1 refusals made BEFORE anything is written; checked only when no ticket line was printed. */
const REFUSALS: ReadonlyArray<readonly [RegExp, PromoteResult["outcome"], string]> = [
  [/^meute: promote: a run holds the lock; try again shortly$/m, "retry",
    "Meute is busy with a run. Nothing was written. Try again shortly."],
  [/^meute: promote: \S+ is a GitHub triage report /m, "refused",
    "This finding is from a GitHub triage report and cannot become a ticket. Resolve or dismiss it instead."],
  [/^meute: promote: [0-9]+ tier-3 drafts already in flight \(cap [0-9]+\);/m, "refused",
    "Meute already has the maximum number of fixes in flight. Nothing was written."],
  [/^meute: promote: no finding [0-9]+ in \S+$/m, "stale", STALE],
  [/^meute: no such report: \S+$/m, "stale", STALE],
  [/^meute: promote: could not write the ticket$/m, "refused",
    "Meute could not write the ticket. The repo may not be enrolled in the Meute manifest. Nothing was written."],
];

const inFlight = new Set<string>();

/** Re-reads the list; the finding as Meute shows it now, or why not. */
async function look(config: FleetConfig, id: string): Promise<{ ok: true; finding: FindingsData["findings"][number] | undefined } | { ok: false; error: Extract<Envelope<never>, { ok: false }> }> {
  const list = await listFindings(config);
  if (!list.ok) return { ok: false, error: list };
  return { ok: true, finding: list.data.findings.find((entry) => entry.id === id) };
}

export async function promote(config: FleetConfig, input: PromoteRequest): Promise<Envelope<PromoteResult>> {
  if (config.allowPromote !== true) {
    return { ok: false, observedAt: now(), error: { code: "disabled", message: "Promoting findings is turned off in the plugin settings" } };
  }
  const ref = parseFindingId(input.id);
  const problem = promoteProblem(input);
  if (problem !== null || !ref) {
    return { ok: false, observedAt: now(), error: { code: "invalid_input", message: problem ?? "Invalid finding id" } };
  }
  if (inFlight.has(input.id)) return result("refused", "A promotion of this finding is already running. Nothing more was sent.");
  inFlight.add(input.id);
  try {
    const before = await look(config, input.id);
    if (!before.ok) return before.error;
    if (!before.finding || before.finding.state !== "new" || before.finding.revision !== input.expectedRevision) {
      return result("stale", STALE);
    }
    const outcome = await runAllowlisted(config, "promote_ticket", { id: `${ref.repo}/${ref.name}`, finding: String(ref.n) });
    if (!outcome.ok) {
      // Meute may have run and written before it was stopped or crashed.
      if (outcome.ran || ["timeout", "truncated", "exit_nonzero"].includes(outcome.code)) return result("indeterminate", INDETERMINATE);
      return { ok: false, observedAt: now(), error: { code: outcome.code, message: outcome.message } };
    }
    const written = TICKET_LINE.exec(outcome.stderr);
    const ticketId = written?.[1];
    if (outcome.exitCode === 0) {
      if (!isTicketId(ticketId)) return result("indeterminate", INDETERMINATE);
      const after = await look(config, input.id);
      const settled = after.ok && after.finding?.state === "actioned" && after.finding.revision !== input.expectedRevision;
      if (!settled) return result("indeterminate", INDETERMINATE, { ticketId });
      const unpicked = UNPICKED_LINE.test(outcome.stderr);
      return result("recorded", unpicked
        ? "Ticket written. No task in this repo drafts tickets, so it will sit unpicked until one is added on the Meute host."
        : "Ticket written. Meute's next weekly run may draft a fix on a local branch. Meute pushes only for a repo set up for that in its manifest, after its review approves, and never merges.", { ticketId, unpicked });
    }
    // Exit 1: a refusal, or a failure after the write. A printed ticket line means the write happened.
    if (written) return result("indeterminate", INDETERMINATE, isTicketId(ticketId) ? { ticketId } : {});
    for (const [pattern, kind, message] of REFUSALS) if (pattern.test(outcome.stderr)) return result(kind, message);
    return result("indeterminate", INDETERMINATE);
  } finally {
    inFlight.delete(input.id);
  }
}
