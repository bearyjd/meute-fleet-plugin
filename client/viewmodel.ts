// Pure view-model functions: no React, no host imports, unit-tested.
import type {
  ApiError, Finding, HealthData, LogEntry, ReadinessData, RunStatusData,
} from "../shared/contracts";
import { isSafeName } from "../shared/validate";

export type Tone = "success" | "warning" | "danger" | "muted";

// ------------------------------------------------------------------ findings

const SEVERITY_ORDER = ["CRITICAL", "HIGH", "MEDIUM", "LOW"];

export function severityRank(severity: string): number {
  const index = SEVERITY_ORDER.indexOf(severity);
  return index === -1 ? SEVERITY_ORDER.length : index;
}

export type StateGroup = "new" | "open" | "dismissed" | "closed";

/** Unknown states stay visible as "open": a new meute state must not hide a finding. */
export function findingStateGroup(state: string): StateGroup {
  if (state === "new") return "new";
  if (state === "dismissed") return "dismissed";
  if (["actioned", "resolved", "gone", "superseded", "closed"].includes(state)) return "closed";
  return "open";
}

const HIDDEN_VERDICTS = ["gone", "superseded"];

/**
 * How Meute lists a finding, as `view` in its lib/finding_status.py: a row whose state is still "new" is settled when an
 * earlier report's dismissal carries over, or when its verdict says the problem is gone. `findings --new` leaves those out.
 * `label` is the state to show, with that reason.
 */
export function findingStatus(finding: Pick<Finding, "state" | "inherited" | "verdict">): { group: StateGroup; label: string } {
  const { state, inherited, verdict } = finding;
  if (state === "new" && inherited !== "") return { group: findingStateGroup(inherited), label: `${inherited} (seen before)` };
  if (state === "new" && HIDDEN_VERDICTS.includes(verdict)) return { group: "closed", label: verdict };
  return { group: findingStateGroup(state), label: state };
}

export interface Filters {
  readonly state: "all" | "new" | "open" | "dismissed";
  readonly repo: string;
  /** Repo picker: empty or absent means every repo. */
  readonly repos?: readonly string[];
  readonly severity: string;
  /** Typed search: every word must be in the title, location, id or repo. Blank matches everything. */
  readonly text: string;
}

/** The inbox filters and row order a Fleet screen keeps while it is mounted, in memory only. */
export type InboxFilters = Pick<Filters, "state" | "severity" | "text"> & { readonly order: "severity" | "oldest" };
export const DEFAULT_INBOX_FILTERS: InboxFilters = { state: "all", severity: "", text: "", order: "severity" };
export const MAX_SEARCH_CHARS = 100;

