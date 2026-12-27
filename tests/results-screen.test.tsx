// The Results screen and its view model: honest states (empty, not reported, snapshot label), nothing green
// without a PR or when stale, a PR shown only when it is a strict github.com pull request and never as a tappable
// link, and polling that pauses while another route covers the Fleet screen. react-native is replaced by plain
// host elements, so this proves the component logic and not native rendering. Data: Meute ec8a523 fixture output.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement, type ReactNode } from "react";
import TestRenderer, { act, type Renderer, type TestInstance } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({ pending: [] as Array<{ name: string; resolve(answer: unknown): void }> }));
vi.mock("react-native", () => {
  const element = (name: string) => (props: { children?: ReactNode }) => createElement(name, props, props.children);
  return {
    AppState: { currentState: "active", addEventListener: () => ({ remove: () => undefined }) },
    Text: element("Text"), View: element("View"), Pressable: element("Pressable"),
  };
});
vi.mock("@getpaseo/plugin/client/ui", () => ({
  ScrollView: (props: { children?: ReactNode }) => createElement("ScrollView", null, props.children),
}));
vi.mock("@getpaseo/plugin/client", () => ({
  useRpc: (contract: { name: string }) => () => new Promise((resolve) => host.pending.push({ name: contract.name, resolve })),
}));

import { Results } from "../client/results";
import { CHECKS_SNAPSHOT_NOTE, EMPTY_RESULTS, NOT_REPORTED, resultView } from "../client/results-model";
import { clearFleetOnTop, FleetHostContext, publishFleetOnTop } from "../client/screen-cover";
import type { ResultRow } from "../shared/contracts";
import { parseResults } from "../server/parsers";
import { FIXTURES } from "./helpers";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const theme = {
  colors: {
    statusSuccess: "SUCCESS", statusWarning: "WARNING", statusDanger: "DANGER", foreground: "FG", foregroundMuted: "MUTED",
    surface1: "S1", border: "B", accent: "A", accentForeground: "AF",
  },
} as never;

const parsed = parseResults(readFileSync(join(FIXTURES, "captured", "results.json"), "utf8"), []);
if (!parsed.ok) throw new Error("fixture");
const FIXTURE = parsed.data;
const ok = (data: unknown) => ({ ok: true, observedAt: new Date().toISOString(), data });
const data = (over: object = {}) => ok({ ...FIXTURE, ...over });
const failed = (code = "unavailable", message = "Meute did not answer in time") => ({ ok: false, observedAt: new Date().toISOString(), error: { code, message } });

let root: Renderer | undefined;
const walk = (node: unknown, out: string[]): string[] => {
  if (typeof node === "string") out.push(node);
  else if (Array.isArray(node)) node.forEach((child) => walk(child, out));
  else if (node && typeof node === "object") walk((node as { children?: unknown }).children, out);
  return out;
};
const text = () => walk(root!.toJSON(), []).join(" | ");
const nodes = (type: string) => root!.root.findAll((n: TestInstance) => n.type === type);
const colorOf = (label: string) => {
  const badge = nodes("Text").find((n) => [n.props["children"]].flat().join("") === label);
  return (badge?.props["style"] as { color?: string } | undefined)?.color;
};
const answer = async (value: unknown) => {
  const [entry] = host.pending.splice(0, 1);
  await act(async () => entry!.resolve(value));
};
const mount = async (hostId: string | null = null) => {
  await act(async () => {
    root = TestRenderer.create(createElement(FleetHostContext.Provider, { value: hostId }, createElement(Results, { theme, compact: true })));
  });
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 10, 25, 9, 0));
  host.pending = [];
  clearFleetOnTop("h1");
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  vi.useRealTimers();
});

