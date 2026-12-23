import { createHash } from "node:crypto";
import { request } from "node:http";
import { z } from "zod";
import {
  BudgetSchema, BudgetSetSchema, MANAGED_PHASES, ManagedIdSchema, ManagedKnownRowSchema, ManagedListRowSchema,
  type Envelope, type ErrorCode, type ManagedRun, type ManagedRunsSchema,
} from "../shared/contracts";
import { managedSocket, readManagedConnection } from "./safefs";

const Connection = z.object({
  token: z.string().regex(/^[A-Za-z0-9_-]{43,128}$/),
}).strict();
type Connection = z.infer<typeof Connection> & { socketPath: string };
// Unknown scopes and extra fields are tolerated; only the three action scopes mean anything here.
const Session = z.object({
  scopes: z.array(z.string().max(32)).max(32),
  api_version: z.number().int().positive().optional(),
});
const RunList = z.object({ runs: z.array(z.unknown()), truncated: z.boolean().optional() });
/** Highest managed API version this plugin understands. Absent (older Meute) is accepted. */
const API_VERSION = 1;
const LIST_LIMIT = 50;
const MAX_ROWS = 200;
const MAX_RESPONSE = 512 * 1024;
const MAX_ERROR_BODY = 4096;
type ManagedAction = "start" | "stop" | "reconcile";
export type Managed = { readonly meuteRoot: string; readonly allowManagedRuns?: boolean };

export const failed = (code: ErrorCode, message: string): Envelope<never> => ({
  ok: false, observedAt: new Date().toISOString(), error: { code, message },
});
export const success = <T>(data: T): Envelope<T> => ({ ok: true, observedAt: new Date().toISOString(), data });

export const disabled = () => failed("disabled", "Managed run controls are turned off in the plugin settings");

/** A refusal in Meute's body: {"ok":false,"error":"<code>","message":"..."}. The message is never shown. */
const RefusalBody = z.object({
  ok: z.literal(false),
  error: z.string().regex(/^[a-z][a-z-]{0,63}$/),
  message: z.string().max(500).optional(),
});
const TRY_AGAIN = "Try again. Repeating the request is safe: it carries the same request key.";
// Meute's stable codes, each with its own plain-language message. Anything else falls back by status.
const REFUSALS: Readonly<Record<string, readonly [ErrorCode, string]>> = {
  "writes-disabled": ["writes_disabled", "Starting runs is disabled on this Meute (writes are off). Stop and reconcile may still work. Enable writes in Meute to start runs."],
  "fleet-held": ["fleet_held", "The fleet is held: an earlier stop is unconfirmed. Reconcile it before starting another run."],
  "run-active": ["run_active", "Another managed run is already starting or running. Wait for it to finish, or stop it, then start again."],
  "systemd-too-old": ["systemd_too_old", "This host's systemd is older than managed runs need (254 or newer). Upgrade systemd on the host, then restart its user manager."],
  "key-conflict": ["key_conflict", "Meute saw this request key used for a different target. Refresh the list and try again."],
  "selection-consumed": ["selection_consumed", "That staged selection was already started."],
  "selection-changed": ["selection_changed", "The configuration changed after this selection was staged. Stage it again."],
  "selection-inactive": ["selection_inactive", "That staged selection was cancelled or has expired. Stage it again."],
  "container-run": ["container_run", "That selection needs a container run, which managed host runs cannot do."],
  "run-not-unconfirmed": ["run_not_unconfirmed", "That run is not awaiting reconciliation: it may still be running or stopping, or already be settled. Refresh the list."],
  "reconciliation-evidence-unavailable": ["evidence_unavailable", "Meute could not verify that the run has drained, so its hold stays. Try again later."],
  // Meute's 403 "permission-denied" and "forbidden" are credential problems and fall through below.
  "budget-changed": ["budget_changed", "The weekly cap was changed by someone else after you read it. Nothing was changed; check the current cap and try again."],
  "budget-unwritable": ["budget_unwritable", "This Meute has no repos.local.yaml, so its weekly cap cannot be changed from here."],
  "budget-refused": ["budget_refused", "Meute refused that cap. Use a positive amount (dollars with at most two decimals, or a whole number of runs)."],
  "scope-changed": ["scope_changed", "The repo list changed after you read it. Nothing was changed; look at the fresh list and try again."],
  "scope-unwritable": ["scope_unwritable", "This Meute has no repos.local.yaml, so its repos cannot be changed from here."],
  "scope-refused": ["scope_refused", "Meute refused that change and wrote nothing. Run `meute repos` on the host to see why."],
  "scope-unreadable": ["scope_refused", "Meute could not read its repos file. Run `meute repos` on the host to see why."],
  "github-off": ["scope_refused", "No GitHub account is set on this Meute: set scan.account in its repos file."],
  "repo-not-found": ["not_found", "Meute cannot find that repo, or its GitHub account cannot read it."],
  "task-refused": ["invalid_input", "Only read-only reports that stay in the checkout can be started from here."],
  "not-found": ["not_found", "Meute does not know that run or selection."],
  "selection-not-found": ["not_found", "Meute does not know that run or selection."],
};

