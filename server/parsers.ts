// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) the meute-fleet-plugin authors. Parsing logic ported from Meute (AGPL-3.0-only): report.py, inbox.py.
// Parsers for every external payload. Each returns a structured result, never throws.
import { z } from "zod";
import {
  type ApiError, type DecisionResult, type ErrorCode, type FindingDetail, type FindingsData, type HealthData,
  type ReadinessData, type ResultRow, type ResultsData, FindingSchema, LockSchema, QueueSchema, ReadinessCheckSchema,
  ResultSchema,
} from "../shared/contracts";
import { isGithubPullUrl, isHeadSha, MAX_RESULTS, RESULT_TEXT_MAX, RESULTS_SCHEMA } from "../shared/results";
import { redactKnownPaths, redactPaths, sanitizeText } from "../shared/validate";

export type Result<T> = { ok: true; data: T } | { ok: false; error: ApiError };
type Lock = z.infer<typeof LockSchema>;
type Queue = z.infer<typeof QueueSchema>;
export interface LogEntryData {
  time: string;
  fields: Record<string, string>;
}

const bad = <T>(code: ErrorCode, message: string): Result<T> => ({ ok: false, error: { code, message } });

function parseJson(raw: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch {
    return { ok: false };
  }
}

const clean = (value: string, max = 300): string => sanitizeText(value, max);

// ---------------------------------------------------------------- findings

const MAX_FINDINGS = 5000;
// Far longer than any location, and short enough for the patterns below to stay quick.
const MAX_LOCATION_INPUT = 4096;

// A location is a path, not prose, so redactPaths does not fit it: a relative path may hold brackets ("app/[id]/page.tsx")
// or end a segment in nearly any character ("src/c#/x"), and an absolute one may hold spaces. So a "/" starts an absolute path
// at the beginning, after a space, an opening bracket, a quote, a separator or an arrow; elsewhere it is inside a relative one. A web
// address is not a host path. Where an absolute path ends cannot be told: everything from there on is replaced. Its line
// number is kept, unless there are more numbers and it is not clear whose it is.
const SLASH = /https?:\/\/(?=[^\s/])|(?<=^[-+%~@]?|->|=>|[\s\p{Ps}\p{Pi}\p{Pf}<"'`＂＇｀,;:=|，、。､｡；：︰！？｜＝‖¦‒–—―·•‣◦▪・\u2190-\u21ff\u2794-\u27be\u27f0-\u27ff])\/(?=\S)/giu;
function redactLocation(value: string): string {
  const start = [...value.matchAll(SLASH)].find((match) => match[0] === "/")?.index;
  if (start === undefined) return value;
  const rest = value.slice(start);
  const line = /:\d[\d:-]*[\s,;]/.test(rest) ? "" : /(:\d+(?:[-:]\d+)*)[)\]}"'`]*$/.exec(rest)?.[1] ?? "";
  return `${value.slice(0, start)}<path>${line}`;
}

// Paths are hidden before the text is cut: a cut could leave part of a configured path, which no longer matches.
function findingLocation(value: string, known: readonly string[]): string {
  const whole = sanitizeText(value, Number.MAX_SAFE_INTEGER);
  if (whole.length > MAX_LOCATION_INPUT) return "…";
  // A configured path is hidden also where the guess above takes it for part of a relative one.
  return clean(redactKnownPaths(redactLocation(whole), known, true), 300);
}

/** `pr` is passed on as it is: the client decides whether to show it. */
export function parseFindings(stdout: string, stderr: string, known: string | readonly string[] = []): Result<FindingsData> {
  const knownPaths = knownList(known);
  const json = parseJson(stdout);
  if (!json.ok) return bad("malformed", "Findings output was not valid JSON");
  const parsed = z.array(FindingSchema).max(MAX_FINDINGS).safeParse(json.value);
  if (!parsed.success) return bad("malformed", "Findings output had an unexpected shape");
  const findings = parsed.data.map((item) => ({
    ...item,
    id: clean(item.id, 300),
    report: clean(item.report, 300),
    repo: clean(item.repo, 128),
    severity: clean(item.severity, 32),
    title: clean(item.title, 300),
    location: findingLocation(item.location, knownPaths),
    state: clean(item.state, 32),
    inherited: clean(item.inherited, 100),
    verdict: clean(item.verdict, 32),
    pr: clean(item.pr, 300),
    revision: clean(item.revision, 80),
  }));
  const skipped = stderr.split("\n").filter((line) => line.startsWith("meute: skipping")).length;
  return { ok: true, data: { findings, skipped, decisions: false, promote: false } };
}