describe("Results screen", () => {
  it("says it is a snapshot, not live CI, before and after the data arrives", async () => {
    await mount();
    expect(text()).toContain(CHECKS_SNAPSHOT_NOTE);
    expect(CHECKS_SNAPSHOT_NOTE).toBe("Checks are a snapshot taken when the draft PR was opened, not live CI.");
    await answer(data());
    expect(text()).toContain(CHECKS_SNAPSHOT_NOTE);
  });

  it("shows loading, then one card per ticket with every field", async () => {
    await mount();
    expect(text()).toContain("Loading…");
    await answer(data());
    expect(text()).not.toContain("Loading…");
    const shown = text();
    expect(shown).toContain("alpha/t-published");
    expect(shown).toContain("stage: done");
    expect(shown).toContain("published");
    expect(shown).toContain("approve");
    expect(shown).toContain("111111111111"); // the reviewed head, short (12)
    expect(shown).not.toContain("1".repeat(13));
    expect(shown).toContain("meute/t-published");
    expect(shown).toContain("https://github.com/alpha/repo/pull/12");
    expect(shown).toContain("pass (snapshot, not live)");
    expect(shown).toContain("stage: review");
    expect(shown).toContain("stage: resolve");
    expect(shown).toContain("changes");
    expect(nodes("ScrollView")).toHaveLength(1);
  });

  it("the empty state says no runs have reached review yet, with no cards", async () => {
    await mount();
    await answer(data({ results: [], truncated: false, unreadable: 0 }));
    expect(text()).toContain("No runs have reached review yet.");
    expect(EMPTY_RESULTS).toBe("No runs have reached review yet.");
    expect(text()).not.toContain("could not be read");
    expect(nodes("View").filter((n) => n.props["accessibilityRole"] === "alert")).toEqual([]);
  });

  it("an empty list with unreadable rows is not 'no runs'", async () => {
    await mount();
    await answer(data({ results: [], truncated: false, unreadable: 2 }));
    expect(text()).not.toContain("No runs have reached review yet.");
    expect(text()).toContain("No ticket could be read.");
    expect(text()).toContain("2 ticket(s) could not be read: this list is incomplete.");
  });

  it("warns when the list is cut or incomplete", async () => {
    await mount();
    await answer(data({ truncated: true, unreadable: 1 }));
    expect(text()).toContain("1 ticket(s) could not be read: this list is incomplete.");
    expect(text()).toContain("More tickets exist than Meute lists here; these are the newest.");
  });

  it("a null field reads 'not reported', never blank, none or green", async () => {
    await mount();
    await answer(data());
    const legacy = text().split("gamma/t-legacy")[1]!.split("alpha/")[0]!.split("delta/")[0]!;
    expect(legacy).toContain("not reported (this commit has not been reviewed yet)");
    expect(legacy.match(/not reported/g)!.length).toBeGreaterThanOrEqual(3); // verdict, head, PR, updated
    expect(legacy).toContain("none (no draft PR reported)");
  });

  it("a PR is plain selectable text, never a pressable link; no row has a link role", async () => {
    await mount();
    await answer(data());
    expect(nodes("Pressable").filter((n) => n.props["accessibilityRole"] === "link")).toEqual([]);
    const pr = nodes("Text").find((n) => n.props["children"] === "https://github.com/alpha/repo/pull/12");
    expect(pr?.props["selectable"]).toBe(true);
    expect(nodes("Pressable").map((n) => n.props["accessibilityLabel"])).toEqual([
      "All 7", "In progress 4", "Blocked 1", "Draft PR 1", "Approved, no PR 1",
      "All repos", "alpha", "beta", "delta", "gamma", "Refresh results",
    ]);
  });

  it("a hostile PR URL in an answer is never rendered (defence in depth: the view model refuses it)", async () => {
    await mount();
    const [real] = FIXTURE.results;
    await answer(ok({ results: [{ ...real, prUrl: "https://evil.example/o/r/pull/1" }], truncated: false, unreadable: 0 }));
    expect(text()).not.toContain("evil.example");
    expect(text()).toContain("none (no draft PR reported)");
  });

  it("the checks value is coloured only for a current PR answer; a failed refresh makes everything muted", async () => {
    await mount();
    await answer(data());
    expect(colorOf("pass (snapshot, not live)")).toBe("SUCCESS");
    expect(colorOf("approve")).toBe("SUCCESS");
    expect(colorOf("changes")).toBe("WARNING");
    await act(async () => { vi.advanceTimersByTime(30_000); });
    await answer(failed());
    expect(text()).toContain("Stale since");
    expect(colorOf("pass (snapshot, not live)")).toBe("MUTED");
    expect(colorOf("approve")).toBe("MUTED");
    expect(colorOf("changes")).toBe("MUTED");
  });

  it("an answer that ages with no new one loses its colours too, and the banner is an alert", async () => {
    await mount();
    await answer(data());
    await act(async () => { vi.advanceTimersByTime(30_000 * 2 + 1_000); });
    expect(nodes("View").filter((n) => n.props["accessibilityRole"] === "alert")).toHaveLength(1);
    expect(colorOf("pass (snapshot, not live)")).toBe("MUTED");
  });

  it("a failed first call says unavailable, with the freshness banner and the plain cause", async () => {
    await mount();
    await answer(failed("exit_nonzero", "Meute command failed (exit 1). This view needs a Meute with `meute results` (from ec8a523)."));
    expect(text()).toContain("Unavailable");
    expect(text()).toContain("The results are unavailable.");
    expect(text()).toContain("from ec8a523");
    expect(text()).not.toContain(EMPTY_RESULTS);
  });

  it("an error after good data keeps the data, marked stale, never the empty state", async () => {
    await mount();
    await answer(data());
    await act(async () => { vi.advanceTimersByTime(30_000); });
    await answer(failed());
    expect(text()).toContain("alpha/t-published");
    expect(text()).not.toContain(EMPTY_RESULTS);
  });

  it("Refresh asks again", async () => {
    await mount();
    await answer(data());
    const button = nodes("Pressable").find((n) => n.props["accessibilityLabel"] === "Refresh results")!;
    await act(async () => (button.props["onPress"] as () => void)());
    expect(host.pending).toHaveLength(1);
  });
});

