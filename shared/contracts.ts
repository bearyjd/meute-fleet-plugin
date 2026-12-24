import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { DECISION_ACTIONS, MAX_NOTE_LENGTH, MAX_PR_LENGTH } from "./decisions";
import { isTicketId } from "./promote";
import { RoadmapActionSchema, RoadmapAnswerSchema, RoadmapDataSchema } from "./roadmap";
import { MAX_SPEC } from "./scope";
import {
  isGithubPullUrl, isHeadSha, MAX_RESULTS, RESULT_CHECKS, RESULT_OUTCOMES, RESULT_PHASES, RESULT_STAGES, RESULT_TEXT_MAX,
  RESULT_VERDICTS,
} from "./results";

export const ERROR_CODES = [
  "not_configured",
  "invalid_config",
  "invalid_input",
  "not_found",
  "unsafe_path",
  "too_large",
  "unavailable",
  "timeout",
  "truncated",
  "exit_nonzero",
  "malformed",
  "unsupported_version",
  "disabled",
  "internal",
  // Managed run controls: Meute's stable refusal codes, each with its own plain message.
  "writes_disabled",
  "credential_refused",
  "fleet_held",
  "run_active",
  "systemd_too_old",
  "key_conflict",
  "selection_consumed",
  "selection_changed",
  "selection_inactive",
  "container_run",
  "run_not_unconfirmed",
  "evidence_unavailable",
  // Weekly budget control.
  "budget_changed",
  "budget_unwritable",
  "budget_refused",
  // Repo picker.
  "scope_changed",
  "scope_unwritable",
  "scope_refused",
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export const ApiErrorSchema = z.object({
  code: z.enum(ERROR_CODES),
  // Never contains an absolute host path or environment value.
  message: z.string(),
  // Set only on an "Unsafe configuration" refusal that fleet.permissions.fix may help with.
  fixable: z.boolean().optional(),
});
export type ApiError = z.infer<typeof ApiErrorSchema>;

/** Every RPC answers with an envelope so a failure is data, not a thrown error. */
export function envelope<T extends z.ZodType>(data: T) {
  return z.discriminatedUnion("ok", [
    z.object({ ok: z.literal(true), observedAt: z.string(), data }),
    z.object({ ok: z.literal(false), observedAt: z.string(), error: ApiErrorSchema }),
  ]);
}
export type Envelope<T> =
  | { ok: true; observedAt: string; data: T }
  | { ok: false; observedAt: string; error: ApiError };

export const FindingSchema = z.object({
  id: z.string(),
  report: z.string(),
  n: z.number().int(),
  repo: z.string(),
  severity: z.string(),
  title: z.string(),
  location: z.string().default(""),
  state: z.string(),
  inherited: z.string().default(""),
  verdict: z.string().default(""),
  pr: z.string().default(""),
  // Empty with a Meute that cannot record a decision safely.
  revision: z.string().default(""),
});
export type Finding = z.infer<typeof FindingSchema>;

export const FindingsDataSchema = z.object({
  findings: z.array(FindingSchema),
  // Reports meute could not read; the inbox is incomplete when this is above zero.
  skipped: z.number().int(),
  // True only when the operator has turned actions on in the settings.
  decisions: z.boolean().default(false),
  // True only when the operator has turned "promote a finding to a ticket" on.
  promote: z.boolean().default(false),
});
export type FindingsData = z.infer<typeof FindingsDataSchema>;

export const FindingDetailSchema = z.object({
  id: z.string(),
  severity: z.string(),
  title: z.string(),
  excerpt: z.string(),
  truncated: z.boolean(),
});
export type FindingDetail = z.infer<typeof FindingDetailSchema>;

export const ReportPageSchema = z.object({
  text: z.string(),
  page: z.number().int(),
  pages: z.number().int(),
  // SHA-256 of the raw report: a different one means the file changed since the last page.
  digest: z.string(),
});
export type ReportPage = z.infer<typeof ReportPageSchema>;

export const ReadinessCheckSchema = z.object({
  check: z.string(),
  status: z.string(),
  reason: z.string(),
  purpose: z.string().optional(),
  detail: z.string().optional(),
});
export type ReadinessCheck = z.infer<typeof ReadinessCheckSchema>;

export const ReadinessDataSchema = z.object({
  // Anything other than a consistent exit 0 plus status "ready" is never reported as ready.
  verdict: z.enum(["ready", "pending", "invalid"]),
  exitCode: z.number().int(),
  version: z.number().int(),
  scope: z.record(z.string(), z.string()).optional(),
  checks: z.array(ReadinessCheckSchema),
  meuteObservedAt: z.string().optional(),
});
export type ReadinessData = z.infer<typeof ReadinessDataSchema>;

export const HealthDataSchema = z.object({
  // "unknown" covers every outcome that is not a clean exit 0 with empty output.
  state: z.enum(["healthy", "unhealthy", "unknown"]),
  problems: z.array(z.string()),
});
export type HealthData = z.infer<typeof HealthDataSchema>;

export const LogEntrySchema = z.object({
  time: z.string(),
  fields: z.record(z.string(), z.string()),
});
export type LogEntry = z.infer<typeof LogEntrySchema>;

export const LockSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("none") }),
  z.object({
    state: z.literal("info"),
    pid: z.number().int().nullable(),
    alive: z.boolean().nullable(),
    startedAt: z.string(),
    slot: z.string(),
    key: z.string(),
  }),
]);

