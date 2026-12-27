// The "Needs you" section, on the real Fleet screen with mocked RPCs: what waits for the operator, and
// whether the fleet is healthy. What is unknown must never read as "nothing".
import { createElement, type ReactNode } from "react";
import TestRenderer, { act, type Renderer, type TestInstance } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ answers: {} as Record<string, unknown>, calls: [] as string[], open: 0, most: 0, listeners: [] as Array<(next: string) => void> }));
vi.mock("react-native", () => {
  const element = (name: string) => (props: { children?: ReactNode }) => createElement(name, props, props.children);
  return {
    Platform: { OS: "web" },
    AppState: {
      currentState: "active",
      addEventListener: (_event: string, listener: (next: string) => void) => {
        h.listeners.push(listener);
        return { remove: () => { h.listeners = h.listeners.filter((entry) => entry !== listener); } };
      },
    },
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
    const answer = Promise.resolve(h.answers[contract.name] ?? { ok: false, observedAt: "", error: { code: "disabled", message: "off" } });
    h.open += 1;
    h.most = Math.max(h.most, h.open);
    const settled = () => { h.open -= 1; };
    answer.then(settled, settled);
    return answer;
  },
}));

import { FleetScreen } from "../client/fleet-screen";
import { repoSelection } from "../client/repo-selection";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const theme = { colors: { statusSuccess: "SUCCESS", statusWarning: "WARNING", statusDanger: "DANGER", foreground: "FG", foregroundMuted: "MUTED" } } as never;

const FINDINGS = "fleet.findings.list";
const ROADMAP = "fleet.roadmap.get";
const HEALTH = "fleet.health.get";
const RESULTS = "fleet.results.list";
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
const ago = (days: number) => new Date(Date.now() - days * 24 * 60 * 60_000).toISOString();
const results = (rows: object[], over: object = {}) => ok({
  truncated: false, unreadable: 0,
  results: rows.map((row, i) => ({
    key: `sample/t-${i + 1}`, repo: "sample", ticket: `t-${i + 1}`, phase: "done", stage: "done", outcome: null, verdict: null,
    reviewedHead: null, branch: `meute/t-${i + 1}`, prUrl: null, checks: "none", updated: ago(1), ...row,
  })),
  ...over,
});