export function sortFindings(findings: readonly Finding[]): Finding[] {
  return [...findings].sort(
    (a, b) => severityRank(a.severity) - severityRank(b.severity) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

/**
 * The last real YYYY-MM-DD date in a report's file name with what is before it, or null. A naming habit of Meute, not a
 * documented field, that puts the date at the end: an earlier one may be part of the task's name. The repo part is never
 * read: it may hold one too.
 */
function lastDate(report: string): { date: string; before: string } | null {
  const name = report.slice(report.lastIndexOf("/") + 1);
  let last: { date: string; before: string } | null = null;
  for (const match of name.matchAll(/(?:^|\D)((\d{4})-(\d{2})-(\d{2}))(?!\d)/g)) {
    const [whole, date, year, month, day] = match;
    // This turns 02-31 into 03-03, so only a real date comes back unchanged. Date.UTC would also read the year 0099 as 1999.
    const time = new Date(0).setUTCFullYear(Number(year), Number(month) - 1, Number(day));
    if (date !== undefined && new Date(time).toISOString().slice(0, 10) === date) last = { date, before: name.slice(0, match.index + whole.length - date.length) };
  }
  return last;
}

export function reportDate(report: string): string | null {
  return lastDate(report)?.date ?? null;
}

/** The age of the report, not of the problem: Meute may have reported the same problem earlier. */
export function reportAge(report: string, now: number): string | null {
  const date = reportDate(report);
  if (date === null) return null;
  // Both days as UTC midnights: local ones are 23 or 25 hours apart when the clocks change.
  const today = new Date(now);
  const days = (Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()) - Date.parse(date)) / 86_400_000;
  if (days < 0) return date;
  if (days === 0) return "reported today";
  return `reported ${days} ${days === 1 ? "day" : "days"} ago`;
}

/** By report date, then as sortFindings does (the sort is stable). No date goes last. */
export function sortOldestFirst(findings: readonly Finding[]): Finding[] {
  return sortFindings(findings)
    .map((finding) => ({ finding, date: reportDate(finding.report) ?? "undated" })) // a letter sorts after every digit
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
    .map(({ finding }) => finding);
}

const AUDIT_COUNTS = ["waiting", "promoted", "resolved", "dismissed", "gone"] as const;
type AuditCount = (typeof AUDIT_COUNTS)[number];
export type AuditTotal = Readonly<Record<AuditCount | "total", number>> & { readonly audit: string };

/** The part of the report's file name before its date, by the same naming habit as reportDate. */
function auditName(report: string): string {
  return lastDate(report)?.before.replace(/[-_.]$/, "") || "other reports";
}

function auditCount(finding: Finding): AuditCount {
  const { group } = findingStatus(finding);
  if (group === "new" || group === "open") return "waiting";
  if (group === "dismissed") return "dismissed";
  if (finding.state === "actioned") return "promoted";
  return finding.state === "resolved" ? "resolved" : "gone";
}

/** Each finding counted once, by audit over all repos given: the most waiting first, then by name. */
export function auditTotals(findings: readonly Finding[]): AuditTotal[] {
  const totals = new Map<string, Record<AuditCount | "total", number>>();
  for (const finding of findings) {
    const audit = auditName(finding.report);
    const counts = totals.get(audit) ?? { total: 0, waiting: 0, promoted: 0, resolved: 0, dismissed: 0, gone: 0 };
    counts.total += 1;
    counts[auditCount(finding)] += 1;
    totals.set(audit, counts);
  }
  return [...totals]
    .map(([audit, counts]) => ({ audit, ...counts }))
    .sort((a, b) => b.waiting - a.waiting || (a.audit < b.audit ? -1 : a.audit > b.audit ? 1 : 0));
}

/** Counts only: a share of so few findings would look more certain than it is. */
export function auditTotalLine(entry: AuditTotal): string {
  const counts = AUDIT_COUNTS.filter((name) => name === "waiting" || entry[name] > 0).map((name) => `${entry[name]} ${name}`);
  return `${entry.audit}: ${[`${entry.total} ${entry.total === 1 ? "finding" : "findings"}`, ...counts].join(", ")}`;
}

/** Lowercasing depends on the neighbours for one letter: a final Σ becomes ς, not σ. Uppercasing would merge i and ı. */
const foldCase = (value: string): string => value.toLowerCase().replace(/ς/g, "σ");

/** Plain substrings, never a regular expression: the words are typed text. */
function hasWords(finding: Finding, words: readonly string[]): boolean {
  if (words.length === 0) return true;
  const fields = [finding.title, finding.location, finding.id, finding.repo].map((field) => foldCase(field));
  return words.every((word) => fields.some((field) => field.includes(word)));
}

export function filterFindings(findings: readonly Finding[], filters: Filters): Finding[] {
  const words = foldCase(filters.text).split(/\s+/).filter((word) => word !== "");
  return findings.filter((finding) => {
    const { group } = findingStatus(finding);
    if (filters.state === "new" && group !== "new") return false;
    if (filters.state === "open" && group !== "new" && group !== "open") return false;
    if (filters.state === "dismissed" && group !== "dismissed") return false;
    if (filters.repo !== "" && finding.repo !== filters.repo) return false;
    if (filters.repos !== undefined && filters.repos.length > 0 && !filters.repos.includes(finding.repo)) return false;
    if (filters.severity !== "" && finding.severity !== filters.severity) return false;
    return hasWords(finding, words);
  });
}

/** How many findings match the other filters but are in repos not picked. 0 when no repo is picked (all are shown). */
export function countInOtherRepos(findings: readonly Finding[], filters: InboxFilters, picked: readonly string[]): number {
  if (picked.length === 0) return 0;
  return filterFindings(findings, { ...filters, repo: "", repos: [] }).filter((finding) => !picked.includes(finding.repo)).length;
}

export function repoOptions(findings: readonly Finding[]): string[] {
  return [...new Set(findings.map((finding) => finding.repo))].sort();
}

export const MAX_PICKED_REPOS = 64;
const MAX_STORED_REPOS_CHARS = 8192;

/** Picker options: each repo once, sorted, and only names that are safe path segments. */
export function pickerRepos(findings: readonly Finding[]): string[] {
  return repoOptions(findings).filter((repo) => isSafeName(repo));
}

export function toggleRepo(selected: readonly string[], repo: string): string[] {
  return selected.includes(repo) ? selected.filter((entry) => entry !== repo) : [...selected, repo];
}

/** A remembered choice may name repos that no longer exist; those are ignored (empty means all). */
export function effectiveRepos(selected: readonly string[], available: readonly string[]): string[] {
  return selected.filter((repo) => available.includes(repo));
}

/** Stored text is untrusted: only a bounded JSON array of safe, unique names is accepted. */
export function parseStoredRepos(raw: string | null): string[] {
  if (raw === null || raw.length > MAX_STORED_REPOS_CHARS) return [];
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(value)) return [];
  const names = value.filter((entry): entry is string => isSafeName(entry));
  return [...new Set(names)].sort().slice(0, MAX_PICKED_REPOS);
}