function refusal(status: number, body: string, again: string): Envelope<never> {
  let code = "";
  try {
    const parsed = RefusalBody.safeParse(JSON.parse(body));
    if (parsed.success) code = parsed.data.error;
  } catch {
    // Not JSON: fall back by status below.
  }
  const known = Object.hasOwn(REFUSALS, code) ? REFUSALS[code] : undefined;
  // writes-disabled is the one 403 that is not about the credential.
  if (known && (status === 403 ? code === "writes-disabled"
    : status === 404 || status === 409 || (status === 400 && ["budget-refused", "scope-refused", "task-refused"].includes(code))
      || (status === 503 && ["systemd-too-old", "scope-unreadable"].includes(code)))) {
    return failed(known[0], known[1]);
  }
  if (status === 401 || status === 403) {
    return failed("credential_refused",
      "Meute refused the plugin's credential, or the token lacks the scope for this action. Check the token in the connection file.");
  }
  if (status === 404) return failed("not_found", "Meute does not know that run or selection.");
  if (status === 409) return failed("invalid_input", "Meute refused the request for a reason this plugin does not recognise.");
  if (status === 400) return failed("invalid_input", "Meute rejected the request as malformed.");
  return failed("unavailable", `Meute's managed service is unavailable. ${again}`);
}

export async function connection(root: string): Promise<Envelope<Connection>> {
  const file = await readManagedConnection(root);
  if (!file.ok) {
    return file.code === "not_found"
      ? failed("not_configured", "Managed run controls are on, but this host has no Meute managed connection file")
      : failed(file.code, file.message);
  }
  try {
    const credential = Connection.parse(JSON.parse(file.text));
    const socket = await managedSocket(root);
    return socket.ok ? success({ ...credential, socketPath: socket.path }) : failed(socket.code, socket.message);
  } catch {
    return failed("invalid_config", "Managed connection file is invalid");
  }
}

export function api<T>(config: Connection, path: string, schema: z.ZodType<T>,
  data?: Readonly<Record<string, unknown>>, maxResponse = MAX_RESPONSE): Promise<Envelope<T>> {
  return new Promise((resolve) => {
    const body = data === undefined ? undefined : JSON.stringify(data);
    const again = body === undefined ? "Try again." : TRY_AGAIN; // a read carries no key
    const req = request({
      socketPath: config.socketPath, path: "/api/v1/managed/" + path,
      method: body === undefined ? "GET" : "POST", agent: false,
      headers: {
        Host: "localhost",
        Authorization: "Bearer " + config.token,
        ...(body === undefined ? {} : {
          "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body),
        }),
      },
    });
    const deadline = setTimeout(() => {
      resolve(failed("timeout", `Meute did not answer in time. ${again}`));
      req.destroy();
    }, 22_000);
    const settle = (outcome: Envelope<T>) => {
      clearTimeout(deadline);
      resolve(outcome);
    };
    const unavailable = () => settle(failed("unavailable", `Meute's managed service did not answer. ${again}`));
    req.once("error", unavailable);
    req.once("response", (response) => {
      response.on("error", unavailable);
      response.once("aborted", unavailable);
      const status = response.statusCode ?? 0;
      const ok = status === 200 || status === 202;
      const cap = ok ? maxResponse : MAX_ERROR_BODY;
      let size = 0;
      const chunks: Buffer[] = [];
      let over = false;
      response.on("data", (chunk: Buffer) => {
        if (over) return;
        size += chunk.length;
        if (size > cap) {
          over = true;
          // A refusal with an oversized body is still a refusal: map it by status alone.
          settle(ok ? failed("too_large", "Meute managed response is too large") : refusal(status, "", again));
          response.destroy();
          return;
        }
        chunks.push(chunk);
      });
      response.once("end", () => {
        if (over) return;
        const text = Buffer.concat(chunks).toString("utf8");
        if (!ok) return settle(refusal(status, text, again));
        try {
          const result = schema.safeParse(JSON.parse(text));
          settle(result.success ? success(result.data) : failed("malformed", "Invalid managed run response"));
        } catch {
          settle(failed("malformed", "Invalid managed run response"));
        }
      });
    });
    req.end(body);
  });
}