// ----------------------------------------------------------------- results

const RawResults = z.object({
  schema: z.number().int(),
  truncated: z.boolean(),
  results: z.array(z.unknown()).max(MAX_RESULTS),
}).loose();

const RAW_FIELDS = [
  "key", "repo", "ticket", "phase", "stage", "outcome", "verdict", "reviewed_head", "branch", "pr_url", "checks", "updated",
] as const;

/**
 * `meute results --json` (Meute lib/results.py, schema 1). Everything in it is untrusted: the document is bounded,
 * each row is read on its own and a row that is not exactly what the contract allows is counted, never shown or
 * guessed at. Unknown extra fields are ignored. A null stays null ("not reported"). A PR link must be a github.com
 * pull request, and a checks value other than "none" without a PR is refused: green is never shown for nothing.
 */
export function parseResults(stdout: string, known: string | readonly string[]): Result<ResultsData> {
  const knownPaths = knownList(known);
  const json = parseJson(stdout);
  if (!json.ok) return bad("malformed", "Results output was not valid JSON");
  const doc = RawResults.safeParse(json.value);
  if (!doc.success) return bad("malformed", "Results output had an unexpected shape");
  if (doc.data.schema !== RESULTS_SCHEMA) return bad("unsupported_version", `Results schema ${doc.data.schema} is not supported`);
  // Text is cut one character short of the contract's bound so the ellipsis sanitizeText adds still fits.
  const text = (value: unknown): string | null | undefined =>
    value === null ? null : typeof value === "string" ? redactPaths(clean(value, RESULT_TEXT_MAX - 1), knownPaths) : undefined;
  const rows: ResultRow[] = [];
  let unreadable = 0;
  for (const raw of doc.data.results) {
    const item = typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
    const row = item === null || !RAW_FIELDS.every((field) => Object.hasOwn(item, field)) ? undefined : ResultSchema.safeParse({
      key: text(item["key"]), repo: text(item["repo"]), ticket: text(item["ticket"]),
      phase: item["phase"], stage: item["stage"], outcome: item["outcome"] ?? null, verdict: item["verdict"] ?? null,
      reviewedHead: isHeadSha(item["reviewed_head"]) || item["reviewed_head"] === null ? item["reviewed_head"] : undefined,
      branch: text(item["branch"]),
      prUrl: isGithubPullUrl(item["pr_url"]) || item["pr_url"] === null ? item["pr_url"] : undefined,
      checks: item["checks"],
      updated: text(item["updated"]),
    });
    if (row?.success !== true || (row.data.prUrl === null && row.data.checks !== "none")) unreadable += 1;
    else rows.push(row.data);
  }
  return { ok: true, data: { results: rows, truncated: doc.data.truncated, unreadable } };
}

// --------------------------------------------------------------- readiness

const RawReadiness = z.object({
  version: z.number().int(),
  status: z.string(),
  checks: z.array(z.object({ check: z.string(), status: z.string(), reason: z.string() }).loose()).max(200),
  scope: z.record(z.string(), z.unknown()).optional(),
  observed_at: z.string().optional(),
});

const EXIT_VERDICT = { 0: "ready", 1: "pending", 2: "invalid" } as const;

const knownList = (known: string | readonly string[]): readonly string[] => (typeof known === "string" ? [known] : known);

/** `known`: configured paths (root, record, policy, HOME) to redact whole, spaces included. */
export function parseReadiness(exitCode: number, stdout: string, known: string | readonly string[]): Result<ReadinessData> {
  const knownPaths = knownList(known);
  const json = parseJson(stdout);
  if (!json.ok) return bad("malformed", "Readiness output was not valid JSON");
  const parsed = RawReadiness.safeParse(json.value);
  if (!parsed.success) return bad("malformed", "Readiness output had an unexpected shape");
  const raw = parsed.data;
  if (raw.version !== 1) return bad("unsupported_version", `Readiness version ${raw.version} is not supported`);
  const verdict = (EXIT_VERDICT as Record<number, ReadinessData["verdict"]>)[exitCode];
  // The exit code and the JSON status must agree; "ready" additionally needs at least one check
  // and every check passed (an empty list would pass vacuously).
  if (verdict === undefined || raw.status !== verdict) return bad("malformed", "Readiness exit code and status disagree");
  if (verdict === "ready" && raw.checks.length === 0) {
    return bad("malformed", "Readiness reported ready with no checks");
  }
  if (verdict === "ready" && !raw.checks.every((check) => check.status === "passed")) {
    return bad("malformed", "Readiness reported ready with a check that did not pass");
  }
  const checks = raw.checks.map((item) => {
    const extra = item as Record<string, unknown>;
    const text = (value: unknown, max: number) =>
      typeof value === "string" ? redactPaths(clean(value, max), knownPaths) : undefined;
    return ReadinessCheckSchema.parse({
      check: text(item.check, 100) ?? "",
      status: text(item.status, 32) ?? "",
      reason: text(item.reason, 100) ?? "",
      purpose: text(extra["purpose"], 100),
      detail: text(extra["detail"], 300),
    });
  });
  const scope: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw.scope ?? {})) {
    if (typeof value === "string") scope[clean(key, 50)] = redactPaths(clean(value, 200), knownPaths);
  }
  return {
    ok: true,
    data: {
      verdict,
      exitCode,
      version: raw.version,
      checks,
      ...(Object.keys(scope).length > 0 ? { scope } : {}),
      ...(raw.observed_at ? { meuteObservedAt: clean(raw.observed_at, 64) } : {}),
    },
  };
}