export const SEVERITY_FILTERS = SEVERITY_ORDER;

export function severityTone(severity: string): Tone {
  if (severity === "CRITICAL" || severity === "HIGH") return "danger";
  if (severity === "MEDIUM") return "warning";
  return "muted";
}

// ------------------------------------------------------------------- polling

export const STALE_DROP_MS = 5 * 60 * 1000;
export const MAX_BACKOFF_MS = 120_000;

export interface PollState<D> {
  readonly data?: D;
  readonly observedAt?: string;
  readonly lastOkAt?: number;
  readonly staleSince?: number;
  readonly error?: ApiError;
  readonly failures: number;
  /** Set when polling (re)starts, e.g. on resume from background: the data predates this session. */
  readonly resumed?: boolean;
}

export const INITIAL_POLL: PollState<never> = { failures: 0 };

export type PollOutcome<D> =
  | { ok: true; data: D; observedAt: string }
  | { ok: false; error: ApiError };

export function nextDelayMs(baseMs: number, failures: number): number {
  const count = Number.isFinite(failures) && failures > 0 ? Math.floor(failures) : 0;
  return Math.min(MAX_BACKOFF_MS, baseMs * 2 ** Math.min(count, 20));
}

/** Old data is kept only briefly after a failure, and always flagged stale. */
export function reducePoll<D>(previous: PollState<D>, outcome: PollOutcome<D>, now: number): PollState<D> {
  if (outcome.ok) {
    return { data: outcome.data, observedAt: outcome.observedAt, lastOkAt: now, failures: 0 };
  }
  const failures = previous.failures + 1;
  const lastOkAt = previous.lastOkAt;
  const expired = lastOkAt === undefined || now - lastOkAt > STALE_DROP_MS;
  if (expired || previous.data === undefined) {
    return { error: outcome.error, failures, ...(lastOkAt !== undefined ? { lastOkAt } : {}) };
  }
  return {
    data: previous.data,
    ...(previous.observedAt !== undefined ? { observedAt: previous.observedAt } : {}),
    lastOkAt,
    staleSince: previous.staleSince ?? lastOkAt,
    error: outcome.error,
    failures,
  };
}

/** Polling (re)started: whatever data is held is old until the next answer arrives. */
export function markResumed<D>(state: PollState<D>): PollState<D> {
  return state.data === undefined ? state : { ...state, resumed: true };
}