export const QueueSchema = z.object({
  present: z.boolean(),
  /** Every entry in the file, the unreadable ones included. */
  size: z.number().int(),
  /** The first entries not attempted yet; when `attempted` is null, the first of all. */
  names: z.array(z.string()),
  unreadable: z.number().int(),
  /** How many Meute has attempted, whatever came of it. Null when that is not known: its marks could not be read, or the server is older. */
  attempted: z.number().int().nullable().default(null),
});

const part = <T extends z.ZodType>(data: T) =>
  z.discriminatedUnion("ok", [
    z.object({ ok: z.literal(true), data }),
    z.object({ ok: z.literal(false), error: ApiErrorSchema }),
  ]);

export const RunStatusDataSchema = z.object({
  lock: part(LockSchema),
  log: part(
    z.object({
      size: z.number().int(),
      entries: z.array(LogEntrySchema),
      partial: z.boolean(),
    }),
  ),
  queue: part(QueueSchema),
});
export type RunStatusData = z.infer<typeof RunStatusDataSchema>;

const empty = z.object({});

export const listFindingsRpc = defineRpc({
  name: "fleet.findings.list",
  input: empty,
  output: envelope(FindingsDataSchema),
});
export const getFindingRpc = defineRpc({
  name: "fleet.finding.get",
  input: z.object({ id: z.string().max(300) }),
  output: envelope(FindingDetailSchema),
});
/** The whole report behind a finding, one page at a time. The client names a finding, never a file. */
export const getReportRpc = defineRpc({
  name: "fleet.report.get",
  input: z.object({ id: z.string().max(300), page: z.number().int().min(1) }).strict(),
  output: envelope(ReportPageSchema),
});
export const readinessRpc = defineRpc({
  name: "fleet.readiness.get",
  input: empty,
  output: envelope(ReadinessDataSchema),
});
export const healthRpc = defineRpc({
  name: "fleet.health.get",
  input: empty,
  output: envelope(HealthDataSchema),
});
export const runStatusRpc = defineRpc({
  name: "fleet.run.status",
  input: z.object({ lines: z.number().int().min(1).max(100).default(20) }),
  output: envelope(RunStatusDataSchema),
});

export const DecisionResultSchema = z.object({
  // recorded: written (replayed: it already was). stale, conflict, invalid: nothing was written.
  // retry: it may or may not have been written; send the SAME request again.
  // indeterminate: Meute cannot tell; check on the Meute host.
  outcome: z.enum(["recorded", "stale", "retry", "indeterminate", "conflict", "invalid"]),
  replayed: z.boolean().default(false),
  message: z.string(),
});
export type DecisionResult = z.infer<typeof DecisionResultSchema>;

/** Finding decisions are disabled unless the settings turn actions on. */
export const decideRpc = defineRpc({
  name: "fleet.finding.decide",
  input: z.object({
    id: z.string().max(300),
    action: z.enum(DECISION_ACTIONS),
    reason: z.string().max(40),
    note: z.string().max(MAX_NOTE_LENGTH),
    pr: z.string().max(MAX_PR_LENGTH),
    expectedRevision: z.string().max(80),
    requestKey: z.string().max(128),
  }),
  output: envelope(DecisionResultSchema),
});

