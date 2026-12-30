// RPC implementations. meute is reached only through runAllowlisted, files only through safefs;
// only decide() writes, and only by running meute. Every function answers with an envelope and never throws.
import { createHash } from "node:crypto";
import type {
  ApiError, DecisionResult, Envelope, FindingDetail, FindingsData, HealthData, ReadinessData, ReportPage, ResultsData, RunStatusData,
} from "../shared/contracts";
import { decisionProblem, type DecisionRequest } from "../shared/decisions";
import { parseFindingId } from "../shared/validate";
import type { FleetConfig } from "./config";
import {
  extractFindingExcerpt, parseDecision, unsure, parseFindings, parseHealth, parseLockInfo, parseLogLine, parsePlanMarks,
  parsePlanQueue, parseReadiness, parseResults, reportPages, type Result,
} from "./parsers";
import { runAllowlisted, type RunOutcome } from "./runner";
import { readLockInfo, readPlanMarks, readPlanQueue, readReportFile, tailLog, type FsError } from "./safefs";

const now = () => new Date().toISOString();
const success = <T>(data: T): Envelope<T> => ({ ok: true, observedAt: now(), data });
const failure = (error: ApiError): Envelope<never> => ({ ok: false, observedAt: now(), error });
const fromResult = <T>(result: Result<T>): Envelope<T> => (result.ok ? success(result.data) : failure(result.error));
const fromFs = (error: FsError): ApiError => ({ code: error.code, message: error.message });
/** Configured paths that may appear in meute's text; redacted whole even if they contain spaces. */
const knownPaths = (config: FleetConfig): string[] =>
  [config.meuteRoot, config.readinessRecordPath, config.readinessPolicyPath, config.xdgRuntimeDir]
    .filter((path): path is string => typeof path === "string" && path !== "");
const fromRun = (outcome: Extract<RunOutcome, { ok: false }>): ApiError => ({ code: outcome.code, message: outcome.message });

export async function listFindings(config: FleetConfig): Promise<Envelope<FindingsData>> {
  const outcome = await runAllowlisted(config, "findings_list");
  if (!outcome.ok) return failure(fromRun(outcome));
  const parsed = parseFindings(outcome.stdout, outcome.stderr, knownPaths(config));
  if (!parsed.ok) return fromResult(parsed);
  return success({ ...parsed.data, decisions: config.allowDecisions === true, promote: config.allowPromote === true });
}

/** Where each tier-3 ticket stands (`meute results --json`). Read-only; the checks are a snapshot, not live CI. */
export async function listResults(config: FleetConfig): Promise<Envelope<ResultsData>> {
  const outcome = await runAllowlisted(config, "results_list");
  if (!outcome.ok) {
    // `results` only exists in Meute from ec8a523; an older one answers "unknown command" with exit 1.
    if (outcome.code === "exit_nonzero") {
      return failure({ code: "exit_nonzero", message: `${outcome.message}. This view needs a Meute with \`meute results\` (from ec8a523).` });
    }
    return failure(fromRun(outcome));
  }
  return fromResult(parseResults(outcome.stdout, knownPaths(config)));
}

/** Records one decision through meute, which checks the revision and the request key itself. */
export async function decide(config: FleetConfig, input: DecisionRequest): Promise<Envelope<DecisionResult>> {
  if (config.allowDecisions !== true) {
    return failure({ code: "disabled", message: "Dismiss and resolve are turned off in the plugin settings" });
  }
  const problem = decisionProblem(input);
  const ref = parseFindingId(input.id);
  if (problem !== null || !ref) return failure({ code: "invalid_input", message: problem ?? "Invalid finding id" });
  const outcome = await runAllowlisted(config, input.action === "dismiss" ? "decide_dismiss" : "decide_resolve", {
    id: `${ref.repo}/${ref.name}`,
    finding: String(ref.n),
    key: input.requestKey,
    revision: input.expectedRevision,
    ...(input.reason !== "" ? { reason: input.reason } : {}),
    ...(input.note !== "" ? { note: input.note } : {}),
    ...(input.pr !== "" ? { pr: input.pr } : {}),
  });
  if (!outcome.ok) {
    // These mean meute ran and may have written before it was stopped or crashed.
    if (outcome.ran || ["timeout", "truncated", "exit_nonzero"].includes(outcome.code)) return success(unsure(outcome.message));
    return failure(fromRun(outcome));
  }
  return success(parseDecision(outcome.exitCode, outcome.stdout, input, knownPaths(config)));
}