export interface Freshness {
  /** True whenever the data may not be current: an error, an age above 2x the poll period, or a resume. */
  readonly stale: boolean;
  readonly label: string | null;
  readonly asOf: string | null;
}

/** Answers older than this many poll periods are stale even if no call has failed yet. */
export const STALE_AFTER_PERIODS = 2;

export function freshness(state: PollState<unknown>, now: number, baseMs: number | null, maxAgeMs?: number): Freshness {
  const asOf = state.data !== undefined && state.lastOkAt !== undefined ? `as of ${formatAsOf(state.lastOkAt, now)}` : null;
  const label = staleLabel(state);
  if (label !== null) return { stale: true, label, asOf };
  if (state.data === undefined) return { stale: false, label: null, asOf };
  const aged = baseMs !== null && state.lastOkAt !== undefined && now - state.lastOkAt > STALE_AFTER_PERIODS * baseMs;
  if (aged || state.resumed === true) {
    return { stale: true, label: `Stale: last answer ${asOf ?? "at an unknown time"}, checking again`, asOf };
  }
  // A view that is not polled ages by its own limit, and nothing is checking: say what does.
  if (maxAgeMs !== undefined && state.lastOkAt !== undefined && now - state.lastOkAt > maxAgeMs) {
    return { stale: true, label: `Stale: last answer ${asOf ?? "at an unknown time"}, press Reload to check again`, asOf };
  }
  return { stale: false, label: null, asOf };
}

/**
 * An open finding is read once, not polled; after this long it is marked stale until Reload. Five
 * minutes, the same span after which a failed poll drops its old data.
 */
export const DETAIL_STALE_MS = STALE_DROP_MS;

/** HH:MM today, MM-DD HH:MM on another day. */
function formatAsOf(at: number, now: number): string {
  const day = (value: number) => new Date(value).toDateString();
  return day(at) === day(now) ? formatClock(at) : formatDateTime(new Date(at).toISOString());
}