export const PromoteResultSchema = z.object({
  // recorded: Meute wrote a ticket AND the finding reads as actioned afterwards.
  // stale: the finding is not the one that was on screen; nothing was written.
  // refused: Meute refused; nothing was written.
  // retry: Meute was busy; nothing was written, the same request is safe to send again.
  // indeterminate: a ticket may or may not exist. There is no retry: a blind retry makes a second ticket.
  outcome: z.enum(["recorded", "stale", "refused", "retry", "indeterminate"]),
  ticketId: z.string().refine(isTicketId).optional(),
  // Meute warned that no task in this repo consumes tickets, so the ticket will sit.
  unpicked: z.boolean().default(false),
  message: z.string(),
});
export type PromoteResult = z.infer<typeof PromoteResultSchema>;

/** Disabled unless the settings turn promoting on. Meute has no request key for it: see docs/proposals/promote.md. */
export const promoteRpc = defineRpc({
  name: "fleet.finding.promote",
  input: z.object({
    id: z.string().max(300),
    expectedRevision: z.string().max(80),
  }).strict(),
  output: envelope(PromoteResultSchema),
});

export const ManagedIdSchema = z.string().regex(/^[a-f0-9]{32}$/);
export const MANAGED_PHASES = ["launching", "running", "stopping", "stopped", "finished", "unconfirmed"] as const;
// A stopped run carries one of two proofs: the unit was stopped and its cgroup drained, or it was
// never admitted (a launching run closed directly: evidence "admission-closed", no unit at all).
// Unknown extra fields (invocation, job, boot...) are ignored; anything else is not a proof.
const ManagedProofSchema = z.union([
  z.object({ result: z.literal("done"), cgroup_empty: z.literal(true) }),
  z.object({
    evidence: z.literal("admission-closed"),
    operator: z.string().max(64).optional(),
    observed_at: z.number().int().optional(),
  }),
]);
const ManagedReconciliationSchema = z.object({
  operator: z.string().max(64),
  evidence: z.enum(["admission-closed", "cgroup-drained", "same-host-reboot"]),
  observed_at: z.number().int(),
});
const managedRunShape = {
  id: ManagedIdSchema,
  origin: z.enum(["manual", "scheduled"]),
  slot: z.enum(["daily", "weekly"]),
  can_stop: z.boolean(),
  exit_code: z.number().int().nullable(),
  reason: z.string().max(500).nullable(),
  scratch_cleanup_pending: z.boolean(),
  fleet_hold: z.boolean().default(false),
  // Additive in newer Meute: the stopped run's unit is not retired yet. Absent or odd reads as false.
  retire_pending: z.boolean().catch(false),
};
/** A run as the plugin acts on it. Write results must carry one of the known phases. */
export const ManagedRunSchema = z.object({
  ...managedRunShape,
  phase: z.enum([...MANAGED_PHASES, "unknown"]),
  proof: ManagedProofSchema.nullable(),
  reconciliation: ManagedReconciliationSchema.nullable().default(null),
}).refine((run) => run.phase !== "stopped" || run.proof !== null);
export type ManagedRun = z.infer<typeof ManagedRunSchema>;

/** Rows of the list are read one by one: a phase this plugin does not know is shown, never acted on. */
export const ManagedListRowSchema = z.object({
  ...managedRunShape,
  phase: z.string().max(64),
  proof: z.unknown().optional(),
  reconciliation: z.unknown().optional(),
});
export const ManagedKnownRowSchema = ManagedRunSchema.refine((run) => run.phase !== "unknown");

export const ManagedRunsSchema = z.object({
  runs: z.array(ManagedRunSchema),
  // Present only when Meute reports it; an older Meute sends neither.
  truncated: z.boolean().default(false),
  unreadable: z.number().int().min(0).default(0),
  // More live runs than the history cap: all of them are still listed.
  liveOverCap: z.boolean().default(false),
  apiVersion: z.number().int().nullable().default(null),
  canStart: z.boolean(),
  canStop: z.boolean(),
  canReconcile: z.boolean().default(false),
});