export async function getFinding(config: FleetConfig, input: { id: string }): Promise<Envelope<FindingDetail>> {
  const ref = parseFindingId(input.id);
  if (!ref) return failure({ code: "invalid_input", message: "Invalid finding id" });
  const file = await readReportFile(config.meuteRoot, ref.repo, ref.name);
  if (!file.ok) return failure(fromFs(file));
  const excerpt = extractFindingExcerpt(file.text, ref.n);
  if (!excerpt.ok) return failure(excerpt.error);
  return success({ ...excerpt.data, id: input.id });
}

/** One page of the whole report the finding is in. Like getFinding it reads the file: `meute show` marks the report read. */
export async function getReport(config: FleetConfig, input: { id: string; page: number }): Promise<Envelope<ReportPage>> {
  const ref = parseFindingId(input.id);
  if (!ref) return failure({ code: "invalid_input", message: "Invalid finding id" });
  if (!Number.isSafeInteger(input.page) || input.page < 1) return failure({ code: "invalid_input", message: "Invalid page number" });
  const file = await readReportFile(config.meuteRoot, ref.repo, ref.name);
  if (!file.ok) return failure(fromFs(file));
  // Only a report that has this finding: an id with a made-up number must not open any other report.
  const finding = extractFindingExcerpt(file.text, ref.n);
  if (!finding.ok) return failure(finding.error);
  const pages = reportPages(file.text);
  const text = pages[input.page - 1];
  if (text === undefined) return failure({ code: "not_found", message: "The report has no such page" });
  const digest = createHash("sha256").update(file.text).digest("hex");
  return success({ text, page: input.page, pages: pages.length, digest });
}

export async function readiness(config: FleetConfig): Promise<Envelope<ReadinessData>> {
  const { readinessRecordPath: record, readinessPolicyPath: policy } = config;
  if (!record || !policy) {
    return failure({ code: "not_configured", message: "Set the readiness record and owner policy paths in the plugin settings" });
  }
  const outcome = await runAllowlisted(config, "readiness_validate", { record, policy });
  if (!outcome.ok) return failure(fromRun(outcome));
  return fromResult(parseReadiness(outcome.exitCode, outcome.stdout, knownPaths(config)));
}

export async function health(config: FleetConfig): Promise<Envelope<HealthData>> {
  const outcome = await runAllowlisted(config, "health");
  if (!outcome.ok) return failure(fromRun(outcome));
  const result = parseHealth(outcome.exitCode, outcome.stdout, outcome.stderr, knownPaths(config));
  // Only a healthy verdict needs the positive signal; reported problems stand on their own. The
  // signal is the runner's own report that THIS child got XDG_RUNTIME_DIR (M3), never a second probe.
  if (result.ok && result.data.state === "healthy" && !outcome.runtime.ok) {
    return success({ state: "unknown", problems: [outcome.runtime.message] });
  }
  return fromResult(result);
}

export async function runStatus(config: FleetConfig, input: { lines: number }): Promise<Envelope<RunStatusData>> {
  const root = config.meuteRoot;
  const [lockFile, logTail, queueFile] = await Promise.all([
    readLockInfo(root),
    tailLog(root, { lines: input.lines }),
    readPlanQueue(root),
  ]);

  const lock: RunStatusData["lock"] = lockFile.ok
    ? parsed(parseLockInfo(lockFile.text))
    : lockFile.code === "not_found"
      ? { ok: true, data: { state: "none" } }
      : { ok: false, error: fromFs(lockFile) };

  const log: RunStatusData["log"] = logTail.ok
    ? {
        ok: true,
        data: {
          size: logTail.size,
          partial: logTail.partial,
          entries: logTail.lines.flatMap((line) => parseLogLine(line) ?? []),
        },
      }
    : logTail.code === "not_found"
      ? { ok: true, data: { size: 0, partial: false, entries: [] } }
      : { ok: false, error: fromFs(logTail) };

  // After the queue: Meute replaces that first and then removes the marks, so old marks are hardly ever read with a new plan.
  const marksFile = await readPlanMarks(root);
  const marks = marksFile.ok ? parsePlanMarks(marksFile.text) : marksFile.code === "not_found" ? new Set<string>() : null;
  const queue: RunStatusData["queue"] = queueFile.ok
    ? parsed(parsePlanQueue(queueFile.text, marks, knownPaths(config)))
    : queueFile.code === "not_found"
      ? { ok: true, data: { present: false, size: 0, names: [], unreadable: 0, attempted: 0 } }
      : { ok: false, error: fromFs(queueFile) };

  return success({ lock, log, queue });
}

function parsed<T>(result: Result<T>): { ok: true; data: T } | { ok: false; error: ApiError } {
  return result.ok ? { ok: true, data: result.data } : { ok: false, error: result.error };
}
