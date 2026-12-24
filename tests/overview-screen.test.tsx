// The "Needs you" section, on the real Fleet screen with mocked RPCs: what waits for the operator, and
// whether the fleet is healthy. What is unknown must never read as "nothing".
import { createElement, type ReactNode } from "react";
import TestRenderer, { act, type Renderer, type TestInstance } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ answers: {} as Record<string, unknown>, calls: [] as string[] }));
vi.mock("react-native", () => {
  const element = (name: string) => (props: { children?: ReactNode }) => createElement(name, props, props.children);
  return {
    Platform: { OS: "web" },
    AppState: { currentState: "active", addEventListener: () => ({ remove: () => undefined }) },
    Text: element("Text"), TextInput: element("TextInput"), View: element("View"), Pressable: element("Pressable"),
  };
});
vi.mock("@getpaseo/plugin/client/ui", () => ({
  ScrollView: (p: { children?: ReactNode }) => createElement("ScrollView", null, p.children),
  FlatList: (p: { data: unknown[]; renderItem(info: { item: unknown }): ReactNode; ListHeaderComponent?: ReactNode }) =>
    createElement("FlatList", null, p.ListHeaderComponent, ...p.data.map((item) => p.renderItem({ item }))),
}));
vi.mock("@getpaseo/plugin/client", () => ({
  useRpc: (contract: { name: string }) => () => {
    h.calls.push(contract.name);
    return Promise.resolve(h.answers[contract.name] ?? { ok: false, observedAt: "", error: { code: "disabled", message: "off" } });
  },
}));

import { FleetScreen } from "../client/fleet-screen";
import { repoSelection } from "../client/repo-selection";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const theme = { colors: { statusSuccess: "SUCCESS", statusWarning: "WARNING", statusDanger: "DANGER", foreground: "FG", foregroundMuted: "MUTED" } } as never;

const FINDINGS = "fleet.findings.list";
const ROADMAP = "fleet.roadmap.get";
const HEALTH = "fleet.health.get";
const NOTHING = "Nothing is waiting for you";
const HANGS = new Promise(() => undefined);
const FAILED = { ok: false, observedAt: "", error: { code: "command_failed", message: "meute failed" } };
const ok = (data: unknown) => ({ ok: true, observedAt: "", data });
const findings = (rows: Array<[state: string, severity: string, settled?: object]>, skipped = 0) => ok({
  skipped, decisions: false, promote: false,
  findings: rows.map(([state, severity, settled], i) => ({
    id: `repo${i}/r#1`, report: `repo${i}/r`, n: 1, repo: `repo${i}`, severity, title: `T${i}`, location: "", state, inherited: "", verdict: "", pr: "", ...settled,
  })),
});
const roadmap = (states: string[], over: object = {}, item: object = {}) => ok({
  desired: "running", installed: true, driver_running: false, finished: false, working_on: null, wait: null, plan: null,
  proposed_rev: "0".repeat(16), setup: [], repos: [], allowed: false,
  items: states.map((state, i) => ({
    id: `R-${i + 1}`, repo: "sample", title: `Item ${i + 1}`, spec: "s", after: [], waits_for: [], state, reason: null, branch: null,
    pr_url: null, checks: null, needs_pull: false, rev: "0".repeat(16), actions: [], updated: "", ...item,
  })),
  ...over,
});
const health = (state: string, problems: string[] = []) => ok({ state, problems });

let root: Renderer | undefined;
const nodes = (type: string) => root!.root.findAll((n: TestInstance) => n.type === type);
const shown = () => nodes("Text").map((n) => ({
  text: [n.props["children"]].flat().join(""), color: (n.props["style"] as { color?: string } | undefined)?.color,
}));
const texts = () => shown().map(({ text }) => text);
const button = (label: string) => nodes("Pressable").find((n) => n.props["accessibilityLabel"] === label);
const press = async (label: string) => {
  expect(button(label), label).toBeDefined();
  await act(async () => (button(label)!.props["onPress"] as () => void)());
};
const selected = (label: string) => (button(label)?.props["accessibilityState"] as { selected?: boolean } | undefined)?.selected;
const mount = async () => {
  await act(async () => { root = TestRenderer.create(createElement(FleetScreen, { theme, layout: { compact: true } } as never)); });
  expect(selected("Needs you"), "the screen opens on Needs you").toBe(true);
};
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 24, 9, 0));
  h.calls = [];
  h.answers = { [FINDINGS]: findings([]), [ROADMAP]: roadmap([]), [HEALTH]: health("healthy") };
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  repoSelection.set([]);
  vi.useRealTimers();
});