export const managedListRpc = defineRpc({
  name: "fleet.managed.list",
  input: empty,
  output: envelope(ManagedRunsSchema),
});
export const managedStartRpc = defineRpc({
  name: "fleet.managed.start",
  input: z.object({ selectionId: ManagedIdSchema }).strict(),
  output: envelope(ManagedRunSchema),
});
export const managedStopRpc = defineRpc({
  name: "fleet.managed.stop",
  input: z.object({ runId: ManagedIdSchema }).strict(),
  output: envelope(ManagedRunSchema),
});

export const managedReconcileRpc = defineRpc({
  name: "fleet.managed.reconcile",
  input: z.object({ runId: ManagedIdSchema }).strict(),
  output: envelope(ManagedRunSchema),
});

/**
 * The widest number a budget answer may carry, in integer digits. The plugin picks this bound itself: Meute caps what
 * `meute budget set` saves (cost 10000, runs 1000), but not a ceiling written into the manifest by hand or a temporary
 * override from `meute policy set`. A wider number is refused as malformed (README, Known limits).
 */
const DIGITS = 15;
const COST = new RegExp(`^[0-9]{1,${DIGITS}}\\.[0-9]{2}$`);
const RUNS = new RegExp(`^[0-9]{1,${DIGITS}}$`);
/**
 * A weekly ceiling as Meute reports it: a kind and its value, or neither. A read is strict about the form: digits
 * only, and exactly two decimals for a cost. A receipt's `new` is the amount the plugin itself sent, so it is never
 * empty, keeps the narrow form, and must be within what Meute lets a person save.
 */
const ceiling = (cost: RegExp, runs: RegExp) => z.object({
  kind: z.enum(["cost", "runs"]).nullable(),
  value: z.string().nullable(),
}).refine((c) => c.kind === null ? c.value === null
  : c.value !== null && (c.kind === "cost" ? cost : runs).test(c.value));
export const BudgetCeilingSchema = ceiling(COST, RUNS);
const SavedCeilingSchema = ceiling(/^[0-9]{1,5}\.[0-9]{2}$/, /^[0-9]{1,4}$/).refine((c) =>
  c.value !== null && Number(c.value) > 0 && Number(c.value) <= (c.kind === "cost" ? 10000 : 1000));
export const BudgetSchema = z.object({
  manifest: BudgetCeilingSchema,
  effective: BudgetCeilingSchema,
  override: z.array(z.string().regex(/^[a-z_]{1,40}$/)).max(4).default([]),
  week: z.string().regex(/^[0-9]{4}-[0-9]{2}$/),
  spent: z.string().regex(COST),
  remaining: z.string().regex(COST).nullable().default(null),
  // Whether the plugin's token carries Meute's separate `budget` scope.
  canSet: z.boolean(),
});
export const BudgetSetSchema = z.object({
  changed: z.boolean(),
  old: BudgetCeilingSchema,
  new: SavedCeilingSchema,
});
export const budgetRpc = defineRpc({
  name: "fleet.managed.budget",
  input: empty,
  output: envelope(BudgetSchema),
});
export const budgetSetRpc = defineRpc({
  name: "fleet.managed.budget.set",
  input: z.object({
    kind: z.enum(["cost", "runs"]),
    amount: z.string().regex(/^[0-9]{1,5}(\.[0-9]{1,2})?$/),
    // What the caller last read ("cost:5.00", "runs:20", "none"): a stale view is refused, not overwritten.
    expect: z.string().regex(new RegExp(`^(none|cost:[0-9]{1,${DIGITS}}\\.[0-9]{2}|runs:[0-9]{1,${DIGITS}})$`)),
  }).strict().refine((i) => i.kind === "cost" ? Number(i.amount) > 0
    : /^[0-9]{1,4}$/.test(i.amount) && Number(i.amount) > 0),
  output: envelope(BudgetSetSchema),
});

