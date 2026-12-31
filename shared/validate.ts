// Pure validators shared by the daemon and the app. No Node imports.

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/;
export const MAX_PATH_LENGTH = 1024;
export const MAX_FINDING_NUMBER = 9999;

export interface FindingRef {
  readonly repo: string;
  readonly name: string;
  readonly n: number;
}

/** A repo directory or report file stem: one path segment, no dot-dot, no separators. */
export function isSafeName(value: unknown): value is string {
  return typeof value === "string" && NAME_RE.test(value) && !value.includes("..");
}

/** `repo/name#n`, the id `meute findings --json` emits. */
export function parseFindingId(value: unknown): FindingRef | null {
  if (typeof value !== "string" || value.length > 300) return null;
  const match = /^([^/#]+)\/([^/#]+)#(0|[1-9][0-9]{0,3})$/.exec(value);
  if (!match) return null;
  const [, repo, name, digits] = match;
  const n = Number(digits);
  if (!isSafeName(repo) || !isSafeName(name)) return null;
  if (!Number.isSafeInteger(n) || n < 1 || n > MAX_FINDING_NUMBER) return null;
  return { repo, name, n };
}

/**
 * An absolute POSIX path in canonical form: no NUL or control characters, no empty, dot or
 * dot-dot segments, no trailing slash. Spaces are allowed because argv never goes through a shell.
 */
export function isSafeAbsolutePath(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (value.length < 2 || value.length > MAX_PATH_LENGTH) return false;
  if (value[0] !== "/" || CONTROL_RE.test(value)) return false;
  return value
    .slice(1)
    .split("/")
    .every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

/** Colon-separated absolute directories for PATH. */
export function isSafePathList(value: unknown): value is string {
  if (typeof value !== "string" || value.length > MAX_PATH_LENGTH) return false;
  const parts = value.split(":");
  return parts.length > 0 && parts.every((part) => part === "/" || isSafeAbsolutePath(part));
}

// The text of an OSC sequence (ESC ] ... BEL) ends with its line: one without an end must not take the lines after it along.
// eslint-disable-next-line no-control-regex
const ANSI_RE = /\u001b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\u0007\u001b\n-\r\u0085\u2028\u2029]*(?:\u0007|\u001b\\)|[@-Z\\-_])/g;
// eslint-disable-next-line no-control-regex
const STRIP_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;

// Format characters that show nothing and can hide or smuggle text: soft hyphen, Arabic letter mark, Mongolian
// vowel separator, word joiner and invisible operators, deprecated format characters, interlinear annotation,
// shorthand and musical format controls, and the Unicode tag block. Kept on purpose: the format characters that
// draw a glyph or shape visible text (U+0600-0605, U+06DD, U+070F, U+08E2, Kaithi and Egyptian ones), variation
// selectors, and the tag sequences of the three subdivision flags emoji has (England, Scotland, Wales).
const INVISIBLE_RE =
  /(\u{1f3f4}\u{e0067}\u{e0062}(?:\u{e0065}\u{e006e}\u{e0067}|\u{e0073}\u{e0063}\u{e0074}|\u{e0077}\u{e006c}\u{e0073})\u{e007f})|[\u00ad\u061c\u180e\u2060-\u2065\u206a-\u206f\ufff9-\ufffb\u{1bca0}-\u{1bca3}\u{1d173}-\u{1d17a}\u{e0001}\u{e0020}-\u{e007f}]/gu;

// Vertical tab, form feed and next line end a line. Dropping them would join a path to the word before it, unseen by redaction.
// eslint-disable-next-line no-control-regex
const BREAK_RE = /[\u000b\u000c\u0085]/g;

/** Make untrusted text safe to show: no escape sequences, controls, bidi overrides or invisible format characters. */
export function sanitizeText(value: string, maxLength = 4096): string {
  const cleaned = value.replace(ANSI_RE, "").replace(/\r\n?/g, "\n").replace(BREAK_RE, " ").replace(STRIP_RE, "").replace(INVISIBLE_RE, "$1");
  return cleaned.length > maxLength ? `${cleaned.slice(0, maxLength)}…` : cleaned;
}

const PATH_CHAR = "[^\\s\"'`<>|;,()[\\]{}:]";
const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Replace absolute host paths in text that is about to leave the daemon. Known paths (which may
 * contain spaces) are replaced first, only where they end at a path boundary, together with any
 * path segments that follow; then anything else that looks like an absolute path. The text has
 * usually been through sanitizeText, so each known path is also looked for as that leaves it.
 */
export function redactPaths(value: string, known: readonly string[] = []): string {
  return redactKnownPaths(value, known).replace(/(?<![\w.<-])\/(?:[^\s"'`<>|;,()[\]{}:]+\/?)+/g, "<path>");
}

/**
 * Only the known paths, wherever they are written, for text where the guess about other paths does not fit.
 * For a finding's location, which is itself a path, marks may follow one ("meute.bak", "meute#"), and it may
 * be part of a web address. A path of one folder such as "/app" may also be part of a relative path ("src/app/x"),
 * and a longer name that starts like it ("app-shell") is another one.
 */
export function redactKnownPaths(value: string, known: readonly string[], location = false): string {
  let out = value;
  const forms = new Set(known.flatMap((path) => [path, sanitizeText(path, Number.MAX_SAFE_INTEGER)]));
  for (const path of [...forms].filter((entry) => entry.length > 1).sort((a, b) => b.length - a.length)) {
    // "//" and "/./" name the same directory as "/". A match may take a whole run of them only from where the run
    // starts, and else one "/": trying the run from each "/" in it would take quadratic time.
    const [first, ...names] = escapeRegExp(path).split("/");
    const written = `${first}(?:(?<!/|/\\.)/+(?:\\./+)*|/)${names.join("/+(?:\\./+)*")}`;
    const oneFolder = path.indexOf("/", 1) === -1;
    const before = location ? `(?<!https?:/?)${oneFolder ? "(?<![\\p{L}\\p{M}\\p{N}_.\\-])" : ""}` : "";
    const sibling = oneFolder ? "(?![.\\-+@~%$&^]+[\\p{L}\\p{M}\\p{N}_])" : "";
    const after = location ? `(?![\\p{L}\\p{M}\\p{N}_])${sibling}${PATH_CHAR}*` : `(?!${PATH_CHAR.replace("[^", "[^/")})(?:/${PATH_CHAR}*)*`;
    const pattern = new RegExp(`${before}${written}${after}`, "gu");
    out = out.replace(pattern, "<path>");
  }
  return out;
}