const isLive = (run: ManagedRun): boolean =>
  run.phase === "launching" || run.phase === "running" || run.phase === "stopping" || run.fleet_hold ||
  (run.phase === "unconfirmed" && run.reconciliation === null);

/** One list row, read on its own. A phase this plugin does not know becomes a neutral row with no actions. */
function readRow(raw: unknown): ManagedRun | null {
  const known = ManagedKnownRowSchema.safeParse(raw);
  // Stop is only ever offered while a run is launching or running, whatever can_stop says.
  if (known.success) {
    const stoppable = known.data.phase === "launching" || known.data.phase === "running";
    return known.data.can_stop && !stoppable ? { ...known.data, can_stop: false } : known.data;
  }
  const loose = ManagedListRowSchema.safeParse(raw);
  if (!loose.success || (MANAGED_PHASES as readonly string[]).includes(loose.data.phase)) return null;
  return {
    id: loose.data.id, origin: loose.data.origin, slot: loose.data.slot, phase: "unknown",
    can_stop: false, exit_code: loose.data.exit_code, reason: loose.data.reason,
    scratch_cleanup_pending: loose.data.scratch_cleanup_pending,
    fleet_hold: loose.data.fleet_hold, retire_pending: false, proof: null, reconciliation: null,
  };
}

export async function listManaged(config: Managed): Promise<Envelope<z.infer<typeof ManagedRunsSchema>>> {
  // Checked first, on every call: when off, neither the token file nor the socket is touched.
  if (config.allowManagedRuns !== true) return disabled();
  const connected = await connection(config.meuteRoot);
  if (!connected.ok) return connected;
  const [session, result] = await Promise.all([
    api(connected.data, "session", Session),
    api(connected.data, `runs?limit=${LIST_LIMIT}`, RunList),
  ]);
  if (!session.ok) return session;
  if (!result.ok) return result;
  const version = session.data.api_version ?? null;
  if (version !== null && version > API_VERSION) {
    return failed("unsupported_version", "Meute's managed API is newer than this plugin understands");
  }
  // Live runs (and anything holding the fleet) are never dropped by the cap, whatever their age.
  // Only the older history is capped, newest first as Meute sent it.
  const rows = result.data.runs.map(readRow);
  const readable = rows.filter((row): row is ManagedRun => row !== null);
  const live = readable.filter(isLive);
  const history = readable.filter((row) => !isLive(row));
  const runs = [...live, ...history.slice(0, MAX_ROWS)];
  const scopes = session.data.scopes;
  return success({
    runs,
    truncated: result.data.truncated === true || history.length > MAX_ROWS,
    liveOverCap: live.length > MAX_ROWS,
    unreadable: rows.length - readable.length,
    apiVersion: version,
    canStart: scopes.includes("start"),
    canStop: scopes.includes("stop"),
    canReconcile: scopes.includes("reconcile"),
  });
}

