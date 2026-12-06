// Validators for the one write this plugin makes: a decision on one finding. Pure: used by the
// daemon (which decides) and the app (which only mirrors the rules). Each value becomes one argv
// element of `meute dismiss|resolve`, never part of a shell string.
import { parseFindingId } from "./validate";

export const DECISION_ACTIONS = ["dismiss", "resolve"] as const;
export type DecisionAction = (typeof DECISION_ACTIONS)[number];
/** Meute's fixed set (lib/inbox.py DISMISS_REASONS). */
export const DISMISS_REASONS = ["false-positive", "wont-fix", "out-of-scope", "duplicate", "too-large", "other"] as const;
export const MAX_NOTE_LENGTH = 500;
export const MAX_PR_LENGTH = 300;

// Controls (tabs and newlines included), line separators, invisible and bidi characters, lone surrogates.
// eslint-disable-next-line no-control-regex
const FORBIDDEN_RE = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u2064\u2066-\u206f\u115f\u1160\u3164\ufeff\uffa0\ufff9-\ufffb\u{e0000}-\u{e007f}\ud800-\udfff]/u;
const REVISION_RE = /^r1:(absent|[0-9a-f]{64})$/;
const KEY_RE = /^[A-Za-z0-9._:-]{8,128}$/;
const PR_RE = /^https?:\/\/[^\s]+$/;

export const isRevision = (value: unknown): value is string => typeof value === "string" && REVISION_RE.test(value);
export const isRequestKey = (value: unknown): value is string => typeof value === "string" && KEY_RE.test(value);
export const isDismissReason = (value: unknown): value is string =>
  (DISMISS_REASONS as readonly unknown[]).includes(value);
export const isNote = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= MAX_NOTE_LENGTH && value.trim() === value
  && !FORBIDDEN_RE.test(value);
export const isPrUrl = (value: unknown): value is string =>
  typeof value === "string" && value.length <= MAX_PR_LENGTH && PR_RE.test(value) && !FORBIDDEN_RE.test(value);
/** `repo/report`, the part of a finding id before `#`. */
export const isReportId = (value: unknown): value is string =>
  typeof value === "string" && parseFindingId(`${value}#1`) !== null;
export const isFindingNumber = (value: unknown): value is string =>
  typeof value === "string" && /^[1-9][0-9]{0,3}$/.test(value);

export interface DecisionRequest {
  readonly id: string;
  readonly action: DecisionAction;
  readonly reason: string;
  readonly note: string;
  readonly pr: string;
  readonly expectedRevision: string;
  readonly requestKey: string;
}

/** Why a request cannot be sent, in words for the operator; null when it can. */
export function decisionProblem(request: DecisionRequest): string | null {
  const { id, action, reason, note, pr, expectedRevision, requestKey } = request;
  if (parseFindingId(id) === null) return "Invalid finding id";
  if (!(DECISION_ACTIONS as readonly string[]).includes(action)) return "Unknown action";
  if (!isRevision(expectedRevision) || !isRequestKey(requestKey)) return "Invalid request";
  if (note !== "" && !isNote(note)) return `The note must be one line of at most ${MAX_NOTE_LENGTH} characters, with no control or hidden characters`;
  if (action === "dismiss") {
    if (!isDismissReason(reason)) return "Choose a reason";
    if (pr !== "") return "A dismissal takes no pull request URL";
    return null;
  }
  if (reason !== "") return "Resolving takes no reason";
  if (pr !== "" && !isPrUrl(pr)) return "The pull request must be an http(s) URL with no spaces";
  if (note === "" && pr === "") return "Say what was done: a note, a pull request URL, or both";
  return null;
}