export function formatClock(value: string | number | undefined): string {
  if (value === undefined) return "?";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "?";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatDateTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value.slice(0, 16);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function staleLabel(state: PollState<unknown>): string | null {
  if (state.error === undefined) return null;
  if (state.data === undefined) return "Unavailable";
  return `Stale since ${formatClock(state.staleSince)}`;
}

// ----------------------------------------------------------------- readiness

export interface ReadinessRow {
  readonly label: string;
  readonly status: string;
  readonly reason: string;
  readonly detail?: string;
  readonly tone: Tone;
}
export interface ReadinessView {
  readonly headline: string;
  readonly tone: Tone;
  readonly summary: string;
  readonly rows: ReadinessRow[];
}

const checkTone = (status: string): Tone => (status === "passed" ? "success" : status === "pending" ? "warning" : "danger");

export function readinessView(data: ReadinessData): ReadinessView {
  const rows = data.checks.map((check): ReadinessRow => ({
    label: check.purpose ? `${check.check} (${check.purpose})` : check.check,
    status: check.status,
    reason: check.reason,
    ...(check.detail ? { detail: check.detail } : {}),
    tone: checkTone(check.status),
  }));
  const outstanding = rows.filter((row) => row.status !== "passed");
  const ordered = [...outstanding, ...rows.filter((row) => row.status === "passed")];
  const consistent = data.verdict === "ready" ? data.exitCode === 0 && outstanding.length === 0 : true;
  if (data.verdict === "ready" && rows.length === 0) {
    return { headline: "UNKNOWN: no checks reported, treat as NOT READY", tone: "danger", summary: "Meute reported ready without any check", rows };
  }
  if (data.verdict === "ready" && consistent) {
    return { headline: "READY", tone: "success", summary: `All ${rows.length} checks passed`, rows: ordered };
  }
  if (data.verdict === "pending") {
    return {
      headline: "NOT READY: pending",
      tone: "warning",
      summary: `${outstanding.length} of ${rows.length} checks outstanding`,
      rows: ordered,
    };
  }
  return {
    headline: data.verdict === "invalid" ? "NOT READY: invalid input" : "NOT READY: inconsistent result",
    tone: "danger",
    summary: `${outstanding.length} of ${rows.length} checks not passed`,
    rows: ordered,
  };
}

export function unavailableView(_kind: "readiness", error: ApiError): ReadinessView {
  return {
    headline: error.code === "not_configured" ? "NOT CONFIGURED: treat as NOT READY" : "UNKNOWN: treat as NOT READY",
    tone: "danger",
    summary: error.message,
    rows: [],
  };
}

/**
 * What the readiness section shows. Fail closed: an error is UNKNOWN (the last answer only as
 * dimmed history), and a READY that is not current (aged or resumed) loses the success colour.
 */
export function readinessDisplay(state: PollState<ReadinessData>, now: number, baseMs: number | null): {
  current: ReadinessView | null;
  lastKnown: ReadinessView | null;
  fresh: Freshness;
} {
  const fresh = freshness(state, now, baseMs);
  if (state.error) {
    return { current: unavailableView("readiness", state.error), lastKnown: state.data ? readinessView(state.data) : null, fresh };
  }
  if (!state.data) return { current: null, lastKnown: null, fresh };
  const view = readinessView(state.data);
  if (fresh.stale && view.tone === "success") {
    return { current: { ...view, headline: "Last answer READY, not current: treat as NOT READY", tone: "muted" }, lastKnown: null, fresh };
  }
  return { current: view, lastKnown: null, fresh };
}

// -------------------------------------------------------------------- health

export function healthView(data: HealthData): { headline: string; tone: Tone; lines: string[] } {
  if (data.state === "healthy") return { headline: "Healthy", tone: "success", lines: [] };
  if (data.state === "unhealthy") return { headline: "Unhealthy", tone: "danger", lines: data.problems };
  return { headline: "Unknown", tone: "warning", lines: data.problems };
}

/** A health answer that is not current says so in words: a colour alone leaves "Healthy" readable. */
export function healthDisplay(data: HealthData, stale: boolean): { headline: string; tone: Tone; lines: string[] } {
  const view = healthView(data);
  if (!stale) return view;
  const advice = view.tone === "danger" ? "" : ": treat as unhealthy";
  return { ...view, tone: "muted", headline: `Last answer ${view.headline}, not current${advice}` };
}

// ----------------------------------------------------------------------- run

export interface TextTone {
  readonly text: string;
  readonly tone: Tone;
}

function lockView(lock: RunStatusData["lock"]): TextTone {
  if (!lock.ok) return { text: `Lock status unavailable: ${lock.error.message}`, tone: "danger" };
  if (lock.data.state === "none") return { text: "No run holds the lock", tone: "success" };
  const { pid, alive, slot, key, startedAt } = lock.data;
  const who = `${slot} ${key} (pid ${pid ?? "unknown"})`;
  if (alive === true) return { text: `Run in progress: ${who}, started ${formatDateTime(startedAt)}`, tone: "warning" };
  if (alive === false) return { text: `lock-info names pid ${pid}, which is not running: possibly stale (${slot} ${key})`, tone: "warning" };
  return { text: `lock-info present for ${slot} ${key}; the holder could not be verified`, tone: "warning" };
}

interface QueueView extends TextTone {
  /** What is staged and not attempted yet, in file order. Not a promise of what runs next: that choice is Meute's. */
  readonly names: readonly string[];
  /** How many readable entries the server did not name. Null when it named them all. */
  readonly more: string | null;
}

function queueView(queue: RunStatusData["queue"]): QueueView {
  if (!queue.ok) return { text: `Queue unavailable: ${queue.error.message}`, tone: "danger", names: [], more: null };
  if (!queue.data.present) return { text: "No staged plan queue", tone: "muted", names: [], more: null };
  const { size, unreadable, names, attempted } = queue.data;
  const note = unreadable > 0 ? ` (${unreadable} unreadable)` : "";
  const waiting = size - (attempted ?? 0);
  const unnamed = waiting - unreadable - names.length;
  return {
    text: attempted === null && size > 0
      ? `${size} staged${note}. Entries already attempted may be included: Meute's record of them could not be read`
      : `${waiting} queued${note}${attempted ? `, ${attempted} already attempted` : ""}`,
    tone: waiting > 0 ? "warning" : "muted",
    names,
    more: unnamed > 0 ? `and ${unnamed} more` : null,
  };
}

function logTone(status: string | undefined): Tone {
  if (status === "ok") return "success";
  if (status === "error") return "danger";
  return "muted";
}

/** How many log lines are asked for (the most the RPC accepts), and how many of them "Latest" shows. */
export const RUN_LOG_LINES = 100;
const LATEST_RUNS = 20;

/** Anything but "ok", a missing or unknown status included: a new kind of failure must not be hidden. */
const notOk = (entry: LogEntry): boolean => entry.fields["status"] !== "ok";

function logLine(entry: LogEntry): TextTone {
  const { status, repo, task, code, dur, stage } = entry.fields;
  const subject = repo ? `${repo}${task ? `/${task}` : ""}` : "-";
  const where = notOk(entry) && stage && stage !== "-" ? `stage: ${stage}` : "";
  const text = [formatDateTime(entry.time), status || "?", subject, code, dur, where].filter(Boolean).join(" ");
  return { text, tone: logTone(status) };
}

/** Always names how many lines were looked at: "no failures" alone would claim more than was read. */
function logSummary(total: number, bad: number, partial: boolean): string {
  const older = partial || total >= RUN_LOG_LINES ? ", older runs are not shown" : "";
  if (bad === 0) return `No run that was not ok in the last ${total} log lines${older}`;
  return `${bad} of the last ${total} runs logged ${bad === 1 ? "was" : "were"} not ok${older}`;
}

/** Meute leaves a field out, or writes "-", when a line names no repo or task. */
const named = (value: string | undefined): string => (value === "-" ? "" : value ?? "");
const byName = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const at = (entry: LogEntry): number => Date.parse(entry.time) || 0;

/**
 * One line per repo and task among the entries received (`newest` is newest first). A skipped run is neither ok nor a
 * failure: it is only counted as skipped, and the status, time and colour are those of the newest run that was not skipped.
 * Failing tasks first, the longest row of failures first; then the others, newest first; ties by name. Entries with no
 * repo are only counted, last. Nothing here calls a task healthy or late: the log does not say what was scheduled.
 */
function taskLines(newest: readonly LogEntry[]): TextTone[] {
  const groups = new Map<string, LogEntry[]>();
  let unnamed = 0;
  for (const entry of newest) {
    const repo = named(entry.fields["repo"]);
    const task = named(entry.fields["task"]);
    if (repo === "") {
      unnamed += 1;
      continue;
    }
    const name = task === "" ? repo : `${repo}/${task}`;
    const group = groups.get(name);
    if (group) group.push(entry);
    else groups.set(name, [entry]);
  }
  const rows = [...groups].map(([name, runs]) => {
    const ran = runs.filter((entry) => entry.fields["status"] !== "skipped");
    const last = ran[0];
    const skipped = runs.length - ran.length;
    const firstOk = ran.findIndex((entry) => !notOk(entry));
    const failures = firstOk === -1 ? ran.length : firstOk;
    let text = `${name}: only skipped runs`;
    if (last) {
      text = [
        `${name}: last ${last.fields["status"] || "?"} ${formatDateTime(last.time)}`,
        `${ran.filter((entry) => !notOk(entry)).length} of ${ran.length} ok`,
        ...(failures >= 2 ? [`not ok ${failures} times in a row`] : []),
        ...(skipped > 0 ? [`${skipped} skipped`] : []),
      ].join(", ");
    }
    return { name, failures, time: at(last ?? runs[0]!), line: { text, tone: logTone(last?.fields["status"]) } };
  });
  // A task that is not failing has no failures, so the first comparison also puts every failing one ahead of it.
  rows.sort((a, b) => b.failures - a.failures || (a.failures > 0 ? 0 : b.time - a.time) || byName(a.name, b.name));
  const lines = rows.map(({ line }) => line);
  if (unnamed > 0) lines.push({ text: `No repo named: ${unnamed} ${unnamed === 1 ? "run" : "runs"}`, tone: "muted" });
  return lines;
}

export function runView(data: RunStatusData): {
  lock: TextTone;
  queue: QueueView;
  /** The newest runs, newest first. */
  logLines: TextTone[];
  /** Every run received that was not ok, newest first. */
  notOkLines: TextTone[];
  /** The same runs grouped by repo and task, the failing ones first. */
  taskLines: TextTone[];
  /** Null when the log could not be read: nothing was counted. */
  logSummary: string | null;
  /** The whole log was read and holds no runs. A partial read without a whole line cannot say that. */
  logEmpty: boolean;
  logNote: string | null;
} {
  const newest = data.log.ok ? [...data.log.data.entries].reverse() : [];
  const bad = newest.filter(notOk);
  return {
    lock: lockView(data.lock),
    queue: queueView(data.queue),
    logLines: newest.slice(0, LATEST_RUNS).map(logLine),
    notOkLines: bad.map(logLine),
    taskLines: taskLines(newest),
    logSummary: data.log.ok ? logSummary(newest.length, bad.length, data.log.data.partial) : null,
    logEmpty: data.log.ok && !data.log.data.partial && newest.length === 0,
    logNote: data.log.ok ? null : `Log unavailable: ${data.log.error.message}`,
  };
}

/**
 * What a thrown RPC error means. The class comes from the error's name first, as the Paseo daemon
 * client sets it (read from the Paseo source), so a host message this list has never seen cannot
 * be mistaken for a transport failure:
 * - DaemonConnectionError: transport ("unavailable", the only code that reads "did not answer").
 *   Two transport failures are plain Errors and are matched by their exact text: the app's
 *   "Paseo host is disconnected: <server id>" (no daemon client for the host) and the client's
 *   "Daemon client closed" (closed while the call was waiting).
 * - DaemonProtocolError ("Response validation failed for ...") and ZodError (our output schema):
 *   a malformed answer.
 * - DaemonRpcError: the daemon answered with an error and its text says which. "Plugin is not
 *   available: <id>", "Plugin is stopping", "Plugin process exited: <id>", "Plugin service is
 *   unavailable" or an authorisation refusal mean the host will not run this plugin; "Plugin RPC
 *   timed out: ..." means the plugin was too slow for the daemon; any other text is still an
 *   answer, not silence.
 * - "Plugin stopped: <id>" is the daemon rejecting calls in flight when a plugin is disabled or reloaded.
 * - "Plugin has stopped" is the app ending this plugin's lifetime; it has no special name.
 * - Any other shape is not known to be a transport failure, so it does not say "did not answer".
 */
export function describeThrown(error: unknown): ApiError {
  const name = error instanceof Error ? error.name : "";
  const text = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const plainTransport = name === "Error" && /^(Paseo host is disconnected: |Daemon client closed$)/.test(text);
  if (name === "DaemonConnectionError" || plainTransport) return { code: "unavailable", message: "The Paseo daemon did not answer" };
  if (name === "ZodError" || name === "DaemonProtocolError" || name === "SyntaxError") {
    return { code: "malformed", message: "The plugin host sent an answer this client could not read" };
  }
  if (/plugin is not available|plugin is stopping|plugin process exited|plugin service is unavailable|plugin has stopped|plugin stopped: |not authorized|access_denied/i.test(text)) {
    return { code: "internal", message: "The plugin host is not running this plugin or has not allowed it" };
  }
  if (/plugin rpc timed out/i.test(text)) return { code: "timeout", message: "The plugin did not reply to the Paseo daemon in time" };
  if (name === "DaemonRpcError") return { code: "internal", message: "The Paseo daemon answered with an error" };
  return { code: "internal", message: "The request failed for a reason this client does not recognise" };
}
