// Pure view-model for the Results screen: what each field reads as, and nothing is guessed. No React.
import type { ResultRow } from "../shared/contracts";
import { isGithubPullUrl, shortHead } from "../shared/results";
import type { Tone } from "./viewmodel";

export const NOT_REPORTED = "not reported";
/** Said on the screen, and tested: the checks value is when the draft PR was opened, not now. */
export const CHECKS_SNAPSHOT_NOTE = "Checks are a snapshot taken when the draft PR was opened, not live CI.";
export const EMPTY_RESULTS = "No runs have reached review yet.";

export interface ResultView {
  readonly title: string;
  readonly stage: { readonly label: string; readonly tone: Tone };
  readonly outcome: { readonly label: string; readonly tone: Tone } | null;
  readonly verdict: { readonly text: string; readonly tone: Tone };
  readonly reviewedHead: string;
  readonly branch: string;
  /** Set only for a strict github.com pull request URL; otherwise the PR line says "not reported". */
  readonly prUrl: string | null;
  readonly checks: { readonly text: string; readonly tone: Tone };
  readonly updated: string;
}

const orMissing = (value: string | null): string => (value === null || value === "" ? NOT_REPORTED : value);

const VERDICT_TONE: Record<NonNullable<ResultRow["verdict"]>, Tone> = { approve: "success", changes: "warning", reject: "danger" };
const OUTCOME_TONE: Record<NonNullable<ResultRow["outcome"]>, Tone> = { published: "success", approved: "success", blocked: "danger" };

/** `stale`: the answer on screen is old or failed, so nothing is coloured as a current success. */
export function resultView(row: ResultRow, stale: boolean): ResultView {
  const tone = (value: Tone): Tone => (stale ? "muted" : value);
  const prUrl = isGithubPullUrl(row.prUrl) ? row.prUrl : null;
  // A checks value means something only with a PR: without one it is never shown as passing.
  const checks = prUrl === null || row.checks === "none"
    ? { text: prUrl === null ? "none (no draft PR reported)" : "none recorded (no CI reported, or not recognised)", tone: "muted" as Tone }
    : { text: `${row.checks} (snapshot, not live)`, tone: tone(row.checks === "pass" ? "success" : row.checks === "fail" ? "danger" : "warning") };
  return {
    title: orMissing(row.key ?? (row.repo !== null && row.ticket !== null ? `${row.repo}/${row.ticket}` : null)),
    stage: { label: row.stage, tone: tone(row.stage === "done" ? "success" : "warning") },
    outcome: row.outcome === null ? null : { label: row.outcome, tone: tone(OUTCOME_TONE[row.outcome]) },
    verdict: row.verdict === null
      ? { text: row.stage === "review" || row.stage === "review-2" ? `${NOT_REPORTED} (this commit has not been reviewed yet)` : NOT_REPORTED, tone: "muted" }
      : { text: row.verdict, tone: tone(VERDICT_TONE[row.verdict]) },
    reviewedHead: row.reviewedHead === null ? NOT_REPORTED : shortHead(row.reviewedHead),
    branch: orMissing(row.branch),
    prUrl,
    checks,
    updated: orMissing(row.updated),
  };
}

/** A ticket may match more than one chip. */
export const RESULT_FILTERS = [
  { id: "all", label: "All", matches: (_row: ResultRow) => true },
  { id: "inFlight", label: "In progress", matches: (row: ResultRow) => row.phase === "in-flight" },
  { id: "blocked", label: "Blocked", matches: (row: ResultRow) => row.outcome === "blocked" },
  { id: "draftPr", label: "Draft PR", matches: (row: ResultRow) => isGithubPullUrl(row.prUrl) },
  { id: "approvedNoPr", label: "Approved, no PR", matches: (row: ResultRow) => row.outcome === "approved" && row.prUrl === null },
] as const;
export type ResultFilter = (typeof RESULT_FILTERS)[number]["id"];
export const NO_MATCH = "No ticket matches these filters.";

/**
 * What the two chip rows hold and what they leave on screen, in Meute's order. `repos` is empty with fewer than two, and a
 * chosen repo that is not among them reads as all repos. The counts are of the chosen repo's tickets.
 */
export function filterResults(rows: readonly ResultRow[], filter: ResultFilter, chosenRepo: string | null) {
  const named = [...new Set(rows.flatMap((row) => (row.repo === null ? [] : [row.repo])))].sort();
  const repos = named.length < 2 ? [] : named;
  const repo = chosenRepo !== null && repos.includes(chosenRepo) ? chosenRepo : null;
  const inRepo = repo === null ? rows : rows.filter((row) => row.repo === repo);
  return {
    repos,
    repo,
    chips: RESULT_FILTERS.map(({ id, label, matches }) => ({ id, label: `${label} ${inRepo.filter(matches).length}` })),
    shown: inRepo.filter(RESULT_FILTERS.find(({ id }) => id === filter)!.matches),
  };
}