describe("filters", () => {
  const chip = (label: string) => nodes("Pressable").find((n) => n.props["accessibilityLabel"] === label);
  const labels = () => nodes("Pressable").map((n) => n.props["accessibilityLabel"] as string);
  const press = async (label: string) => { await act(async () => (chip(label)!.props["onPress"] as () => void)()); };
  const selected = (label: string) => (chip(label)!.props["accessibilityState"] as { selected: boolean }).selected;
  const titles = () => nodes("Text").filter((n) => n.props["accessibilityRole"] === "header").map((n) => (n.props["children"] as string).replace(/ .*/, ""));
  const lines = () => nodes("Text").map((n) => [n.props["children"]].flat().join(""));
  const poll = async (value: unknown) => {
    await act(async () => { vi.advanceTimersByTime(30_000); });
    await answer(value);
  };
  const ALL = ["alpha/t-published", "delta/t-moved", "beta/t-blocked", "beta/t-approved", "alpha/t-inflight", "gamma/t-legacy", "delta/t-odd"];
  const STATES: Array<[string, string[]]> = [
    ["All 7", ALL],
    ["In progress 4", ["delta/t-moved", "alpha/t-inflight", "gamma/t-legacy", "delta/t-odd"]],
    ["Blocked 1", ["beta/t-blocked"]],
    ["Draft PR 1", ["alpha/t-published"]],
    ["Approved, no PR 1", ["beta/t-approved"]],
  ];
  const shown = async (value: unknown = data()) => { await mount(); await answer(value); };

  it.each(STATES)("%s gives exactly its tickets, in Meute's order", async (label, expected) => {
    await shown();
    await press(label);
    expect(titles()).toEqual(expected);
    expect(lines()).toContain(`${expected.length} of 7 tickets`);
    expect(STATES.map(([other]) => selected(other))).toEqual(STATES.map(([other]) => other === label));
  });

  it("a repo chip and a state chip combine, and the state counts follow the repo", async () => {
    await shown();
    expect(selected("All repos")).toBe(true);
    await press("beta");
    expect(labels().slice(0, 5)).toEqual(["All 2", "In progress 0", "Blocked 1", "Draft PR 0", "Approved, no PR 1"]);
    expect(titles()).toEqual(["beta/t-blocked", "beta/t-approved"]);
    await press("Approved, no PR 1");
    expect(titles()).toEqual(["beta/t-approved"]);
    expect(lines()).toContain("1 of 7 tickets");
    expect([selected("beta"), selected("All repos")]).toEqual([true, false]);
    await press("All repos");
    expect(titles()).toEqual(["beta/t-approved"]);
  });

  it("a repo that disappears on the next poll falls back to all repos", async () => {
    await shown();
    await press("beta");
    await poll(data({ results: FIXTURE.results.filter((row) => row.repo !== "beta") }));
    expect(chip("beta")).toBeUndefined();
    expect(selected("All repos")).toBe(true);
    expect(titles()).toEqual(ALL.filter((title) => !title.startsWith("beta/")));
    expect(labels()).toContain("All 5");
  });

  it("with fewer than two repos there is no repo row, and a chosen repo that is left alone reads as all", async () => {
    await shown();
    await press("beta");
    const [real] = FIXTURE.results;
    await poll(data({ results: [...FIXTURE.results.filter((row) => row.repo === "beta"), { ...real, repo: null, key: "none/t" }] }));
    expect(chip("All repos")).toBeUndefined();
    expect(chip("beta")).toBeUndefined();
    expect(titles()).toEqual(["beta/t-blocked", "beta/t-approved", "none/t"]);
  });

  it("a ticket with no repo is listed under All repos only", async () => {
    const [real] = FIXTURE.results;
    await shown(data({ results: [...FIXTURE.results, { ...real, repo: null, key: "none/t" }] }));
    expect(titles()).toContain("none/t");
    for (const repo of ["alpha", "beta", "delta", "gamma"]) {
      await press(repo);
      expect(titles()).not.toContain("none/t");
    }
  });

  it("an approved ticket with a draft PR is not 'Approved, no PR', and a ticket may match two chips", async () => {
    const [real] = FIXTURE.results;
    await shown(data({ results: [{ ...real, key: "alpha/t-both", phase: "in-flight", outcome: "approved" }] }));
    expect(labels().slice(0, 5)).toEqual(["All 1", "In progress 1", "Blocked 0", "Draft PR 1", "Approved, no PR 0"]);
  });

  it("no match and no tickets say different things", async () => {
    await shown();
    await press("alpha");
    await press("Blocked 0");
    expect(titles()).toEqual([]);
    expect(lines()).toContain("0 of 7 tickets");
    expect(lines()).toContain("No ticket matches these filters.");
    expect(lines()).not.toContain(EMPTY_RESULTS);
    await poll(data({ results: [] }));
    expect(lines()).toContain(EMPTY_RESULTS);
    expect(lines()).not.toContain("No ticket matches these filters.");
    expect(lines().filter((line) => / tickets$/.test(line))).toEqual([]);
    expect(labels()).toEqual(["Refresh results"]);
  });

  it.each([
    ["truncated", { truncated: true }, ["More tickets exist than Meute lists here; these are the newest."]],
    ["unreadable", { unreadable: 2 }, ["2 ticket(s) could not be read: this list is incomplete."]],
  ])("a %s answer keeps its warning and counts listed tickets under every filter", async (_name, over, warnings) => {
    await shown(data(over));
    for (const [label, expected] of STATES) {
      await press(label);
      expect(lines()).toEqual(expect.arrayContaining(warnings));
      expect(lines()).toContain(`${expected.length} of 7 listed tickets`);
    }
    await press("alpha");
    await press("Blocked 0");
    expect(lines()).toEqual(expect.arrayContaining(warnings));
    expect(lines()).toContain("0 of 7 listed tickets");
  });
});

