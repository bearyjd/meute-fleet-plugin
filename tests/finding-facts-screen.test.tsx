// The facts on the finding screen: state, location, report age, verdict and pull request, whatever the action
// settings say, read again after an action, and never guessed when the list could not be read.
import { createElement, type ReactNode } from "react";
import TestRenderer, { act, type Renderer, type TestInstance } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  findings: [] as object[],
  actions: false,
  list: "ok" as "ok" | "fail" | "wait",
  listeners: new Set<(next: string) => void>(),
  sent: [] as Array<(v: unknown) => void>,
}));
vi.mock("react-native", () => {
  const element = (name: string) => (props: { children?: ReactNode }) => createElement(name, props, props.children);
  return {
    Platform: { OS: "web" },
    AppState: {
      currentState: "active",
      addEventListener: (_event: string, listener: (next: string) => void) => {
        h.listeners.add(listener);
        return { remove: () => h.listeners.delete(listener) };
      },
    },
    Text: element("Text"), View: element("View"), Pressable: element("Pressable"),
  };
});
vi.mock("@getpaseo/plugin/client/ui", () => ({
  TextInput: (p: object) => createElement("TextInput", p),
  ScrollView: (p: { children?: ReactNode }) => createElement("ScrollView", null, p.children),
}));
vi.mock("@getpaseo/plugin/client", () => ({
  useRpc: (contract: { name: string }) => () => {
    const ok = (data: unknown) => Promise.resolve({ ok: true, observedAt: new Date().toISOString(), data });
    if (contract.name === "fleet.finding.get") return ok({ ...finding, excerpt: "report body", truncated: false });
    if (contract.name !== "fleet.findings.list") return new Promise((resolve) => h.sent.push(resolve));
    if (h.list === "wait") return new Promise(() => undefined);
    if (h.list === "fail") return Promise.resolve({ ok: false, observedAt: "", error: { code: "timeout", message: "x" } });
    return ok({ findings: h.findings, skipped: 0, decisions: h.actions, promote: h.actions });
  },
}));

import { FindingDetail } from "../client/finding-detail";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const theme = { colors: {} } as never;
const MINUTE = 60_000;
const ID = "a/review-2026-12-08#1";
const PULL = "https://github.com/o/r/pull/7";
const FAILED = "The finding's state and location could not be read.";
const MISSING = "This finding is no longer in the inbox list.";
const finding = {
  id: ID, report: "a/review-2026-12-08", n: 1, repo: "a", severity: "LOW", title: "t", location: "", state: "new",
  inherited: "", verdict: "", pr: "", revision: "r1:absent",
};

let root: Renderer | undefined;
const nodes = (type: string) => root!.root.findAll((n: TestInstance) => n.type === type);
const textOf = (n: TestInstance) => [n.props["children"]].flat().join("");
const texts = () => nodes("Text").map(textOf);
const states = () => texts().filter((text) => text.includes("State:"));
const facts = () => texts().filter((text) => /^(State|Location|Verdict|Pull request):|^reported /.test(text));
const press = async (label: string) => {
  const node = nodes("Pressable").find((n) => n.props["accessibilityLabel"] === label);
  expect(node, label).toBeDefined();
  await act(async () => (node!.props["onPress"] as () => void)());
};
const mount = async (over: object = {}) => {
  h.findings = [{ ...finding, ...over }];
  await act(async () => { root = TestRenderer.create(<FindingDetail theme={theme} compact id={ID} onBack={() => undefined} />); });
};
/** Whether the line is inside something drawn at less than full strength. */
const dimmed = (line: string) => {
  expect(texts()).toContain(line);
  return nodes("View").some((view) => ((view.props["style"] as { opacity?: number } | undefined)?.opacity ?? 1) < 1
    && view.findAll((n: TestInstance) => n.type === "Text" && textOf(n) === line).length > 0);
};
const appState = async (next: string) => act(async () => { for (const listener of [...h.listeners]) listener(next); });
const advance = async (ms: number) => act(async () => { vi.advanceTimersByTime(ms); });
const recorded = async () => act(async () =>
  h.sent.at(-1)!({ ok: true, observedAt: "", data: { outcome: "recorded", replayed: false, unpicked: false, message: "Recorded." } }));

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 13, 9, 0));
  h.actions = false;
  h.list = "ok";
  h.sent = [];
  h.listeners.clear();
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  vi.useRealTimers();
});