describe("Needs you", () => {
  it("counts a mixed list over all repos, whatever the repo picker remembers", async () => {
    repoSelection.set(["repo0"]);
    h.answers = {
      [FINDINGS]: findings([["new", "CRITICAL"], ["new", "HIGH"], ["new", "LOW"], ["dismissed", "HIGH"], ["seen", "CRITICAL"], ["actioned", "HIGH"]]),
      [ROADMAP]: roadmap(["proposed", "proposed", "proposed", "blocked", "blocked", "merge", "ready", "building", "delivered", "skipped"]),
      [HEALTH]: health("unhealthy", ["timer never fired", "log is old"]),
    };
    await mount();
    expect(shown()).toEqual(expect.arrayContaining([
      { text: "3 new findings, 2 of them CRITICAL or HIGH", color: "DANGER" },
      { text: "3 need your approval", color: "WARNING" },
      { text: "2 blocked", color: "DANGER" },
      { text: "1 ready for you to merge", color: "SUCCESS" },
      { text: "Unhealthy", color: "DANGER" },
    ]));
    expect(texts()).toEqual(expect.arrayContaining(["timer never fired", "log is old"]));
    expect(texts()).not.toContain(NOTHING);
    expect(texts().join("\n")).not.toMatch(/incomplete|unavailable/i);
  });

  it("asks only the three sources, findings and roadmap every 30 s and health every 60 s", async () => {
    await mount();
    const count = () => [FINDINGS, ROADMAP, HEALTH].map((name) => h.calls.filter((call) => call === name).length);
    expect(count()).toEqual([1, 1, 1]);
    await wait(29_000);
    expect(count()).toEqual([1, 1, 1]);
    await wait(2_000);
    expect(count()).toEqual([2, 2, 1]);
    await wait(30_000);
    expect(count()).toEqual([3, 3, 2]);
    expect(new Set(h.calls).size).toBe(3);
  });

  it("a failed roadmap call reads unavailable while findings and health still show", async () => {
    h.answers[ROADMAP] = FAILED;
    h.answers[FINDINGS] = findings([["new", "LOW"]]);
    await mount();
    expect(texts()).toEqual(expect.arrayContaining(["Roadmap unavailable", "1 new finding, 0 of them CRITICAL or HIGH", "Healthy"]));
    expect(texts().join("\n")).not.toMatch(/approval|blocked|merge/);
  });

  it("failed findings and health read unavailable, never 0 or healthy", async () => {
    h.answers[FINDINGS] = FAILED;
    h.answers[HEALTH] = FAILED;
    await mount();
    expect(texts()).toEqual(expect.arrayContaining(["Findings unavailable", "Health unavailable: treat as unhealthy", "0 need your approval"]));
    expect(texts().join("\n")).not.toMatch(/new finding|Healthy/);
  });

  it.each<[string, string, number, string, string[]]>([
    ["findings", FINDINGS, 30_001, "Findings unavailable", ["Last answer: 1 new finding, 0 of them CRITICAL or HIGH, not current"]],
    ["roadmap", ROADMAP, 30_001, "Roadmap unavailable",
      ["Last answer: 0 need your approval, not current", "Last answer: 0 blocked, not current", "Last answer: 1 ready for you to merge, not current"]],
    ["health", HEALTH, 60_001, "Health unavailable: treat as unhealthy", ["Last answer Healthy, not current: treat as unhealthy"]],
  ])("a failed %s refresh reads unavailable beside the last answer, until the next good one", async (_name, source, after, unavailable, last) => {
    h.answers[FINDINGS] = findings([["new", "LOW"]]);
    h.answers[ROADMAP] = roadmap(["merge"]);
    await mount();
    expect(texts().join("\n")).not.toMatch(/unavailable/i);
    const good = h.answers[source];
    h.answers[source] = FAILED;
    await wait(after);
    const lines = shown();
    const at = lines.findIndex(({ text }) => text === unavailable);
    expect(lines.slice(at, at + 1 + last.length)).toEqual([unavailable, ...last].map((text) => ({ text, color: "MUTED" })));
    expect(texts().filter((text) => / unavailable/.test(text)), "the other two sources still answer").toEqual([unavailable]);
    h.answers[source] = good;
    await wait(120_000);
    expect(texts().join("\n")).not.toMatch(/unavailable|not current/i);
  });

  it("offers no write action, not even Fix permissions on a refusal that can be fixed", async () => {
    h.answers[ROADMAP] = { ...FAILED, error: { code: "unsafe_config", message: "Unsafe configuration", fixable: true } };
    await mount();
    const buttons = nodes("Pressable").map((n) => String(n.props["accessibilityLabel"]));
    expect(buttons.slice(buttons.indexOf("Settings") + 1)).toEqual(["Open Inbox", "Open Roadmap", "Open Health & run"]);
  });

  describe(NOTHING, () => {
    it("shows for current, complete, all-zero answers from a healthy fleet", async () => {
      h.answers[ROADMAP] = roadmap(["ready", "delivered", "skipped"]);
      await mount();
      expect(shown()).toContainEqual({ text: NOTHING, color: "SUCCESS" });
    });

    it.each<[string, Record<string, unknown>]>([
      ["findings failed", { [FINDINGS]: FAILED }],
      ["the roadmap failed", { [ROADMAP]: FAILED }],
      ["findings have not answered", { [FINDINGS]: HANGS }],
      ["the roadmap has not answered", { [ROADMAP]: HANGS }],
      ["a report was skipped", { [FINDINGS]: findings([], 1) }],
      ["a finding is new", { [FINDINGS]: findings([["new", "LOW"]]) }],
      ["an item needs approval", { [ROADMAP]: roadmap(["proposed"]) }],
      ["an item is blocked", { [ROADMAP]: roadmap(["blocked"]) }],
      ["an item is ready to merge", { [ROADMAP]: roadmap(["merge"]) }],
      ["the fleet is unhealthy", { [HEALTH]: health("unhealthy", ["timer never fired"]) }],
      ["health is unknown", { [HEALTH]: health("unknown") }],
      ["health failed", { [HEALTH]: FAILED }],
      ["health has not answered", { [HEALTH]: HANGS }],
    ])("does not show when %s", async (_name, answers) => {
      Object.assign(h.answers, answers);
      await mount();
      expect(texts()).not.toContain(NOTHING);
    });

    const plan = (state: string, kind = "plan", message: string | null = "the plan has no item list") => ({ plan: { kind, repo: "sample", state, message, at: new Date(2026, 11, 24, 8, 0).toISOString() } });
    const NO_DRIVER = "Nothing on the Meute host works through the roadmap yet. Run `meute roadmap install` there once.";
    it.each<[string, unknown, string]>([
      ["a repo needs setting up", roadmap(["ready"], { setup: [{ repo: "sample", problems: ["add roadmap-build to the tasks of sample"] }] }),
        "Set up on the Meute host: add roadmap-build to the tasks of sample"],
      ["no driver is installed for an open item", roadmap(["ready"], { installed: false }), NO_DRIVER],
      ["no driver is installed for a requested plan", roadmap([], { installed: false, ...plan("requested") }), NO_DRIVER],
      ["a plan failed", roadmap([], plan("failed")), "Plan for sample failed: the plan has no item list"],
      ["the research failed without a reason", roadmap([], plan("failed", "discover", null)), "New features for sample failed: no reason given"],
      ["merged work was not pulled", roadmap(["delivered"], {}, { needs_pull: true }), "1 merged, but not in the local base branch on the Meute host yet: pull there"],
      ["approved items stand still", roadmap(["ready", "ready", "delivered"], { desired: "stopped" }), "2 approved, but the roadmap is stopped"],
      ["approved items stand still in a step", roadmap(["building", "review", "resolve", "review-2", "publish", "delivered", "skipped"], { desired: "stopped" }),
        "5 approved, but the roadmap is stopped"],
      ["Meute could not pull merged work itself", roadmap(["delivered"], { sync: true }, { needs_pull: true }),
        "1 merged, but Meute could not pull into the local base branch: check the checkout on the Meute host"],
      ["a repo with a requested plan needs setting up", roadmap(["delivered"], { ...plan("requested"), setup: [{ repo: "sample", problems: ["copy the task"] }] }),
        "Set up on the Meute host: copy the task"],
    ])("does not show when %s, and says so", async (_name, answer, text) => {
      h.answers[ROADMAP] = answer;
      await mount();
      expect(texts()).not.toContain(NOTHING);
      expect(shown()).toContainEqual({ text, color: "WARNING" });
      h.answers[ROADMAP] = HANGS;
      await wait(120_002);
      expect(shown()).toContainEqual({ text: `Last answer: ${text}, not current`, color: "MUTED" });
    });

    it.each<[string, unknown]>([
      ["no driver is installed and nothing is open", roadmap(["delivered", "skipped"], { installed: false })],
      ["a driver runs without being installed", roadmap(["ready"], { installed: false, driver_running: true })],
      ["a plan is done", roadmap([], plan("done"))],
      ["the roadmap is paused on purpose", roadmap(["ready", "building"], { desired: "paused" })],
      ["the roadmap is stopped with nothing approved", roadmap(["delivered", "skipped"], { desired: "stopped" })],
      ["set-up problems are of a repo with nothing open", roadmap(["delivered"], { ...plan("done"), setup: [{ repo: "sample", problems: ["copy the task"] }] })],
      ["another repo's problems are listed", roadmap(["ready"], { setup: [{ repo: "other", problems: ["copy the task"] }] })],
    ])("still shows when %s", async (_name, answer) => {
      h.answers[ROADMAP] = answer;
      await mount();
      expect(texts()).toContain(NOTHING);
    });

    it("a failed plan is said for a week, or for as long as its time is not known", async () => {
      const failedAt = (at: string | null) => roadmap([], { plan: { ...plan("failed").plan, at } });
      const week = 7 * 24 * 60 * 60_000;
      for (const [at, said] of [[new Date(Date.now() - week).toISOString(), true], [new Date(Date.now() - week - 1).toISOString(), false], [new Date(Date.now() + week).toISOString(), true], [null, true], ["?", true]] as const) {
        h.answers[ROADMAP] = failedAt(at);
        await mount();
        expect([texts().some((text) => text.startsWith("Plan for sample failed")), texts().includes(NOTHING)], String(at)).toEqual([said, !said]);
        await act(async () => root!.unmount());
      }
      root = undefined;
    });

    it("still shows when Meute settled every new finding, and the inbox agrees", async () => {
      h.answers[FINDINGS] = findings([
        ["new", "HIGH", { inherited: "dismissed" }], ["new", "CRITICAL", { verdict: "superseded" }], ["new", "LOW", { verdict: "gone" }],
      ]);
      await mount();
      expect(texts()).toEqual(expect.arrayContaining([NOTHING, "0 new findings, 0 of them CRITICAL or HIGH"]));
      await press("Open Inbox");
      expect(texts()).toEqual(expect.arrayContaining(["3 of 3 findings", "dismissed (seen before)", "superseded", "gone"]));
      expect(texts()).not.toContain("new");
      for (const [chip, count] of [["New", 0], ["Open", 0], ["Dismissed", 1]] as const) {
        await press(chip);
        expect(texts(), chip).toContain(`${count} of 3 findings`);
      }
    });

    it.each<[string, string, unknown, number]>([
      ["findings fail later", FINDINGS, FAILED, 30_001], ["the roadmap fails later", ROADMAP, FAILED, 30_001],
      ["findings go quiet", FINDINGS, HANGS, 60_002], ["the roadmap goes quiet", ROADMAP, HANGS, 60_002],
      ["health fails later", HEALTH, FAILED, 60_001], ["health goes quiet", HEALTH, HANGS, 120_002],
    ])("goes away when %s", async (_name, source, answer, after) => {
      await mount();
      expect(texts()).toContain(NOTHING);
      h.answers[source] = answer;
      await wait(after);
      expect(texts()).not.toContain(NOTHING);
      expect(texts().filter((text) => /^Last answer: .*, not current$/.test(text))).toHaveLength(source === FINDINGS ? 1 : source === ROADMAP ? 3 : 0);
    });
  });

  it("says that the count may be incomplete when reports were skipped", async () => {
    h.answers[FINDINGS] = findings([["new", "HIGH"]], 2);
    await mount();
    expect(shown()).toContainEqual({ text: "2 report(s) could not be read: this count may be incomplete.", color: "WARNING" });
  });

  it("a stale answer has no success colour and says it is not current", async () => {
    h.answers[FINDINGS] = findings([["new", "LOW"]]);
    h.answers[ROADMAP] = roadmap(["merge"]);
    await mount();
    expect(shown()).toEqual(expect.arrayContaining([{ text: "Healthy", color: "SUCCESS" }, { text: "1 ready for you to merge", color: "SUCCESS" }]));
    h.answers[HEALTH] = HANGS;
    h.answers[ROADMAP] = HANGS;
    await wait(120_002);
    expect(shown()).toEqual(expect.arrayContaining([
      { text: "Last answer Healthy, not current: treat as unhealthy", color: "MUTED" },
      { text: "Last answer: 1 ready for you to merge, not current", color: "MUTED" },
    ]));
    expect(shown().filter(({ color }) => color === "SUCCESS")).toEqual([]);
  });

  it.each([["Open Inbox", "Inbox"], ["Open Roadmap", "Roadmap"], ["Open Health & run", "Health & run"]])("%s opens %s", async (label, section) => {
    await mount();
    await press(label);
    expect([selected(section), selected("Needs you")]).toEqual([true, false]);
    expect(button(label)).toBeUndefined();
  });

  it("Open Inbox leaves the inbox filters as they were", async () => {
    await mount();
    await press("Inbox");
    await press("Dismissed");
    await press("Needs you");
    await press("Open Inbox");
    expect([selected("Dismissed"), selected("All")]).toEqual([true, false]);
  });
});