const REPO_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const GITHUB_REPO = /^[A-Za-z0-9][A-Za-z0-9_-]*\/[A-Za-z0-9._-]{1,100}$/;
const ScopeIdSchema = z.string().regex(/^(repo:|new:|gh:)[A-Za-z0-9._/-]{1,200}$/);
const amount = z.number().min(0).max(1e9).nullable();
/** One repo Meute works on ("on"), rests ("off"), or could add ("new"). No host path ever reaches the client. */
export const ScopeRepoSchema = z.object({
  id: ScopeIdSchema,
  name: z.string().min(1).max(255),
  state: z.enum(["on", "off", "new"]),
  source: z.enum(["local", "clone", "github"]),
  github: z.string().regex(GITHUB_REPO).nullable(),
  private: z.boolean().nullable(),
  description: z.string().max(400),
  ready: z.boolean(),
  reviews: z.array(z.string().regex(REPO_NAME)).max(50),
  avgCost: amount,
  lastRun: z.string().max(40),
  activity: z.string().max(40),
  rank: z.number().int().min(0),
});
export type ScopeRepo = z.infer<typeof ScopeRepoSchema>;
export const ScopeDataSchema = z.object({
  revision: z.string().regex(/^[0-9a-f]{16}$/),
  writable: z.boolean(),
  // The forced run in progress ("repo/task"), "" for a timer's, null for none.
  running: z.string().max(300).nullable(),
  repos: z.array(ScopeRepoSchema),
  // Rows this plugin could not read: shown as a count, never guessed.
  unreadable: z.number().int().min(0),
  // Whether the plugin's token carries Meute's separate `repos` scope, and its `start` scope.
  canSet: z.boolean(),
  canReview: z.boolean(),
  github: z.object({ account: z.string().max(39).nullable(), loading: z.boolean(), failed: z.boolean(), partial: z.boolean() }),
  capacity: z.object({
    runsPerWeek: amount, limitedBy: z.enum(["timers", "budget", "no-timers", "unknown"]), affordablePerWeek: amount, avgCost: amount,
    spent: z.string().max(20), hostOk: z.boolean(), heldUntil: z.string().max(40).nullable(),
    ceiling: z.object({ kind: z.enum(["cost", "runs"]).nullable(), value: z.string().max(20).nullable() }),
  }),
});
export type ScopeData = z.infer<typeof ScopeDataSchema>;
export const ScopeSetSchema = z.object({
  changed: z.boolean(), enabled: z.array(z.string()), disabled: z.array(z.string()), added: z.array(z.string()),
});
const spec = z.string().trim().min(1).max(MAX_SPEC);
const ScopeSetInputSchema = z.object({
  // What the list was read at: a stale view is refused, not merged.
  expect: z.string().regex(/^[0-9a-f]{16}$/),
  enable: z.array(z.string().regex(REPO_NAME)).max(500),
  disable: z.array(z.string().regex(REPO_NAME)).max(500),
  add: z.array(z.union([
    z.object({ id: ScopeIdSchema, spec, enabled: z.boolean().default(true) }).strict(),
    z.object({ github: z.string().regex(GITHUB_REPO), spec, enabled: z.boolean().default(true) }).strict(),
  ])).max(100),
}).strict();
export type ScopeSetInput = z.infer<typeof ScopeSetInputSchema>;
const RepoReviewInputSchema = z.object({
  name: z.string().regex(REPO_NAME), task: z.string().regex(REPO_NAME), requestKey: z.string().regex(/^[A-Za-z0-9_-]{16,128}$/),
}).strict();
export type RepoReviewInput = z.infer<typeof RepoReviewInputSchema>;
export const scopeRpc = defineRpc({ name: "fleet.managed.repos", input: empty, output: envelope(ScopeDataSchema) });
export const scopeSetRpc = defineRpc({
  name: "fleet.managed.repos.set", input: ScopeSetInputSchema, output: envelope(ScopeSetSchema),
});
export const repoReviewRpc = defineRpc({
  name: "fleet.managed.review", input: RepoReviewInputSchema, output: envelope(ManagedRunSchema),
});

/**
 * One tier-3 ticket as `meute results --json` reports it, in the plugin's own field names. A null is "Meute did not
 * report it", never "none" or "pass". `checks` is the snapshot taken when publish opened the PR, not live CI.
 */