describe("polling pause while another route covers the Fleet screen", () => {
  it("asks once, then not again while covered, and again after it returns", async () => {
    await mount("h1");
    await answer(data());
    await act(async () => { publishFleetOnTop("h1", false); });
    await act(async () => { vi.advanceTimersByTime(30_000 * 5); });
    expect(host.pending).toHaveLength(0);
    await act(async () => { publishFleetOnTop("h1", true); });
    expect(host.pending).toHaveLength(1);
  });

  it("a screen that is covered when it mounts asks nothing", async () => {
    publishFleetOnTop("h1", false);
    await mount("h1");
    await act(async () => { vi.advanceTimersByTime(30_000 * 3); });
    expect(host.pending).toHaveLength(0);
  });

  it("while polling, it polls every 30 seconds", async () => {
    await mount("h1");
    await answer(data());
    await act(async () => { vi.advanceTimersByTime(30_001); });
    expect(host.pending).toHaveLength(1);
  });
});

describe("the view model", () => {
  const base = (over: Partial<ResultRow> = {}): ResultRow => ({
    key: "a/b", repo: "a", ticket: "b", phase: "published", stage: "done", outcome: "published", verdict: "approve",
    reviewedHead: "c".repeat(40), branch: "meute/b", prUrl: "https://github.com/o/r/pull/1", checks: "pass", updated: "2026-12-14T03:00:00+00:00", ...over,
  });

  it("shortens the head to 12 characters, 64-character heads included", () => {
    expect(resultView(base(), false).reviewedHead).toBe("c".repeat(12));
    expect(resultView(base({ reviewedHead: "d".repeat(64) }), false).reviewedHead).toBe("d".repeat(12));
  });

  it("labels each check value as a snapshot, with a tone", () => {
    expect(resultView(base({ checks: "pass" }), false).checks).toEqual({ text: "pass (snapshot, not live)", tone: "success" });
    expect(resultView(base({ checks: "fail" }), false).checks).toEqual({ text: "fail (snapshot, not live)", tone: "danger" });
    expect(resultView(base({ checks: "pending" }), false).checks).toEqual({ text: "pending (snapshot, not live)", tone: "warning" });
    expect(resultView(base({ checks: "none" }), false).checks.tone).toBe("muted");
    expect(resultView(base({ checks: "none" }), false).checks.text).toMatch(/^none recorded/);
  });

  it("is never green without a PR, whatever the checks value says", () => {
    for (const checks of ["pass", "fail", "pending", "none"] as const) {
      expect(resultView(base({ prUrl: null, checks }), false).checks).toEqual({ text: "none (no draft PR reported)", tone: "muted" });
    }
  });

  it("drops every colour when stale", () => {
    const view = resultView(base(), true);
    expect([view.checks.tone, view.verdict.tone, view.stage.tone, view.outcome?.tone]).toEqual(["muted", "muted", "muted", "muted"]);
  });

  it("verdict tones, and 'not reported' for a null one", () => {
    expect(["approve", "changes", "reject"].map((v) => resultView(base({ verdict: v as never }), false).verdict.tone)).toEqual(["success", "warning", "danger"]);
    expect(resultView(base({ verdict: null, stage: "done" }), false).verdict).toEqual({ text: NOT_REPORTED, tone: "muted" });
    expect(resultView(base({ verdict: null, stage: "review" }), false).verdict.text).toBe("not reported (this commit has not been reviewed yet)");
    expect(resultView(base({ verdict: null, stage: "review-2" }), false).verdict.text).toContain("not been reviewed yet");
  });

  it("every null field is 'not reported'", () => {
    const view = resultView(base({ key: null, repo: null, ticket: null, reviewedHead: null, branch: null, updated: null, outcome: null }), false);
    expect([view.title, view.reviewedHead, view.branch, view.updated, view.outcome]).toEqual([NOT_REPORTED, NOT_REPORTED, NOT_REPORTED, NOT_REPORTED, null]);
    expect(resultView(base({ key: null }), false).title).toBe("a/b");
  });

  it("a blocked ticket is a danger outcome", () => {
    expect(resultView(base({ outcome: "blocked", prUrl: null, checks: "none" }), false).outcome).toEqual({ label: "blocked", tone: "danger" });
  });
});