let root: Renderer | undefined;
const nodes = (type: string) => root!.root.findAll((n: TestInstance) => n.type === type);
const shown = () => nodes("Text").map((n) => ({
  text: [n.props["children"]].flat().join(""), color: (n.props["style"] as { color?: string } | undefined)?.color,
}));
const texts = () => shown().map(({ text }) => text);
/** What one card says: the texts from its title to the next card's. */
const card = (title: string) => {
  const all = texts();
  const from = all.lastIndexOf(title) + 1; // the section chips come first and share a name
  expect(from, title).toBeGreaterThan(0);
  const end = all.findIndex((text, i) => i >= from && ["Findings", "Roadmap", "Tickets", "Fleet health"].includes(text));
  return all.slice(from, end === -1 ? undefined : end);
};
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
  h.open = h.most = 0;
  h.answers = { [FINDINGS]: findings([]), [ROADMAP]: roadmap([]), [HEALTH]: health("healthy"), [RESULTS]: results([]) };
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
      [RESULTS]: results([]),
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

  it("asks only the four sources, findings, roadmap and results every 30 s and health every 60 s", async () => {
    await mount();
    const count = () => [FINDINGS, ROADMAP, RESULTS, HEALTH].map((name) => h.calls.filter((call) => call === name).length);
    expect(count()).toEqual([1, 1, 1, 1]);
    await wait(29_000);
    expect(count()).toEqual([1, 1, 1, 1]);
    await wait(2_000);
    expect(count()).toEqual([2, 2, 2, 1]);
    await wait(30_000);
    expect(count()).toEqual([3, 3, 3, 2]);
    expect(new Set(h.calls).size).toBe(4);
  });

  it("a failed roadmap call reads unavailable while findings and health still show", async () => {
    h.answers[ROADMAP] = FAILED;
    h.answers[FINDINGS] = findings([["new", "LOW"]]);
    await mount();
    expect(texts()).toEqual(expect.arrayContaining(["Roadmap unavailable", "1 new finding, 0 of them CRITICAL or HIGH", "Healthy"]));
    expect(card("Roadmap").join("\n")).not.toMatch(/approval|blocked|merge/);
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
    h.answers[ROADMAP] = h.answers[RESULTS] = { ...FAILED, error: { code: "unsafe_config", message: "Unsafe configuration", fixable: true } };
    await mount();
    const buttons = nodes("Pressable").map((n) => String(n.props["accessibilityLabel"]));
    expect(buttons.slice(buttons.indexOf("Settings") + 1)).toEqual(["Open Inbox", "Open Roadmap", "Open Results", "Open Health & run"]);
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

    // The tickets wait for findings, so when findings go quiet neither is current: 1 + 2 lines.
    it.each<[string, string, unknown, number, number]>([
      ["findings fail later", FINDINGS, FAILED, 30_001, 1], ["the roadmap fails later", ROADMAP, FAILED, 30_001, 3],
      ["findings go quiet", FINDINGS, HANGS, 60_002, 3], ["the roadmap goes quiet", ROADMAP, HANGS, 60_002, 3],
      ["health fails later", HEALTH, FAILED, 60_001, 0], ["health goes quiet", HEALTH, HANGS, 120_002, 0],
      ["the tickets fail later", RESULTS, FAILED, 30_001, 2], ["the tickets go quiet", RESULTS, HANGS, 60_002, 2],
    ])("goes away when %s", async (_name, source, answer, after, old) => {
      await mount();
      expect(texts()).toContain(NOTHING);
      h.answers[source] = answer;
      await wait(after);
      expect(texts()).not.toContain(NOTHING);
      expect(texts().filter((text) => /^Last answer: .*, not current$/.test(text))).toHaveLength(old);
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

  it.each([["Open Inbox", "Inbox"], ["Open Roadmap", "Roadmap"], ["Open Results", "Results"], ["Open Health & run", "Health & run"]])("%s opens %s", async (label, section) => {
    await mount();
    await press(label);
    expect([selected(section), selected("Needs you")]).toEqual([true, false]);
    expect(button(label)).toBeUndefined();
  });

  describe("Tickets", () => {
    const PR = "https://github.com/o/sample/pull/7";
    const NOTE = "From Meute's records of the last 7 days, or of an unknown time: some may already be merged or closed.";
    const blocked = (over: object = {}) => ({ outcome: "blocked", ...over });
    const published = (over: object = {}) => ({ outcome: "published", phase: "published", prUrl: PR, ...over });
    const CLEAR = ["0 blocked", "0 with a draft pull request to review"];

    it("a recent blocked ticket is counted and holds back the all-clear", async () => {
      h.answers[RESULTS] = results([blocked()]);
      await mount();
      expect(shown()).toContainEqual({ text: "1 blocked", color: "DANGER" });
      expect(card("Tickets")).toEqual(expect.arrayContaining(["1 blocked", "0 with a draft pull request to review"]));
      expect(texts()).not.toContain(NOTHING);
      expect(texts()).not.toContain(NOTE);
    });

    it("a recent draft pull request is counted, with the merged-or-closed note", async () => {
      h.answers[RESULTS] = results([published()]);
      await mount();
      expect(shown()).toEqual(expect.arrayContaining([
        { text: "1 with a draft pull request to review", color: "WARNING" }, { text: NOTE, color: "MUTED" },
      ]));
      expect(card("Tickets")).toContain("0 blocked");
      expect(texts()).not.toContain(NOTHING);
    });

    it("counts neither a published ticket without a pull request nor one that is approved or in flight", async () => {
      h.answers[RESULTS] = results([published({ prUrl: null }), { outcome: "approved", prUrl: PR }, { prUrl: PR }]);
      await mount();
      expect(card("Tickets")).toEqual(expect.arrayContaining(CLEAR));
      expect(texts()).toContain(NOTHING);
    });

    it("counts the last 7 days, and a ticket whose time is missing, unreadable or in the future", async () => {
      for (const [updated, counted] of [[ago(8), false], [ago(7), true], [ago(-1), true], [null, true], ["?", true], ["", true]] as const) {
        h.answers[RESULTS] = results([published({ updated }), blocked({ updated })]);
        await mount();
        const n = counted ? 1 : 0;
        expect(card("Tickets"), String(updated)).toEqual(expect.arrayContaining([`${n} blocked`, `${n} with a draft pull request to review`]));
        expect([texts().includes(NOTE), texts().includes(NOTHING)], String(updated)).toEqual([counted, !counted]);
        await act(async () => root!.unmount());
      }
      root = undefined;
    });

    it("a ticket on the Roadmap card by its pull request is counted only there", async () => {
      h.answers[ROADMAP] = roadmap(["merge"], {}, { pr_url: PR });
      h.answers[RESULTS] = results([published()]);
      await mount();
      expect(card("Roadmap")).toContain("1 ready for you to merge");
      expect(card("Tickets")).toEqual(expect.arrayContaining(CLEAR));
      expect(texts()).not.toContain(NOTE);
    });

    it.each(["skipped", "delivered"])("a blocked ticket on the branch of a %s roadmap item does not hold back the all-clear", async (state) => {
      h.answers[ROADMAP] = roadmap([state], {}, { branch: "meute/t-1" });
      h.answers[RESULTS] = results([blocked()]);
      await mount();
      expect(card("Tickets")).toEqual(expect.arrayContaining(CLEAR));
      expect(texts()).toContain(NOTHING);
    });

    it.each<[string, string, object, string]>([
      ["was retried and is ready", "ready", { branch: null }, "RM-1"],
      ["was retried and is building", "building", { branch: null }, "RM-1"],
      ["was brought back", "proposed", { branch: null }, "RM-1-2"],
      ["was delivered on a later attempt", "delivered", { branch: "meute/rm-1-2" }, "RM-1"],
    ])("the blocked ticket of an earlier attempt is left out when the item %s", async (_name, state, item, ticket) => {
      h.answers[ROADMAP] = roadmap([state], {}, item);
      h.answers[RESULTS] = results([blocked({ ticket, branch: "meute/rm-1" })]);
      await mount();
      expect(card("Tickets")).toEqual(expect.arrayContaining(CLEAR));
    });

    it.each<[string, object, object]>([
      ["of another item", {}, { ticket: "RM-2" }],
      ["of the same item number in another repo", { repo: "other" }, {}],
      ["only named like one", {}, { ticket: "XRM-1" }],
      ["of the attempt the item still has", { branch: "meute/rm-1" }, {}],
    ])("a ticket %s is still counted", async (_name, item, row) => {
      h.answers[ROADMAP] = roadmap(["ready"], {}, { branch: null, ...item });
      h.answers[RESULTS] = results([blocked({ ticket: "RM-1", branch: "meute/rm-1", ...row })]);
      await mount();
      expect(card("Tickets")).toContain("1 blocked");
      expect(texts()).not.toContain(NOTHING);
    });

    it("a cut-off list is complete for the last 7 days once it reaches an older ticket", async () => {
      h.answers[RESULTS] = results([blocked(), blocked({ updated: ago(8) })], { truncated: true });
      await mount();
      expect(card("Tickets")).toContain("1 blocked");
      expect(texts().filter((text) => text.startsWith("More tickets exist"))).toEqual([]);
    });

    it("a cut-off list with only an old ticket and nothing open leaves the all-clear", async () => {
      h.answers[RESULTS] = results([blocked({ updated: ago(8) })], { truncated: true });
      await mount();
      expect(card("Tickets")).toEqual(expect.arrayContaining(CLEAR));
      expect(texts()).toContain(NOTHING);
    });

    it.each<[string, string, object, object]>([
      ["is still being worked on", "review", { branch: "meute/t-1" }, {}],
      ["has the branch in another repo", "delivered", { branch: "meute/t-1", repo: "other" }, {}],
      ["has no branch, like the ticket", "delivered", { branch: null }, { branch: null }],
      ["has an empty branch, like the ticket", "delivered", { branch: "" }, { branch: "" }],
      ["has another pull request and branch", "delivered", { branch: "meute/x", pr_url: `${PR}0` }, { prUrl: PR }],
    ])("a ticket is still counted when the roadmap item %s", async (_name, state, item, row) => {
      h.answers[ROADMAP] = roadmap([state], {}, item);
      h.answers[RESULTS] = results([blocked(row)]);
      await mount();
      expect(card("Tickets")).toContain("1 blocked");
      expect(texts()).not.toContain(NOTHING);
    });

    it("a failed call reads unavailable, never 0, and keeps the all-clear away", async () => {
      h.answers[RESULTS] = FAILED;
      await mount();
      expect(shown()).toContainEqual({ text: "Tickets unavailable", color: "MUTED" });
      expect(card("Tickets").join("\n")).not.toMatch(/blocked|pull request/);
      expect(texts()).not.toContain(NOTHING);
    });

    it.each<[string, object, string]>([
      ["a ticket could not be read", { unreadable: 2 }, "2 ticket(s) could not be read: this count may be incomplete."],
      ["Meute lists only the newest", { truncated: true }, "More tickets exist than Meute lists here: this count may be incomplete."],
    ])("keeps the all-clear away, and says why, when %s", async (_name, over, text) => {
      h.answers[RESULTS] = results([], over);
      await mount();
      expect(texts()).not.toContain(NOTHING);
      expect(shown()).toContainEqual({ text, color: "WARNING" });
    });

    it("an answer that is no longer current says so and takes the all-clear away", async () => {
      await mount();
      expect(texts()).toContain(NOTHING);
      h.answers[RESULTS] = FAILED;
      await wait(30_001);
      expect(card("Tickets")).toEqual(expect.arrayContaining(["Tickets unavailable", ...CLEAR.map((text) => `Last answer: ${text}, not current`)]));
      expect(texts()).not.toContain(NOTHING);
    });

    const held = () => {
      let settle!: { resolve(answer: unknown): void; reject(error: Error): void };
      const promise = new Promise((resolve, reject) => { settle = { resolve, reject }; });
      return { promise, ...settle };
    };
    const calls = (name: string) => h.calls.filter((call) => call === name).length;

    it.each<[string, (call: ReturnType<typeof held>) => void]>([
      ["succeeds", (call) => call.resolve(findings([]))],
      ["answers with an error", (call) => call.resolve(FAILED)],
      ["is rejected", (call) => call.reject(new Error("Daemon client closed"))],
    ])("asks for the tickets only once the findings call in flight %s", async (_name, settle) => {
      const call = held();
      h.answers[FINDINGS] = call.promise;
      await mount();
      await wait(5_000);
      expect([calls(FINDINGS), calls(ROADMAP), calls(HEALTH), calls(RESULTS)]).toEqual([1, 1, 1, 0]);
      expect(card("Tickets")).toContain("Loading…");
      await act(async () => settle(call));
      expect(calls(RESULTS)).toBe(1);
      expect(card("Tickets")).toEqual(expect.arrayContaining(CLEAR));
    });

    it("never has more than 3 calls in flight, also when the tickets answer slowly", async () => {
      const slow = [held(), held(), held(), held()];
      [h.answers[FINDINGS], h.answers[ROADMAP], h.answers[HEALTH], h.answers[RESULTS]] = slow.map(({ promise }) => promise);
      await mount();
      expect(h.most).toBe(3);
      await act(async () => slow[0]!.resolve(findings([])));
      expect([calls(RESULTS), h.most]).toEqual([1, 3]);
      await wait(31_000); // the next findings call is due, and the tickets have not answered yet
      expect([calls(FINDINGS), h.most]).toEqual([1, 3]);
      await act(async () => slow[3]!.resolve(results([])));
      expect([calls(FINDINGS), h.most]).toEqual([2, 3]);
    });

    it("never has more than 3 calls in flight when the app resumes while calls are still open", async () => {
      const names = [FINDINGS, ROADMAP, HEALTH, RESULTS];
      const first = [held(), held(), held(), held()];
      names.forEach((name, i) => { h.answers[name] = first[i]!.promise; });
      const counts = () => names.map(calls);
      const appState = (next: string) => act(async () => { for (const listener of [...h.listeners]) listener(next); });
      await mount();
      for (let i = 0; i < 2; i += 1) {
        await appState("background");
        await appState("active");
      }
      expect([counts(), h.open, h.most]).toEqual([[1, 1, 1, 0], 3, 3]);
      const second = held();
      h.answers[FINDINGS] = second.promise;
      await act(async () => first[0]!.resolve(findings([])));
      expect([counts(), h.open, h.most], "one tickets call, not one per resume").toEqual([[1, 1, 1, 1], 3, 3]);
      h.answers[ROADMAP] = roadmap([]);
      h.answers[HEALTH] = health("healthy");
      await act(async () => { first[1]!.resolve(roadmap([])); first[2]!.resolve(health("healthy")); first[3]!.resolve(results([])); });
      expect([counts(), h.most], "the others are asked once more for the resume").toEqual([[2, 2, 2, 1], 3]);
      await act(async () => second.resolve(findings([])));
      expect([counts(), h.open, h.most]).toEqual([[2, 2, 2, 1], 0, 3]);
      expect(texts()).toContain(NOTHING);
    });

    it("never has more than 3 calls in flight when the section is left and opened again while calls are still open", async () => {
      const names = [FINDINGS, ROADMAP, HEALTH, RESULTS];
      const first = [held(), held(), held(), held()];
      names.forEach((name, i) => { h.answers[name] = first[i]!.promise; });
      const counts = () => names.map(calls);
      await mount();
      for (let i = 0; i < 2; i += 1) {
        await press("Finding"); // no finding is chosen, so it asks for nothing
        expect(texts()).not.toContain("Tickets");
        await press("Needs you");
      }
      expect([counts(), h.open, h.most]).toEqual([[1, 1, 1, 0], 3, 3]);
      const second = held();
      h.answers[FINDINGS] = second.promise;
      await act(async () => first[0]!.resolve(findings([])));
      expect([counts(), h.open, h.most], "one tickets call, not one per visit").toEqual([[1, 1, 1, 1], 3, 3]);
      h.answers[ROADMAP] = roadmap([]);
      h.answers[HEALTH] = health("healthy");
      await act(async () => { first[1]!.resolve(roadmap([])); first[2]!.resolve(health("healthy")); first[3]!.resolve(results([])); });
      expect([counts(), h.most], "the others are asked once more for the new visit").toEqual([[2, 2, 2, 1], 3]);
      await act(async () => second.resolve(findings([])));
      expect([counts(), h.open, h.most]).toEqual([[2, 2, 2, 1], 0, 3]);
      expect(texts()).toContain(NOTHING);
    });
  });

  it("Open Inbox leaves the inbox filters as they were", async () => {
    await mount();
    await press("Inbox");
    await press("Dismissed");
    await press("Needs you");
    await press("Open Inbox");
    expect([selected("Dismissed"), selected("All")]).toEqual([true, false]);
  });

  describe("Show the new findings", () => {
    const SHOW = "Show the new findings";
    const ids = () => texts().filter((text) => /^repo\d\/r#1$/.test(text));
    const hidden = () => texts().filter((text) => text.endsWith("in repos that are not picked"));
    const search = () => nodes("TextInput")[0]!;
    const type = (value: string) => act(async () => (search().props["onChangeText"] as (next: string) => void)(value));
    // Dated so that oldest first differs from most severe first. The settled one is not counted as new.
    const rows: Array<[string, string, object?]> = [
      ["new", "LOW", { report: "repo0/r-2026-11-01.md" }], ["new", "CRITICAL", { report: "repo1/r-2026-12-20.md" }],
      ["dismissed", "LOW"], ["seen", "HIGH"], ["new", "HIGH", { inherited: "dismissed" }],
    ];

    it("lists exactly what Needs you counted, whatever filters were left on, and keeps the order", async () => {
      h.answers[FINDINGS] = findings(rows);
      await mount();
      await press("Inbox");
      await press("Dismissed");
      await press("LOW");
      await press("Oldest first");
      await type("T2");
      expect(ids()).toEqual(["repo2/r#1"]);
      await press("Needs you");
      expect(texts()).toContain("2 new findings, 1 of them CRITICAL or HIGH");
      await press(SHOW);
      expect([selected("Inbox"), selected("New"), selected("Any severity"), selected("Oldest first")]).toEqual([true, true, true, true]);
      expect(search().props["value"]).toBe("");
      expect(ids()).toEqual(["repo0/r#1", "repo1/r#1"]);
      expect(texts()).toContain("2 of 5 findings");
      expect(hidden()).toEqual([]);
    });

    it("says how many match in repos not picked, until All repos shows them", async () => {
      h.answers[FINDINGS] = findings([["new", "LOW"], ["new", "HIGH"], ["new", "LOW", { repo: "repo1" }], ["dismissed", "HIGH", { repo: "repo1" }]]);
      repoSelection.set(["repo0"]);
      await mount();
      await press(SHOW);
      expect(ids()).toEqual(["repo0/r#1"]);
      expect(repoSelection.get()).toEqual(["repo0"]);
      expect(hidden()).toEqual(["2 more match in repos that are not picked"]);
      await press("All repos");
      expect(ids().sort()).toEqual(["repo0/r#1", "repo1/r#1", "repo2/r#1"]);
      expect(texts()).toContain("3 of 4 findings");
      expect(hidden()).toEqual([]);
    });

    it("says it however the inbox was opened, by the other filters, and not when nothing else matches", async () => {
      h.answers[FINDINGS] = findings([["new", "LOW"], ["dismissed", "HIGH"]]);
      repoSelection.set(["repo0"]);
      await mount();
      await press("Inbox");
      expect(hidden()).toEqual(["1 more matches in repos that are not picked"]);
      await press("New");
      expect(hidden()).toEqual([]);
    });

    it("is not offered when no finding is new", async () => {
      h.answers[FINDINGS] = findings([["dismissed", "HIGH"], ["new", "LOW", { verdict: "gone" }]]);
      await mount();
      expect(button("Open Inbox")).toBeDefined();
      expect(button(SHOW)).toBeUndefined();
    });
  });
});
