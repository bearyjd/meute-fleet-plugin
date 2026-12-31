// What `meute results --json` may say, as this plugin accepts it (Meute lib/results.py, schema 1). Pure: used by the
// daemon (which validates the output) and the app (which only mirrors the rules). Everything Meute prints is untrusted.

export const RESULTS_SCHEMA = 1;
/** The most tickets one answer lists: Meute's own LIMIT_MAX, which is also what the allowlisted command asks for. */
export const MAX_RESULTS = 200;
export const RESULT_TEXT_MAX = 200;
export const RESULT_STAGES = ["review", "resolve", "review-2", "publish", "done"] as const;
export const RESULT_PHASES = ["in-flight", "published", "done"] as const;
export const RESULT_OUTCOMES = ["published", "approved", "blocked"] as const;
export const RESULT_VERDICTS = ["approve", "changes", "reject"] as const;
export const RESULT_CHECKS = ["none", "pending", "pass", "fail"] as const;

const HEAD_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
// Exactly a github.com pull request: no query, no fragment, no userinfo, no port, no other host.
// A repository may be called ".github" or "_x", but not only dots.
const PULL_RE = /^https:\/\/github\.com\/[A-Za-z0-9][A-Za-z0-9._-]*\/(?=\.*[A-Za-z0-9_-])[A-Za-z0-9._-]+\/pull\/[1-9][0-9]{0,9}$/;

export const isHeadSha = (value: unknown): value is string => typeof value === "string" && HEAD_RE.test(value);
/** The only URL the plugin ever shows as a link. Anything else is shown as "not reported". */
export const isGithubPullUrl = (value: unknown): value is string =>
  typeof value === "string" && value.length <= 200 && PULL_RE.test(value);
/** A commit shown short: its first 12 hex characters. */
export const shortHead = (head: string): string => head.slice(0, 12);