export async function writeManaged(config: Managed, operation: ManagedAction, target: string) {
  if (config.allowManagedRuns !== true) return disabled();
  if (!ManagedIdSchema.safeParse(target).success) return failed("invalid_input", "Invalid run or selection ID");
  const connected = await connection(config.meuteRoot);
  if (!connected.ok) return connected;
  // Why the key is stable per (operation, target), checked against Meute's lib/managed_runs.py on
  // managed/hardening: Meute binds a key to (operator, operation, key) -> target and a replay returns
  // the run's CURRENT view, so a repeated click can never act twice. A stop that is recorded and
  // still "stopping" re-kicks recovery on replay. A reconcile that Meute refuses (evidence
  // unavailable, not unconfirmed) raises before its key is stored, so the next attempt with the
  // same key is a fresh attempt, not a replayed failure. A start is single-use per selection.
  const key = "paseo-" + createHash("sha256").update(operation + "\0" + target).digest("hex");
  const field = operation === "start" ? "selection_id" : "run_id";
  const result = await api(connected.data, operation, ManagedKnownRowSchema, { [field]: target, request_key: key });
  if (result.ok && operation !== "start" && result.data.id !== target) {
    return failed("malformed", "Meute returned a different run identity");
  }
  if (result.ok && operation === "reconcile" &&
      (result.data.phase !== "unconfirmed" || !result.data.reconciliation || result.data.fleet_hold)) {
    return failed("malformed", "Meute did not return a reconciliation receipt");
  }
  return result;
}

const ScopesOnly = z.object({ scopes: z.array(z.string().max(32)).max(32) });
const BudgetRead = z.object({
  manifest: z.unknown(), effective: z.unknown(), override: z.array(z.string()).optional(),
  week: z.string(), spent: z.string(), remaining: z.string().optional(),
});

/** The weekly cap, read with the `read` scope; `canSet` says whether the token also has `budget`. */
export async function readBudget(config: Managed): Promise<Envelope<z.infer<typeof BudgetSchema>>> {
  if (config.allowManagedRuns !== true) return disabled();
  const connected = await connection(config.meuteRoot);
  if (!connected.ok) return connected;
  const [session, budget] = await Promise.all([
    api(connected.data, "session", ScopesOnly),
    api(connected.data, "budget", BudgetRead),
  ]);
  if (!session.ok) return session;
  if (!budget.ok) {
    // Meute answers a read with 400 budget-refused when its repos file cannot be read; the refusal text for a
    // set ("use a positive amount") would mislead here.
    return budget.error.code === "budget_refused"
      ? failed("budget_refused", "Meute could not read its weekly cap: its repos file may be unreadable or invalid. Check `meute budget show` on the host.")
      : budget;
  }
  const parsed = BudgetSchema.safeParse({ ...budget.data, remaining: budget.data.remaining ?? null,
    canSet: session.data.scopes.includes("budget") });
  return parsed.success ? success(parsed.data) : failed("malformed", "Invalid budget response");
}

/** A set receipt must say `ok: true`: a body that says Meute refused is never a success, whatever its status. */
const BudgetReceipt = BudgetSetSchema.extend({ ok: z.literal(true) });

/** The amount as Meute writes it: a cost with two decimals, a run count as a plain whole number. */
function savedForm(input: { kind: "cost" | "runs"; amount: string }): string {
  const [whole = "", cents = ""] = input.amount.split(".");
  const digits = String(Number(whole));
  return input.kind === "cost" ? `${digits}.${cents.padEnd(2, "0")}` : digits;
}

/** Sets the cap. Meute records the operator from the token; this never sends a name of its own. */
export async function setBudget(config: Managed,
  input: { kind: "cost" | "runs"; amount: string; expect: string }) {
  if (config.allowManagedRuns !== true) return disabled();
  const connected = await connection(config.meuteRoot);
  if (!connected.ok) return connected;
  const result = await api(connected.data, "budget", BudgetReceipt, input);
  // A lost reply is an unknown outcome, and this POST carries no replay key: never say "repeat".
  if (!result.ok && (result.error.code === "timeout" || result.error.code === "unavailable")) {
    return failed(result.error.code, "Meute did not confirm the change. Check the current cap before trying again.");
  }
  // The receipt must name the cap that was asked for, in the form Meute writes it ("20" is saved as "20.00"). The
  // form tells the kind too: a cost always has its two decimals, a run count never has any.
  if (result.ok && result.data.new.value !== savedForm(input)) {
    return failed("malformed", "Meute confirmed a different cap from the one sent. Check the current cap before trying again.");
  }
  return result;
}
