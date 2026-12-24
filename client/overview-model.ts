// What the "Needs you" section says: pure, no React. Each source is judged on its own answer, and an
// answer that is missing or not current is never read as "nothing is waiting".
import type { FindingsData, HealthData } from "../shared/contracts";
import type { RoadmapData, RoadmapItem } from "../shared/roadmap";
import { findingStateGroup, freshness, healthDisplay, severityRank, type PollState, type TextTone, type Tone } from "./viewmodel";

export const LIST_POLL_MS = 30_000; // findings and roadmap
export const HEALTH_POLL_MS = 60_000; // meute health calls systemctl

/** One source as usePolled returns it. */
export interface Source<D> {
  readonly state: PollState<D>;
  readonly loading: boolean;
  readonly now: number;
}

export interface OverviewView {
  /** Findings and roadmap are both current and complete, and every count is 0. */
  readonly nothingWaiting: boolean;
  readonly findings: TextTone[];
  readonly roadmap: TextTone[];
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

export function overviewView(findings: Source<FindingsData>, roadmap: Source<RoadmapData>, health: Source<HealthData>): OverviewView {
  const list = findings.state.data;
  const plan = roadmap.state.data;
  const fleet = health.state.data;
  const listStale = isStale(findings, LIST_POLL_MS);
  const planStale = isStale(roadmap, LIST_POLL_MS);

  const fresh = (list?.findings ?? []).filter((finding) => findingStateGroup(finding.state) === "new");
  const severe = fresh.filter((finding) => severityRank(finding.severity) <= severityRank("HIGH")).length;
  const count = (state: RoadmapItem["state"]) => (plan?.items ?? []).filter((item) => item.state === state).length;
  const [proposed, blocked, merge] = [count("proposed"), count("blocked"), count("merge")];
  const planLine = (n: number, text: string, tone: Tone) => line(`${n} ${text}`, n > 0 ? tone : "muted", planStale);
  const display = fleet && healthDisplay(fleet, isStale(health, HEALTH_POLL_MS));

  return {
    nothingWaiting: list !== undefined && !listStale && list.skipped === 0 && fresh.length === 0
      && plan !== undefined && !planStale && proposed + blocked + merge === 0,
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
    ])],
    health: [...status(health, "Health unavailable: treat as unhealthy"), ...(display === undefined ? [] : [
      { text: display.headline, tone: display.tone },
      ...display.lines.map((text) => ({ text, tone: "muted" as const })),
    ])],
  };
}
