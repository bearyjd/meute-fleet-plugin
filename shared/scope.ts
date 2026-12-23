// The repo picker's rules, shared by the screen and its tests. Meute's own web page (tui/web/repos.js) and
// `meute repos fit` apply the same ones: change them together.
export type RepoState = "on" | "off" | "new";
export interface ScopeRow {
  readonly id: string;
  readonly name: string;
  readonly state: RepoState;
  readonly github: string | null;
  readonly description: string;
  readonly ready: boolean;
  readonly rank: number;
}
export interface ScopeCapacity {
  readonly runsPerWeek: number | null;
  readonly limitedBy: "timers" | "budget" | "no-timers" | "unknown";
  readonly affordablePerWeek: number | null;
  readonly avgCost: number | null;
}
/** Row id to "in scope?", only for rows whose state would change. */
export type Picks = ReadonlyMap<string, boolean>;
export type ScopeFilter = "all" | RepoState;

export const MAX_SPEC = 200;
export const REVIEW_UNCONFIRMED =
  "Meute did not confirm the review: it may have started. Look for a new manual run in Health & run before trying again, or you may pay for a second one.";
export const FIT_WEEKS = [1, 2, 4, 8] as const;

export function everyText(weeks: number | null): string {
  if (weeks === null || !Number.isFinite(weeks)) return "never";
  const days = weeks * 7;
  if (days < 1.5) return "every day";
  if (days < 14) return `every ${Math.round(days)} days`;
  if (weeks < 9) return `every ${Math.round(weeks * 10) / 10} weeks`;
  return `every ${Math.round(weeks / 4.345)} months`;
}

export const wanted = (row: ScopeRow, picks: Picks): boolean => picks.get(row.id) ?? row.state === "on";

export function pick(picks: Picks, row: ScopeRow, on: boolean): Picks {
  const next = new Map(picks);
  if (on === (row.state === "on")) next.delete(row.id);
  else next.set(row.id, on);
  return next;
}

/** One timer fire runs one item, so more repos never cost more a week: they wait longer. */
export function projectScope(cap: ScopeCapacity, on: number): { on: number; weeks: number | null; cost: number | null } {
  const runs = cap.runsPerWeek;
  return {
    on,
    weeks: runs && on ? on / runs : null,
    cost: runs && on && cap.avgCost !== null ? runs * cap.avgCost : null,
  };
}

/** The best-ranked configured repos that each get a run within `weeks`; repos never added are left alone. */
export function fitScope(rows: readonly ScopeRow[], cap: ScopeCapacity, weeks: number): Picks {
  const picks = new Map<string, boolean>();
  if (!cap.runsPerWeek) return picks;
  const room = Math.max(1, Math.floor(cap.runsPerWeek * weeks + 1e-9));
  rows.filter((row) => row.state !== "new").sort((a, b) => a.rank - b.rank).forEach((row, index) => {
    const keep = index < room && row.ready;
    if (keep !== (row.state === "on")) picks.set(row.id, keep);
  });
  return picks;
}

/** What keeping every repo at that pace would take, or null when today's schedule already does it. */
export function runsNeeded(cap: ScopeCapacity, on: number, weeks: number) {
  const runs = Math.ceil(on / weeks);
  if (!cap.runsPerWeek || runs <= cap.runsPerWeek) return null;
  return {
    runs, cost: cap.avgCost === null ? null : runs * cap.avgCost,
    affordable: cap.affordablePerWeek === null || runs <= cap.affordablePerWeek,
  };
}

export function limitText(cap: ScopeCapacity): string {
  switch (cap.limitedBy) {
    case "no-timers": return "No timer is installed on the Meute host, so nothing runs by itself.";
    case "unknown": return "The timer schedule could not be read, so the pace is unknown.";
    case "budget": return "The weekly ceiling is the limit: the timers fire more often than it can pay for.";
    case "timers": return cap.affordablePerWeek === null ? "The timers are the limit: one repo per fire."
      : `The timers are the limit, not the budget: the ceiling would pay for about ${Math.floor(cap.affordablePerWeek)} runs a week.`;
  }
}

const ORDER: Record<RepoState, number> = { on: 0, off: 1, new: 2 };
/** Every word must match, or the query is the repo's GitHub name or URL, as pasted (Meute's own page has no such match yet). */
export function filterRepos<Row extends ScopeRow>(rows: readonly Row[], filter: ScopeFilter, query: string): Row[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const pasted = githubName(query)?.toLowerCase();
  return rows
    .filter((row) => (filter === "all" || row.state === filter)
      && ((pasted !== undefined && row.github?.toLowerCase() === pasted)
        || words.every((word) => `${row.name} ${row.github ?? ""} ${row.description}`.toLowerCase().includes(word))))
    .sort((a, b) => ORDER[a.state] - ORDER[b.state] || a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
}

/** The picks as one request, and the first new repo that still needs its one line of description. */
export function scopeRequest(rows: readonly ScopeRow[], picks: Picks, specs: ReadonlyMap<string, string>) {
  const enable: string[] = [];
  const disable: string[] = [];
  const add: Array<{ id: string; spec: string }> = [];
  let missing: ScopeRow | null = null;
  for (const row of rows) {
    const on = picks.get(row.id);
    if (on === undefined || on === (row.state === "on")) continue;
    if (row.state !== "new") {
      (on ? enable : disable).push(row.name);
      continue;
    }
    const spec = (specs.get(row.id) ?? row.description).trim();
    if (!spec) missing ??= row;
    add.push({ id: row.id, spec });
  }
  return { enable, disable, add, missing, count: enable.length + disable.length + add.length };
}

/** owner/name when the text is a GitHub repo's name or URL. */
export function githubName(text: string): string | null {
  return /^(?:https:\/\/github\.com\/)?([A-Za-z0-9][A-Za-z0-9_-]*\/[A-Za-z0-9._-]+?)(?:\.git)?\/?$/.exec(text.trim())?.[1] ?? null;
}