export const ResultSchema = z.object({
  key: z.string().max(RESULT_TEXT_MAX).nullable(),
  repo: z.string().max(RESULT_TEXT_MAX).nullable(),
  ticket: z.string().max(RESULT_TEXT_MAX).nullable(),
  phase: z.enum(RESULT_PHASES),
  stage: z.enum(RESULT_STAGES),
  outcome: z.enum(RESULT_OUTCOMES).nullable(),
  verdict: z.enum(RESULT_VERDICTS).nullable(),
  reviewedHead: z.string().refine(isHeadSha).nullable(),
  branch: z.string().max(RESULT_TEXT_MAX).nullable(),
  prUrl: z.string().refine(isGithubPullUrl).nullable(),
  checks: z.enum(RESULT_CHECKS),
  updated: z.string().max(40).nullable(),
});
export type ResultRow = z.infer<typeof ResultSchema>;

export const ResultsDataSchema = z.object({
  results: z.array(ResultSchema).max(MAX_RESULTS),
  // Meute listed only the newest tickets: more exist.
  truncated: z.boolean(),
  // Rows Meute sent that this plugin could not read (an unknown stage, a malformed field): shown as a count, never guessed.
  unreadable: z.number().int().min(0).max(MAX_RESULTS),
});
export type ResultsData = z.infer<typeof ResultsDataSchema>;

/** The most paths one answer lists; the counts are always the full totals. */
export const MAX_LISTED_PATHS = 200;
const OCTAL_MODE = z.string().regex(/^[0-7]{4}$/);
export const PermissionChangeSchema = z.object({
  // Relative to MEUTE_ROOT, "." for MEUTE_ROOT itself; sanitized and capped.
  path: z.string().max(210),
  kind: z.enum(["file", "directory"]),
  from: OCTAL_MODE,
  to: OCTAL_MODE,
});
export const PERMISSION_REMAINING_REASONS = [
  "owned_by_other_user", "owned_by_root", "symbolic_link", "special_file", "changed_during_fix",
  "not_openable", "multiple_links", "time_budget", "above_root", "path_directory",
] as const;
export const PermissionRemainingSchema = z.object({
  path: z.string().max(210),
  reason: z.enum(PERMISSION_REMAINING_REASONS),
});
export const FixPermissionsDataSchema = z.object({
  mode: z.enum(["preview", "apply"]),
  // True only for an apply call that finished its walk (entries may still be listed as remaining).
  applied: z.boolean(),
  // preview: what would change. apply: what was changed.
  changes: z.array(PermissionChangeSchema).max(MAX_LISTED_PATHS),
  changeCount: z.number().int().min(0),
  // What this action cannot or did not fix: fix these by hand on the host.
  remaining: z.array(PermissionRemainingSchema).max(MAX_LISTED_PATHS),
  remainingCount: z.number().int().min(0),
  // The result of the executable check: after an apply, the one that decides whether the refusal is gone.
  safe: z.boolean(),
  message: z.string(),
});
export type FixPermissionsData = z.infer<typeof FixPermissionsDataSchema>;

/**
 * Removes group/other write bits from what MEUTE_ROOT's code tree refuses for that reason (nothing else).
 * Input is the mode only: what is changed is always found by a fresh scan on the host, never sent by the client.
 */
export const fixPermissionsRpc = defineRpc({
  name: "fleet.permissions.fix",
  input: z.object({ mode: z.enum(["preview", "apply"]) }).strict(),
  output: envelope(FixPermissionsDataSchema),
});

/** Read-only: where each tier-3 ticket stands. No setting gates it, like the findings list. */
export const resultsRpc = defineRpc({
  name: "fleet.results.list",
  input: empty,
  output: envelope(ResultsDataSchema),
});

/** Read-only: the roadmap Meute is delivering, item by item. No setting gates it. */
export const roadmapRpc = defineRpc({
  name: "fleet.roadmap.get",
  input: empty,
  output: envelope(RoadmapDataSchema),
});
/** Disabled unless the settings turn roadmap controls on. */
export const roadmapActRpc = defineRpc({
  name: "fleet.roadmap.act",
  input: RoadmapActionSchema,
  output: envelope(RoadmapAnswerSchema),
});

export const ALL_RPCS = [
  roadmapRpc, roadmapActRpc,
  listFindingsRpc, getFindingRpc, getReportRpc, readinessRpc, healthRpc, runStatusRpc, resultsRpc, decideRpc, promoteRpc,
  managedListRpc, managedStartRpc, managedStopRpc, managedReconcileRpc, budgetRpc, budgetSetRpc, fixPermissionsRpc,
  scopeRpc, scopeSetRpc, repoReviewRpc,
];
