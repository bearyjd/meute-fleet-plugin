// The Roadmap screen: what it shows, that controls appear only when allowed and current, that an approval
// sends the revision on screen, and that Start asks first. react-native is replaced by plain host elements.
import { createElement, type ReactNode } from "react";
import TestRenderer, { act, type Renderer, type TestInstance } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({ doc: {} as unknown, answer: {} as unknown, sent: [] as unknown[] }));
vi.mock("react-native", () => {
  const element = (name: string) => (props: { children?: ReactNode }) => createElement(name, props, props.children);
  return {
    AppState: { currentState: "active", addEventListener: () => ({ remove: () => undefined }) },
    Text: element("Text"), View: element("View"), Pressable: element("Pressable"), TextInput: element("TextInput"),
  };
});
vi.mock("@getpaseo/plugin/client/ui", () => ({ ScrollView: (props: { children?: ReactNode }) => createElement("ScrollView", null, props.children) }));
vi.mock("@getpaseo/plugin/client", () => ({
  useRpc: (contract: { name: string }) => async (input: unknown) => {
    if (contract.name === "fleet.roadmap.get") return host.doc;
    host.sent.push(input);
    return host.answer;
  },
}));

import { Roadmap } from "../client/roadmap";
import type { RoadmapData, RoadmapItem } from "../shared/roadmap";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const theme = { colors: new Proxy({}, { get: (_t, name) => String(name) }) } as never;
const item = (id: string, state: RoadmapItem["state"], over: Partial<RoadmapItem> = {}): RoadmapItem => ({
  id, repo: "app", title: `Title ${id}`, spec: `Spec ${id}`, after: [], waits_for: [], state, reason: null, branch: null, pr_url: null,
  checks: null, needs_pull: false, delivery: null, rev: id.slice(2).padStart(16, "0"), updated: "",
  actions: { proposed: ["approve", "skip"], ready: ["skip"], blocked: ["retry", "skip"], merge: ["skip"], skipped: ["restore"] }[state as string] ?? [], ...over,
});
const ok = (data: unknown) => ({ ok: true, observedAt: new Date().toISOString(), data });
const doc = (over: Partial<RoadmapData> = {}) => ok({
  desired: "stopped", installed: true, driver_running: false, finished: false, working_on: null, sync: false, wait: null, plan: null, allowed: true,
  proposed_rev: "f".repeat(16), items: [], setup: [], repos: ["app"], ...over,
} satisfies RoadmapData);

let root: Renderer | undefined;
const all = (type: string) => root!.root.findAll((n: TestInstance) => n.type === type);
const text = () => all("Text").map((n) => [n.props["children"]].flat().join("")).join(" | ");
const buttons = () => all("Pressable").map((n) => n.props["accessibilityLabel"] as string);
const press = async (label: string) => {
  const target = all("Pressable").find((n) => n.props["accessibilityLabel"] === label);
  if (!target) throw new Error(`no button ${label}: ${buttons().join(", ")}`);
  await act(async () => { (target.props["onPress"] as () => void)(); });
};
const mount = async (value: unknown) => {
  host.doc = value;
  await act(async () => { root = TestRenderer.create(createElement(Roadmap, { theme, compact: true })); });
};
beforeEach(() => { host.sent = []; host.answer = ok({ outcome: "done", message: "Meute did it" }); });
afterEach(async () => { await act(async () => root?.unmount()); root = undefined; });

describe("what it shows", () => {
  it("sorts items under what they need, with progress", async () => {
    await mount(doc({
      desired: "running", working_on: { item: "R-3", state: "review", since: "" },
      items: [item("R-1", "delivered"), item("R-2", "merge", { pr_url: "https://github.com/o/n/pull/7", checks: "pass" }), item("R-3", "review"),
        item("R-4", "blocked", { reason: "the review said no" }), item("R-5", "ready", { waits_for: ["R-2"] }), item("R-6", "skipped")],
    }));
    const shown = text();
    for (const part of ["Working", "1 of 5 delivered", "In review: Title R-3", "Ready for you to merge (1)", "https://github.com/o/n/pull/7",
      "Blocked (1)", "the review said no", "Up next (1)", "Waits for R-2", "Skipped (1)"]) expect(shown).toContain(part);
  });
  it("says why nothing happens: setup, no driver, a wait", async () => {
    await mount(doc({ desired: "running", installed: false, wait: "no engine quota", setup: [{ repo: "app", problems: ["set review: true on app"] }], items: [item("R-1", "ready")] }));
    for (const part of ["Waiting: no engine quota", "set review: true on app", "meute roadmap install"]) expect(text()).toContain(part);
  });
});