// ------------------------------------------------------------------ health

const MAX_PROBLEMS = 50;

/**
 * meute health: exit 0 with byte-empty stdout and stderr is the only healthy answer (whitespace
 * or escape codes alone are unknown). The caller must still require a visible user bus.
 */
export function parseHealth(exitCode: number, stdout: string, stderr: string, known: string | readonly string[]): Result<HealthData> {
  const knownPaths = knownList(known);
  const problems = stdout
    .split("\n")
    .map((line) => redactPaths(clean(line.trim(), 300), knownPaths))
    .filter((line) => line !== "")
    .slice(0, MAX_PROBLEMS);
  if (exitCode === 0 && problems.length === 0) {
    if (stdout !== "" || stderr !== "") {
      return { ok: true, data: { state: "unknown", problems: ["Meute printed diagnostics while checking health"] } };
    }
    return { ok: true, data: { state: "healthy", problems: [] } };
  }
  if (problems.length === 0) {
    return { ok: true, data: { state: "unknown", problems: [`Meute exited ${exitCode} without a reason`] } };
  }
  return { ok: true, data: { state: "unhealthy", problems } };
}

// -------------------------------------------------------------- run status

const PID_RE = /^[0-9]{1,10}$/;

function probePid(pid: number): boolean {
  try {
    process.kill(pid, 0); // signal 0 only checks existence; it delivers nothing
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

// meute's lib/runlock.sh writes one line: 'pid=%s started=%s slot=%s key=%s\n'. Anchored to that whole line, so
// "fake_pid=" or a "pid=" inside another value is never read as the pid. Anything after key= is ignored.
const LOCK_LINE = /^pid=(\S*) started=(\S*) slot=(\S*) key=(\S*)(?=[ \n]|$)/;

export function parseLockInfo(text: string): Result<Lock> {
  const line = LOCK_LINE.exec(text);
  if (line === null) return bad("malformed", "lock-info was not understood");
  const [, rawPid = "", started = "", slot = "", key = ""] = line;
  const pid = PID_RE.test(rawPid) ? Number(rawPid) : null;
  const usable = pid !== null && Number.isSafeInteger(pid) && pid > 1;
  return {
    ok: true,
    data: {
      state: "info",
      pid: usable ? pid : null,
      alive: usable ? probePid(pid) : null,
      startedAt: redactPaths(clean(started, 64)),
      slot: redactPaths(clean(slot, 32)),
      key: redactPaths(clean(key, 200)),
    },
  };
}

const LOG_FIELDS = ["week", "slot", "status", "kind", "repo", "task", "tier", "code", "dur", "stage", "pr", "runtime"] as const;

// A log line is split on "\n" only; any other line break left inside it must not start a new line on screen.
const LINE_BREAKS = /[\r\n\u2028\u2029]+/g;
const oneLine = (value: string): string => value.replace(LINE_BREAKS, " ");

export function parseLogLine(line: string): LogEntryData | null {
  const parts = line.replace(/\r$/, "").split("\t");
  const time = clean(oneLine(parts[0] ?? ""), 64).trim();
  if (time === "") return null;
  const fields: Record<string, string> = {};
  for (const part of parts.slice(1)) {
    const at = part.indexOf("=");
    if (at < 1) continue;
    const key = part.slice(0, at);
    if ((LOG_FIELDS as readonly string[]).includes(key) && !(key in fields)) {
      fields[key] = redactPaths(clean(oneLine(part.slice(at + 1)), 200));
    }
  }
  return { time, fields };
}

// No bound on the entry count: the file read is bounded (safefs MAX_QUEUE_BYTES), and only a few names are listed.
// Plain checks, not zod: a file of junk within that bound holds about half a million entries, and building a zod
// error for each one blocked the daemon for 0.3 to 0.7 s when measured.
const MAX_QUEUE_NAMES = 20;

// A name that starts with a letter or digit cannot be cleaned away: only the others need the slower check.
const isBlank = (name: string): boolean => !/^[A-Za-z0-9]/.test(name) && clean(name).trim() === "";

function isQueueEntry(raw: unknown): raw is { name: string; task?: string } {
  if (typeof raw !== "object" || raw === null) return false;
  const { name, task } = raw as Record<string, unknown>;
  return typeof name === "string" && !isBlank(name) && (task === undefined || typeof task === "string");
}

/**
 * The entries state/plan-complete marks as attempted, by Meute's own key (`plan/<name>/<task>`), or null when the file is not
 * in the form Meute writes: `key<TAB>value` lines. As in its kv_get, the first line of a key counts, and only with a value.
 */
export function parsePlanMarks(text: string): ReadonlySet<string> | null {
  const marks = new Map<string, boolean>();
  for (const line of text.split("\n")) {
    if (line === "") continue;
    const [key, value] = line.split("\t");
    if (!key?.startsWith("plan/") || value === undefined) return null;
    if (!marks.has(key)) marks.set(key, value !== "");
  }
  return new Set([...marks].filter(([, attempted]) => attempted).map(([key]) => key));
}

/**
 * Each entry is read on its own: one that is not readable is counted, never named or guessed at. Entries in `marks` are
 * counted as attempted and not named. Null marks: it is not known which were, so all are named and `attempted` is null.
 */
export function parsePlanQueue(text: string, marks: ReadonlySet<string> | null, knownPaths: readonly string[] = []): Result<Queue> {
  const json = parseJson(text);
  if (!json.ok) return bad("malformed", "plan-queue.json was not valid JSON");
  const entries = typeof json.value === "object" && json.value !== null ? (json.value as Record<string, unknown>)["entries"] : undefined;
  if (!Array.isArray(entries)) return bad("malformed", "plan-queue.json had an unexpected shape");
  const names: string[] = [];
  let unreadable = 0;
  let attempted = 0;
  for (const entry of entries as unknown[]) {
    if (!isQueueEntry(entry)) unreadable += 1;
    else if (marks?.has(`plan/${entry.name}/${entry.task ?? ""}`)) attempted += 1;
    else if (names.length < MAX_QUEUE_NAMES) {
      const { name, task } = entry;
      // Shown on the run card, one line each: a name must not pass for another line, nor carry a host path.
      names.push(redactPaths(clean(oneLine(task ? `${name}/${task}` : name), 120), knownPaths));
    }
  }
  return { ok: true, data: { present: true, size: entries.length, names, unreadable, attempted: marks === null ? null : attempted } };
}

// ----------------------------------------------------------------- reports

// meute's lib/report.py: FINDING_RE = ^###\s+\[(CRITICAL|HIGH|MEDIUM|LOW)\]\s*(.*)$ with re.M, on
// str. Python semantics, reproduced exactly (tests/numbering-diff.test.ts checks against Python):
//  - ^ matches only at the start or right after "\n" (JS's m flag also matches after U+2028/2029);
//  - . is [^\n] (JS's . also stops at \r, U+2028, U+2029);
//  - \s is Python's str.isspace() set (generated with python3 -I), which includes \n, \x1c-\x1f,
//    \x85 and U+00A0 and excludes U+FEFF, so \s+ and \s* can run across line ends.
const PY_SPACE = "\\t\\n\\v\\f\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const LINE_START = "(?<![^\\n])";
const FINDING_HEADING = new RegExp(`${LINE_START}###[${PY_SPACE}]+\\[(CRITICAL|HIGH|MEDIUM|LOW)\\][${PY_SPACE}]*([^\\n]*)`, "g");
const SECTION_HEADING = new RegExp(`${LINE_START}## `);
const PY_SPACE_ONLY = new RegExp(`^[${PY_SPACE}]$`);
/** Python's str.strip(). Not one regular expression: `[ ]+$` starts again at every space of a long run inside the text. */
export function pyStrip(value: string): string {
  let [start, end] = [0, value.length];
  while (start < end && PY_SPACE_ONLY.test(value.charAt(start))) start++;
  while (end > start && PY_SPACE_ONLY.test(value.charAt(end - 1))) end--;
  return value.slice(start, end);
}
export const MAX_EXCERPT_CHARS = 16_000;

/** The report without its leading front matter, with "\n" line ends. */
function reportBody(rawText: string): string {
  const text = rawText.replace(/\r\n?/g, "\n");
  if (!text.startsWith("---\n")) return text;
  const end = text.indexOf("\n---\n", 4);
  return end === -1 ? text : text.slice(end + 5);
}

const MAX_PAGE_CHARS = 16_000;

/** The whole cleaned body in pages that join back to it: cut after a page's last newline, else never inside a surrogate pair. */
export function reportPages(rawText: string): string[] {
  const text = sanitizeText(reportBody(rawText), Number.MAX_SAFE_INTEGER);
  const pages: string[] = [];
  let start = 0;
  while (text.length - start > MAX_PAGE_CHARS) {
    let page = text.slice(start, start + MAX_PAGE_CHARS);
    const newline = page.lastIndexOf("\n");
    if (newline !== -1) page = page.slice(0, newline + 1);
    else if (/[\ud800-\udbff]$/.test(page)) page = page.slice(0, -1); // the whole pair goes to the next page
    pages.push(page);
    start += page.length;
  }
  pages.push(text.slice(start));
  return pages;
}

/** Mirrors lib/report.py split_report + lib/inbox.py finding_body, without marking anything read. */
export function extractFindingExcerpt(rawText: string, n: number): Result<FindingDetail> {
  if (!Number.isSafeInteger(n) || n < 1) return bad("invalid_input", "Invalid finding number");
  const body = reportBody(rawText);
  const heads = [...body.matchAll(FINDING_HEADING)];
  const head = heads[n - 1];
  if (!head || head.index === undefined) return bad("not_found", "No such finding in the report");
  const next = heads[n];
  let chunk = body.slice(head.index, next?.index ?? body.length);
  const firstNewline = chunk.indexOf("\n");
  if (firstNewline >= 0) {
    const section = SECTION_HEADING.exec(chunk.slice(firstNewline + 1));
    if (section) chunk = chunk.slice(0, firstNewline + 1 + section.index);
  }
  const cleaned = sanitizeText(chunk.trimEnd(), Number.MAX_SAFE_INTEGER);
  const truncated = cleaned.length > MAX_EXCERPT_CHARS;
  return {
    ok: true,
    data: {
      id: "",
      severity: head[1] ?? "",
      title: sanitizeText(pyStrip(head[2] ?? ""), 300),
      excerpt: truncated ? cleaned.slice(0, MAX_EXCERPT_CHARS) : cleaned,
      truncated,
    },
  };
}

export const unsure = (why: string): DecisionResult => ({
  outcome: "retry",
  replayed: false,
  message: `${why}. The decision may or may not have been recorded: send the same request again.`,
});

/**
 * meute's answer to a decision: one JSON line plus its exit code. "recorded" needs a completed
 * receipt for exactly this request and finding; anything unclear is a retry, never a success.
 */
export function parseDecision(
  exitCode: number, stdout: string, request: { id: string; requestKey: string }, known: readonly string[],
): DecisionResult {
  const parsed = parseJson(stdout);
  const body = parsed.ok && typeof parsed.value === "object" && parsed.value !== null
    ? (parsed.value as Record<string, unknown>) : null;
  if (body === null) return unsure("Meute gave no readable answer");
  const done = (outcome: DecisionResult["outcome"], message: string): DecisionResult => ({ outcome, replayed: false, message });
  const error = body["error"];
  if (exitCode === 0) {
    const receipt = (body["receipt"] ?? {}) as Record<string, unknown>;
    if (receipt["phase"] !== "complete" || receipt["request_key"] !== request.requestKey || receipt["finding_key"] !== request.id) {
      return unsure("Meute's receipt did not match the request");
    }
    return { outcome: "recorded", replayed: body["replayed"] === true, message: "Recorded." };
  }
  if (exitCode === 3 && error === "stale_revision") {
    return done("stale", "This finding changed since you opened it. Nothing was written.");
  }
  if (exitCode === 4 && error === "key_conflict") {
    return done("conflict", "Meute has already seen this request with different details. Nothing was written.");
  }
  if (exitCode === 5 && error === "indeterminate") {
    return done("indeterminate", "Meute cannot tell whether the decision was recorded. Check on the Meute host.");
  }
  if (exitCode === 2 && (error === "invalid" || error === "invalid_config")) {
    const detail = typeof body["detail"] === "string" ? redactPaths(clean(body["detail"], 300), known) : "";
    return done("invalid", detail === "" ? "Meute refused the request. Nothing was written." : `Meute refused: ${detail}`);
  }
  if (exitCode === 75) return unsure("Meute is busy");
  return unsure("Meute failed");
}
