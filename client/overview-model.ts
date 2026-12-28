// What the "Needs you" section says: pure, no React. Each source is judged on its own answer, and an
// answer that is missing or not current is never read as "nothing is waiting".
import type { FindingsData, HealthData, ResultRow, ResultsData } from "../shared/contracts";
import type { RoadmapData, RoadmapItem } from "../shared/roadmap";
import { findingStatus, freshness, healthDisplay, severityRank, type PollState, type TextTone, type Tone } from "./viewmodel";

export const LIST_POLL_MS = 30_000; // findings, roadmap and results
export const HEALTH_POLL_MS = 60_000; // meute health calls systemctl
/** After this long a failed plan is history, which the Roadmap section still shows. */
const FAILED_PLAN_MS = 7 * 24 * 60 * 60_000;
/** Meute keeps finished tickets, and does not say here whether a pull request was merged: older ones are not counted. */
const TICKET_MS = 7 * 24 * 60 * 60_000;
/** A ticket of such an item is on the Roadmap card already, or was settled there by a person. */
const COVERED: ReadonlySet<RoadmapItem["state"]> = new Set(["merge", "blocked", "skipped", "delivered"]);
/** Approved, and for Meute to work on: a stopped roadmap leaves an item in the step it was at. */
const APPROVED: ReadonlySet<RoadmapItem["state"]> = new Set(["ready", "building", "review", "resolve", "review-2", "publish"]);

/** One source as usePolled returns it. */
export interface Source<D> {
  readonly state: PollState<D>;
  readonly loading: boolean;
  readonly now: number;
}

export interface OverviewView {
  /** All four answers are current and complete, nothing waits for the operator, and the fleet is healthy. */
  readonly nothingWaiting: boolean;
  readonly findings: TextTone[];
  /** How many findings the Findings card calls new; 0 without an answer. */
  readonly newCount: number;
  readonly roadmap: TextTone[];
  readonly tickets: TextTone[];
  readonly health: TextTone[];
}

const isStale = (source: Source<unknown>, baseMs: number) => freshness(source.state, source.now, baseMs).stale;

/** A line about an answer; one that is not current says so in words and has no colour. */
const line = (text: string, tone: Tone, stale: boolean): TextTone =>
  stale ? { text: `Last answer: ${text}, not current`, tone: "muted" } : { text, tone };

/** What comes before the answer: a failed call reads unavailable, also while the last answer is still shown below it. */
const status = (source: Source<unknown>, unavailable: string): TextTone[] => {
  if (source.state.error === undefined && source.state.data !== undefined) return [];
  return [{ text: source.loading && source.state.error === undefined ? "Loading…" : unavailable, tone: "muted" }];
};

/** What else on the roadmap only the operator can put right, as the Roadmap section words it. */
function roadmapNeeds(plan: RoadmapData, now: number): string[] {
  const open = plan.items.filter((item) => item.state !== "delivered" && item.state !== "skipped");
  const requested = plan.plan?.state === "requested" ? plan.plan.repo : null;
  const approved = plan.items.filter((item) => APPROVED.has(item.state)).length;
  const unpulled = plan.items.filter((item) => item.needs_pull).length;
  // Meute keeps a plan until the next request, and its repo's set-up problems with it: neither may wait here for ever.
  const setup = plan.setup.filter((entry) => entry.repo === requested || open.some((item) => item.repo === entry.repo));
  const failed = plan.plan?.state === "failed" && !(now - Date.parse(plan.plan.at ?? "") > FAILED_PLAN_MS) ? plan.plan : null;
  return [
    // A pause is a choice to wait; stopped is also how a roadmap starts out.
    ...(plan.desired === "stopped" && approved > 0 ? [`${approved} approved, but the roadmap is stopped`] : []),
    ...setup.flatMap((entry) => entry.problems).map((problem) => `Set up on the Meute host: ${problem}`),
    ...(!plan.installed && !plan.driver_running && (open.length > 0 || requested !== null)
      ? ["Nothing on the Meute host works through the roadmap yet. Run `meute roadmap install` there once."] : []),
    ...(failed
      ? [`${failed.kind === "discover" ? "New features" : "Plan"} for ${failed.repo} failed: ${failed.message ?? "no reason given"}`] : []),
    ...(unpulled > 0 ? [plan.sync // Meute pulls on its own then, so what is still missing is what it could not pull.
      ? `${unpulled} merged, but Meute could not pull into the local base branch: check the checkout on the Meute host`
      : `${unpulled} merged, but not in the local base branch on the Meute host yet: pull there`] : []),
  ];
}

/** More than 7 days old; a time that is missing or unreadable is not. */
const isOld = (row: ResultRow, now: number) => now - Date.parse(row.updated ?? "") > TICKET_MS;