describe("controls", () => {
  it("are absent while the setting is off", async () => {
    await mount(doc({ allowed: false, items: [item("R-1", "proposed"), item("R-2", "blocked")] }));
    expect(buttons()).toEqual(["Hide details", "Details of R-2"]);
    expect(text()).toContain("Allow roadmap controls");
  });
  it("approve the revision on screen", async () => {
    await mount(doc({ items: [item("R-1", "proposed"), item("R-2", "proposed")] }));
    await press("Approve R-2");
    await press("Approve all 2");
    expect(host.sent).toEqual([{ action: "approve", id: "R-2", rev: "2".padStart(16, "0") }, { action: "approve_all", rev: "f".repeat(16) }]);
    expect(text()).toContain("Meute did it");
  });
  it("start only after a confirmation that says what follows", async () => {
    await mount(doc({ items: [item("R-1", "ready")] }));
    await press("Start…");
    expect(host.sent).toEqual([]);
    expect(text()).toContain("Merging stays with you");
    await press("Start building");
    expect(host.sent).toEqual([{ action: "start" }]);
  });
  it("offer pause and stop while running", async () => {
    await mount(doc({ desired: "running", working_on: { item: "R-1", state: "building", since: "" }, items: [item("R-1", "building")] }));
    expect(buttons()).not.toContain("Start…");
    await press("Pause after this step");
    await press("Stop now");
    expect(host.sent).toEqual([{ action: "pause" }, { action: "stop" }]);
  });
  it("take back a requested plan while the roadmap is not running", async () => {
    const plan = { kind: "discover", repo: "app", state: "requested", message: null, at: null } as const;
    await mount(doc({ installed: false, plan }));
    expect(buttons()).not.toContain("Stop now");
    await press("Cancel the request");
    expect(host.sent).toEqual([{ action: "stop" }]);
    await act(async () => root!.unmount());
    await mount(doc({ plan: { ...plan, state: "done" } }));
    expect(buttons()).not.toContain("Cancel the request");
    await act(async () => root!.unmount());
    // Finished but still switched on: Meute's stop also switches it off, so the button says so.
    await mount(doc({ desired: "running", finished: true, items: [item("R-1", "delivered")], plan }));
    expect(buttons()).toContain("Cancel the request and stop the roadmap");
  });
  it("say that a request was cancelled only when Meute confirms it and stopped no step", async () => {
    const plan = { kind: "plan", repo: "app", state: "requested", message: null, at: null } as const;
    const idle = doc({ plan });
    const finished = doc({ desired: "running", finished: true, items: [item("R-1", "delivered")], plan });
    const both = "Cancel the request and stop the roadmap";
    const none = "No step is running.";
    const working = "Stopping the step that is running. It is run again after the next start.";
    for (const [value, label, outcome, message, said] of [
      [idle, "Cancel the request", "done", none, "The request was cancelled."],
      [finished, both, "done", none, "The request was cancelled and the roadmap is stopped."],
      [idle, "Cancel the request", "done", working, working], [finished, both, "done", working, working],
      ...(["refused", "stale", "unknown"] as const).map((bad) => [idle, "Cancel the request", bad, none, none] as const),
      [doc({ desired: "running", items: [item("R-1", "ready")], plan }), "Stop now", "done", none, none],
    ] as const) {
      host.answer = ok({ outcome, message });
      await mount(value);
      await press(label);
      expect(all("Text").find((n) => n.props["accessibilityRole"] === "alert")!.props["children"], `${label}: ${outcome}`).toBe(said);
      await act(async () => root!.unmount());
    }
    root = undefined;
  });
  it("say why typed text cannot be added", async () => {
    await mount(doc());
    await press("app");
    const type = async (label: string, value: string) => act(async () => {
      (all("TextInput").find((n) => n.props["accessibilityLabel"] === label)!.props["onChangeText"] as (v: string) => void)(value);
    });
    await type("Item title", "New");
    await type("Item details", "- one\n- two");
    expect(buttons()).not.toContain("Add item");
    expect(text()).toContain('The details cannot start with "-"');
    await type("Item details", "Do:\n- one");
    expect(text()).not.toContain("cannot");
    await type("Item title", "A\u200dB");
    expect(text()).toContain("The title cannot be sent");
    await type("Item title", "New");
    expect(buttons()).toContain("Add item");
  });
  it("show a refusal, and keep a typed item that was not added", async () => {
    host.answer = ok({ outcome: "refused", message: "the roadmap is full" });
    await mount(doc({ items: [] }));
    expect(buttons()).not.toContain("Add item");
    await press("app");
    await press("Research new features for app");
    expect(host.sent.splice(0)).toEqual([{ action: "discover", repo: "app" }]);
    const type = async (label: string, value: string) => act(async () => {
      (all("TextInput").find((n) => n.props["accessibilityLabel"] === label)!.props["onChangeText"] as (v: string) => void)(value);
    });
    await type("Item title", "New");
    await type("Item details", "Build\nDone when: x");
    await press("Add item");
    expect(host.sent).toEqual([{ action: "add", repo: "app", title: "New", spec: "Build\nDone when: x" }]);
    expect(text()).toContain("the roadmap is full");
    expect(all("TextInput")[0]!.props["value"]).toBe("New");
  });
});