describe("facts on the finding screen", () => {
  it("with all actions off, a dismissed finding shows its state, location, age, verdict and pull request", async () => {
    await mount({ state: "dismissed", location: "src/a.ts:12", verdict: "changed", pr: PULL });
    expect(facts()).toEqual([
      "State: dismissed", "Location: src/a.ts:12", "reported 5 days ago", "Verdict: changed", `Pull request: ${PULL}`,
    ]);
    const selectable = nodes("Text").filter((n) => n.props["selectable"] === true).map(textOf);
    expect(selectable).toEqual(expect.arrayContaining(["Location: src/a.ts:12", `Pull request: ${PULL}`]));
  });

  it("gives no line for an empty field, nor for a verdict the state already says", async () => {
    await mount({ report: "a/undated" });
    expect(facts()).toEqual(["State: new"]);
    h.findings = [{ ...finding, report: "a/undated", verdict: "gone" }];
    await press("Reload");
    expect(facts()).toEqual(["State: gone"]);
  });

  it.each([
    "http://github.com/o/r/pull/7", "https://github.com.evil.example/o/r/pull/7", `${PULL}?x=1`, `${PULL}/files`, "https://github.com/o/r/issues/7",
  ])("does not show %s as a pull request", async (pr) => {
    await mount({ pr });
    expect(states()).toEqual(["State: new"]);
    expect(texts().join("\n")).not.toContain(pr);
  });

  it.each([true, false])("says the state exactly once, with actions on: %s", async (actions) => {
    h.actions = actions;
    await mount();
    for (const [over, line] of [
      [{}, "State: new"], [{ state: "dismissed" }, "State: dismissed"], [{ state: "actioned" }, "State: actioned"],
      [{ inherited: "dismissed" }, "State: dismissed (seen before)"], [{ verdict: "gone", revision: "" }, "State: gone"],
    ] as const) {
      h.findings = [{ ...finding, ...over }];
      await press("Reload");
      expect(states()).toEqual([line]);
    }
  });

  it.each([
    ["dismissal", ["Dismiss…", "other", "Review", "Confirm dismiss"], "dismissed"],
    ["promotion", ["Promote to ticket…", "Confirm promote"], "actioned"],
  ])("a recorded %s changes the state without Reload", async (_name, steps, state) => {
    h.actions = true;
    await mount();
    for (const label of steps) await press(label);
    h.findings = [{ ...finding, state }];
    expect(states()).toEqual(["State: new"]);
    await recorded();
    expect(texts()).toContain("Recorded.");
    expect(states()).toEqual([`State: ${state}`]);
  });

  it("says that the list could not be read, guesses nothing, and still shows the excerpt", async () => {
    h.list = "fail";
    await mount({ state: "dismissed" });
    expect(texts()).toEqual(expect.arrayContaining([FAILED, "report body"]));
    expect([facts(), texts().includes(MISSING)]).toEqual([[], false]);
    h.list = "ok";
    await press("Reload");
    expect([facts()[0], texts().includes(FAILED)]).toEqual(["State: dismissed", false]);
  });

  it("says that the finding is no longer in the list, but not before there is an answer", async () => {
    h.list = "wait";
    await mount();
    expect([facts(), texts().includes(MISSING), texts().includes(FAILED)]).toEqual([[], false, false]);
    await act(async () => root!.unmount());
    h.list = "ok";
    await mount({ id: "a/other#1" });
    expect(texts()).toContain(MISSING);
    expect(facts()).toEqual([]);
  });

  it("dims what it holds after a failure, until a new answer arrives", async () => {
    await mount();
    expect(dimmed("State: new")).toBe(false);
    h.list = "fail";
    await press("Reload");
    expect([texts().includes(FAILED), dimmed("State: new")]).toEqual([true, true]);
    h.list = "wait";
    await press("Reload");
    expect(dimmed("State: new")).toBe(true);
  });

  it("dims what it holds after a resume, until a new answer arrives", async () => {
    await mount();
    h.list = "wait";
    await appState("background");
    await appState("active");
    expect(dimmed("State: new")).toBe(true);
    h.list = "ok";
    await appState("background");
    await appState("active");
    expect(dimmed("State: new")).toBe(false);
  });

  it("dims what is older than five minutes, until Reload", async () => {
    await mount();
    await advance(5 * MINUTE);
    expect(dimmed("State: new")).toBe(false);
    await advance(1);
    expect(dimmed("State: new")).toBe(true);
    await press("Reload");
    expect(dimmed("State: new")).toBe(false);
  });
});