/** A ticket of an earlier attempt of this item: Meute names it RM-1, RM-1-2 for item R-1, and a retried item drops the branch. */
const retired = (row: ResultRow, item: RoadmapItem) => {
  const number = /^RM-([1-9]\d*)(?:-[1-9]\d*)?$/.exec(row.ticket ?? "")?.[1];
  return item.repo === row.repo && item.id === `R-${number}` && item.branch !== row.branch;
};

/** The tickets of the last 7 days (or of an unknown or future time) that the roadmap does not cover already. */
function openTickets(rows: readonly ResultRow[], items: readonly RoadmapItem[], now: number): ResultRow[] {
  const covered = items.filter((item) => COVERED.has(item.state));
  return rows.filter((row) => !isOld(row, now) && !items.some((item) => retired(row, item)) && !covered.some((item) =>
    (item.pr_url && item.pr_url === row.prUrl) || (item.branch && item.branch === row.branch && item.repo === row.repo)));
}

export function overviewView(
  findings: Source<FindingsData>, roadmap: Source<RoadmapData>, health: Source<HealthData>, results: Source<ResultsData>,
): OverviewView {
  const list = findings.state.data;
  const plan = roadmap.state.data;
  const fleet = health.state.data;
  const tickets = results.state.data;
  const listStale = isStale(findings, LIST_POLL_MS);
  const planStale = isStale(roadmap, LIST_POLL_MS);

  const fresh = (list?.findings ?? []).filter((finding) => findingStatus(finding).group === "new");
  const severe = fresh.filter((finding) => severityRank(finding.severity) <= severityRank("HIGH")).length;
  const count = (state: RoadmapItem["state"]) => (plan?.items ?? []).filter((item) => item.state === state).length;
  const [proposed, blocked, merge] = [count("proposed"), count("blocked"), count("merge")];
  const planLine = (n: number, text: string, tone: Tone) => line(`${n} ${text}`, n > 0 ? tone : "muted", planStale);
  const needs = plan === undefined ? [] : roadmapNeeds(plan, roadmap.now);
  const healthStale = isStale(health, HEALTH_POLL_MS);
  const display = fleet && healthDisplay(fleet, healthStale);
  const ticketsStale = isStale(results, LIST_POLL_MS);
  const open = openTickets(tickets?.results ?? [], plan?.items ?? [], results.now);
  const stuck = open.filter((row) => row.outcome === "blocked").length;
  const drafts = open.filter((row) => row.outcome === "published" && row.prUrl).length;
  // Meute lists the newest first, so once an old ticket is listed, those it leaves out are no newer.
  const unlisted = tickets?.truncated === true && !tickets.results.some((row) => isOld(row, results.now));

  return {
    nothingWaiting: list !== undefined && !listStale && list.skipped === 0 && fresh.length === 0
      && plan !== undefined && !planStale && proposed + blocked + merge === 0 && needs.length === 0
      && tickets !== undefined && !ticketsStale && tickets.unreadable === 0 && !unlisted && stuck + drafts === 0
      && fleet?.state === "healthy" && !healthStale,
    newCount: fresh.length,
    findings: [...status(findings, "Findings unavailable"), ...(list === undefined ? [] : [
      line(`${fresh.length} new finding${fresh.length === 1 ? "" : "s"}, ${severe} of them CRITICAL or HIGH`,
        severe > 0 ? "danger" : fresh.length > 0 ? "warning" : "muted", listStale),
      ...(list.skipped > 0
        ? [{ text: `${list.skipped} report(s) could not be read: this count may be incomplete.`, tone: "warning" as const }] : []),
    ])],
    roadmap: [...status(roadmap, "Roadmap unavailable"), ...(plan === undefined ? [] : [
      planLine(proposed, `${proposed === 1 ? "needs" : "need"} your approval`, "warning"),
      planLine(blocked, "blocked", "danger"),
      planLine(merge, "ready for you to merge", "success"),
      ...needs.map((text) => line(text, "warning", planStale)),
    ])],
    tickets: [...status(results, "Tickets unavailable"), ...(tickets === undefined ? [] : [
      line(`${stuck} blocked`, stuck > 0 ? "danger" : "muted", ticketsStale),
      line(`${drafts} with a draft pull request to review`, drafts > 0 ? "warning" : "muted", ticketsStale),
      ...(drafts > 0
        ? [{ text: "From Meute's records of the last 7 days, or of an unknown time: some may already be merged or closed.", tone: "muted" as const }] : []),
      ...(tickets.unreadable > 0
        ? [{ text: `${tickets.unreadable} ticket(s) could not be read: this count may be incomplete.`, tone: "warning" as const }] : []),
      ...(unlisted
        ? [{ text: "More tickets exist than Meute lists here: this count may be incomplete.", tone: "warning" as const }] : []),
    ])],
    health: [...status(health, "Health unavailable: treat as unhealthy"), ...(display === undefined ? [] : [
      { text: display.headline, tone: display.tone },
      ...display.lines.map((text) => ({ text, tone: "muted" as const })),
    ])],
  };
}