describe("delivered by a pull request", () => {
  const stuck = item("R-4", "blocked", { actions: ["retry", "skip", "deliver"] });
  const OPEN = "R-4 was delivered by a PR…";
  const field = () => all("TextInput").find((n) => n.props["accessibilityLabel"] === "Pull request that delivered R-4");
  const type = async (value: string) => act(async () => { (field()!.props["onChangeText"] as (v: string) => void)(value); });

  it("is offered only when Meute lists it and controls are on", async () => {
    await mount(doc({ items: [item("R-1", "blocked")] }));
    expect(buttons()).not.toContain("R-1 was delivered by a PR…");
    await act(async () => root!.unmount());
    await mount(doc({ allowed: false, items: [stuck] }));
    expect(buttons()).not.toContain(OPEN);
  });
  it("says whether Meute still has to check a delivery, or why it refused", async () => {
    const pr = "https://github.com/o/n/pull/7";
    const asked = (state: "waiting" | "refused", message: string | null) => item("R-4", "blocked", { actions: ["deliver"], delivery: { pr, state, message } });
    await mount(doc({ items: [asked("waiting", null)] }));
    expect(text()).toContain(`Waiting for Meute to check ${pr}`);
    await act(async () => root!.unmount());
    await mount(doc({ items: [asked("refused", "o/n#7 is not merged")] }));
    expect(text()).toContain(`Not marked delivered by ${pr}: o/n#7 is not merged`);
  });
  it("sends only after a confirmation that says it cannot be undone", async () => {
    await mount(doc({ items: [stuck] }));
    await press(OPEN);
    expect(buttons()).not.toContain("Continue…");
    await type("7/files");
    expect(text()).toContain("Type a pull request number");
    expect(buttons()).not.toContain("Continue…");
    await type(" https://github.com/o/n/pull/7 ");
    await press("Continue…");
    expect(text()).toContain("This cannot be undone");
    expect(host.sent).toEqual([]);
    await press("Back");
    expect(field()!.props["value"]).toBe(" https://github.com/o/n/pull/7 ");
    await press("Continue…");
    await press("Mark R-4 delivered");
    expect(host.sent).toEqual([{ action: "deliver", id: "R-4", pr: "https://github.com/o/n/pull/7" }]);
    expect(text()).toContain("Meute did it");
    expect(field()).toBeUndefined();
    expect(buttons()).toContain(OPEN);
  });
  it("shows Meute's refusal and keeps the typed number", async () => {
    host.answer = ok({ outcome: "refused", message: "o/n#7 is not merged" });
    await mount(doc({ items: [stuck] }));
    await press(OPEN);
    await type("7");
    await press("Continue…");
    await press("Mark R-4 delivered");
    expect(text()).toContain("o/n#7 is not merged");
    expect(field()!.props["value"]).toBe("7");
  });
  it("forgets what was typed on Cancel", async () => {
    await mount(doc({ items: [stuck] }));
    await press(OPEN);
    await type("7");
    await press("Cancel");
    expect(field()).toBeUndefined();
    await press(OPEN);
    expect(field()!.props["value"]).toBe("");
    expect(host.sent).toEqual([]);
  });
});

