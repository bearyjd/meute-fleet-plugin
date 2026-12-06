import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { DECISION_ACTIONS, MAX_NOTE_LENGTH, MAX_PR_LENGTH } from "./decisions";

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
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export const ApiErrorSchema = z.object({
  code: z.enum(ERROR_CODES),
  // Never contains an absolute host path or environment value.
  message: z.string(),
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
  size: z.number().int(),
  names: z.array(z.string()),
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

export const ManagedIdSchema = z.string().regex(/^[a-f0-9]{32}$/);
const ManagedProofSchema = z.object({ result: z.literal("done"), cgroup_empty: z.literal(true) });
export const ManagedRunSchema = z.object({
  id: ManagedIdSchema,
  origin: z.enum(["manual", "scheduled"]),
  slot: z.enum(["daily", "weekly"]),
  phase: z.enum(["launching", "running", "stopping", "stopped", "finished", "unconfirmed"]),
  can_stop: z.boolean(),
  exit_code: z.number().int().nullable(),
  reason: z.string().max(500).nullable(),
  scratch_cleanup_pending: z.boolean(),
  proof: ManagedProofSchema.nullable(),
  fleet_hold: z.boolean().default(false),
  reconciliation: z.object({
    operator: z.string().max(64),
    evidence: z.enum(["admission-closed", "cgroup-drained", "same-host-reboot"]),
    observed_at: z.number().int(),
  }).nullable().default(null),
}).refine((run) => run.phase !== "stopped" || run.proof !== null);
export type ManagedRun = z.infer<typeof ManagedRunSchema>;

export const ManagedRunsSchema = z.object({
  runs: z.array(ManagedRunSchema),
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

export const ALL_RPCS = [
  listFindingsRpc, getFindingRpc, readinessRpc, healthRpc, runStatusRpc, decideRpc,
  managedListRpc, managedStartRpc, managedStopRpc, managedReconcileRpc,
];