describe("the items a new one waits for", () => {
  const chip = (id: string) => `${id} · Title ${id}`;
  const offered = () => buttons().filter((label) => / · /.test(label));
  const chosen = () => all("Pressable").filter((n) => / · /.test(n.props["accessibilityLabel"] as string)
    && (n.props["accessibilityState"] as { selected?: boolean }).selected).map((n) => n.props["accessibilityLabel"]);
  const typed = () => all("TextInput").map((n) => n.props["value"]);
  const fill = async () => {
    for (const [label, value] of [["Item title", "New"], ["Item details", "Build it"]] as const) await act(async () => {
      (all("TextInput").find((n) => n.props["accessibilityLabel"] === label)!.props["onChangeText"] as (v: string) => void)(value);
    });
  };
  const open = async (over: Partial<RoadmapData>) => { await mount(doc(over)); await press("app"); await fill(); };
  const three = [item("R-1", "ready"), item("R-2", "building"), item("R-3", "blocked")];
  const added = { action: "add", repo: "app", title: "New", spec: "Build it" };
  afterEach(() => { vi.useRealTimers(); });

  it("are sent in list order, whatever order they were pressed in, and cleared once added", async () => {
    await open({ items: three });
    expect(text()).toContain("Wait for (optional)");
    await press(chip("R-3"));
    expect(text()).toContain("Meute starts this item after R-3 is merged.");
    await press(chip("R-2"));
    await press(chip("R-1"));
    expect(text()).toContain("Meute starts this item after R-1, R-2 and R-3 are merged.");
    await press(chip("R-2"));
    expect(text()).toContain("Meute starts this item after R-1 and R-3 are merged.");
    expect(chosen()).toEqual([chip("R-1"), chip("R-3")]);
    await press("Add item");
    expect(host.sent).toEqual([{ ...added, after: "R-1,R-3" }]);
    expect(typed()).toEqual(["", ""]);
    expect(chosen()).toEqual([]);
    expect(text()).not.toContain("Meute starts this item");
  });
  it("are left out of the action when none is chosen, or the last one is switched off", async () => {
    await open({ items: three });
    await press("Add item");
    await fill();
    await press(chip("R-1"));
    await press(chip("R-1"));
    await press("Add item");
    expect(host.sent).toEqual([added, added]);
    for (const sent of host.sent) expect(Object.keys(sent as object)).not.toContain("after");
  });
  it("are offered from the same repo only, neither delivered nor skipped, with a long title cut", async () => {
    await mount(doc({ repos: ["app", "web", "none"], items: [item("R-1", "delivered"), item("R-2", "skipped"), item("R-3", "ready", { repo: "web" }),
      item("R-5", "proposed", { title: "x".repeat(41) }), item("R-4", "merge", { title: "y".repeat(40) })] }));
    expect(offered()).toEqual([]);
    await press("app");
    expect(offered()).toEqual([`R-5 · ${"x".repeat(40)}…`, `R-4 · ${"y".repeat(40)}`]);
    await press("none");
    expect(offered()).toEqual([]);
    expect(text()).not.toContain("Wait for (optional)");
  });
  it("include delivered items the Meute host has not pulled, which Meute still waits for", async () => {
    await mount(doc({ repos: ["app"], items: [item("R-1", "delivered", { needs_pull: true }), item("R-2", "delivered")] }));
    await press("app");
    expect(offered()).toEqual([chip("R-1")]);
  });
  it("are cleared by choosing another repo, not by pressing the same one", async () => {
    await open({ repos: ["app", "web"], items: [...three, item("R-4", "ready", { repo: "web" })] });
    await press(chip("R-1"));
    await press("app");
    expect(chosen()).toEqual([chip("R-1")]);
    await press("web");
    expect(offered()).toEqual([chip("R-4")]);
    await press("app");
    expect(chosen()).toEqual([]);
    await press("Add item");
    expect(host.sent).toEqual([added]);
  });
  it("are dropped when the next poll shows them delivered", async () => {
    vi.useFakeTimers();
    await open({ items: three });
    await press(chip("R-1"));
    await press(chip("R-3"));
    host.doc = doc({ items: [item("R-1", "delivered"), ...three.slice(1)] });
    await act(async () => { await vi.advanceTimersByTimeAsync(11_000); });
    expect(offered()).toEqual([chip("R-2"), chip("R-3")]);
    expect(text()).toContain("Meute starts this item after R-3 is merged.");
    await press("Add item");
    expect(host.sent).toEqual([{ ...added, after: "R-3" }]);
  });
  it("are kept with the title and details unless Meute added the item", async () => {
    await open({ items: three });
    await press(chip("R-1"));
    for (const outcome of ["refused", "stale", "unknown"] as const) {
      host.answer = ok({ outcome, message: `Meute said ${outcome}` });
      await press("Add item");
      expect(text()).toContain(`Meute said ${outcome}`);
      expect(typed()).toEqual(["New", "Build it"]);
      expect(chosen()).toEqual([chip("R-1")]);
    }
    expect(host.sent).toEqual(Array(3).fill({ ...added, after: "R-1" }));
  });
  it("cannot be more than the action can carry", async () => {
    // 57 ids of 6 characters and 56 commas are 398 characters; one more id is too many.
    const many = Array.from({ length: 58 }, (_, n) => item(`R-${1000 + n}`, "ready"));
    await open({ items: many });
    for (const one of many.slice(0, 57)) await press(chip(one.id));
    expect(buttons()).toContain("Add item");
    await press(chip("R-1057"));
    expect(text()).toContain("Too many items to wait for.");
    expect(buttons()).not.toContain("Add item");
    await press(chip("R-1000"));
    expect(text()).not.toContain("Too many items to wait for.");
    expect(buttons()).toContain("Add item");
  });
});
