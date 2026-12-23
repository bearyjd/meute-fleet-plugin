// The Repos screen with react-test-renderer: component logic, not native rendering.
import { createElement, type ReactNode } from "react";
import TestRenderer, { act, type Renderer, type TestInstance } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Envelope } from "../shared/contracts";

const host = vi.hoisted(() => ({ pending: [] as Array<{ name: string; input: unknown; resolve(answer: unknown): void }> }));
vi.mock("react-native", () => {
  const element = (name: string) => (props: { children?: ReactNode }) => createElement(name, props, props.children);
  return {
    AppState: { currentState: "active", addEventListener: () => ({ remove: () => undefined }) },
    Text: element("Text"), View: element("View"), Pressable: element("Pressable"), TextInput: element("TextInput"),
  };
});
vi.mock("@getpaseo/plugin/client/ui", () => ({
  ScrollView: (props: { children?: ReactNode }) => createElement("ScrollView", null, props.children),
  FlatList: (props: { data: unknown[]; renderItem(info: { item: unknown }): ReactNode; ListHeaderComponent?: ReactNode; ListFooterComponent?: ReactNode }) =>
    createElement("FlatList", null, props.ListHeaderComponent, ...props.data.map((item) => props.renderItem({ item })), props.ListFooterComponent),
}));
vi.mock("@getpaseo/plugin/client", () => ({
  useRpc: (contract: { name: string }) => (input: unknown) =>
    new Promise((resolve) => host.pending.push({ name: contract.name, input, resolve })),
}));

import { Repos } from "../client/repos";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const theme = { colors: new Proxy({}, { get: (_t, name) => String(name) }) } as never;
const ok = <D,>(data: D): Envelope<D> => ({ ok: true, observedAt: new Date().toISOString(), data });
const row = (name: string, state: string, over: object = {}) => ({
  id: `repo:${name}`, name, state, source: "local", github: `octo/${name}`, private: null, description: "", ready: true,
  reviews: ["audit-security", "suggest-features"], avgCost: 1, lastRun: "", activity: "", rank: 1, ...over,
});
const view = (over: object = {}) => ({
  revision: "0123456789abcdef", writable: true, running: null, unreadable: 0, canSet: true, canReview: true,
  repos: [row("one", "on"), row("two", "off", { rank: 2 }), row("far", "new", { id: "gh:octo/far", source: "github" })],
  github: { account: "octo", loading: false, failed: false, partial: false },
  capacity: { runsPerWeek: 1, limitedBy: "timers", affordablePerWeek: 5, avgCost: 1, spent: "0", hostOk: true, heldUntil: null,
    ceiling: { kind: "cost", value: "5.00" } }, ...over,
});

let root: Renderer | undefined;
const labelled = (label: string) => root!.root.findAll((n: TestInstance) => typeof n.type === "string" && n.props["accessibilityLabel"] === label);
const text = () => root!.root.findAll((n: TestInstance) => n.type === "Text").map((n) => [n.props["children"]].flat(3).join("")).join("\n");
const press = async (label: string) => {
  expect(labelled(label), label).not.toHaveLength(0);
  await act(async () => (labelled(label)[0]!.props["onPress"] as () => void)());
};
const type = async (label: string, value: string) =>
  act(async () => (labelled(label)[0]!.props["onChangeText"] as (value: string) => void)(value));
const answer = async (name: string, value: unknown) => {
  const index = host.pending.findIndex((entry) => entry.name === name);
  expect(index, name).toBeGreaterThanOrEqual(0);
  const [entry] = host.pending.splice(index, 1);
  await act(async () => entry!.resolve(value));
  return entry!.input;
};
const mount = async (over: object = {}) => {
  await act(async () => { root = TestRenderer.create(<Repos theme={theme} compact />); });
  await answer("fleet.managed.repos", ok(view(over)));
};

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(2026, 11, 22, 9, 0)); host.pending = []; });
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  vi.useRealTimers();
});

describe("Repos screen", () => {
  it("collects switches and sends them once, on Apply", async () => {
    await mount();
    await press("one in scope");
    await press("two in scope");
    expect(host.pending).toHaveLength(0);
    await press("Apply changes");
    expect(await answer("fleet.managed.repos.set", ok({ changed: true, enabled: ["two"], disabled: ["one"], added: [] })))
      .toEqual({ expect: "0123456789abcdef", enable: ["two"], disable: ["one"], add: [] });
    expect(text()).toContain("Saved: 1 switched on, 1 switched off");
    expect(labelled("Discard changes")).toHaveLength(0);
  });

  it("tells a browser which switches are on, and which chips are chosen", async () => {
    await mount();
    const aria = (label: string, name: string) => labelled(label)[0]!.props[name] as unknown;
    expect([aria("one in scope", "aria-checked"), aria("two in scope", "aria-checked")]).toEqual([true, false]);
    await press("two in scope");
    expect(aria("two in scope", "aria-checked")).toBe(true);
    expect(aria("two in scope", "accessibilityState")).toEqual({ checked: true, disabled: false });
    expect([aria("All 3", "aria-pressed"), aria("Off 1", "aria-pressed")]).toEqual([true, false]);
    await press("Off 1");
    expect([aria("All 3", "aria-pressed"), aria("Off 1", "aria-pressed")]).toEqual([false, true]);
    // These only do something, so they have no state.
    expect([aria("2 weeks", "aria-pressed"), aria("audit-security", "aria-pressed")]).toEqual([undefined, undefined]);
  });

  it("finds a listed repo by its pasted URL, and offers to add only one that is not listed", async () => {
    await mount();
    await type("Find a repo", "https://github.com/Octo/One");
    expect(labelled("one in scope")).toHaveLength(1);
    expect(labelled("two in scope")).toHaveLength(0);
    expect(text()).not.toContain("On GitHub, not in your list");
    await type("Find a repo", "https://github.com/octo/other");
    expect(labelled("one in scope")).toHaveLength(0);
    expect(labelled("What octo/other is")).toHaveLength(1);
  });

  it("asks what a new repo is before it can be added", async () => {
    await mount();
    await press("far in scope");
    expect(labelled("Apply changes")).toHaveLength(0);
    await type("What far is", "A far repo");
    await press("Apply changes");
    expect(host.pending[0]!.input).toMatchObject({ add: [{ id: "gh:octo/far", spec: "A far repo", enabled: true }] });
  });

  it("keeps the picks when Meute refuses", async () => {
    await mount();
    await press("one in scope");
    await press("Apply changes");
    await answer("fleet.managed.repos.set", { ok: false, observedAt: new Date().toISOString(), error: { code: "scope_changed", message: "The repo list changed" } });
    expect(text()).toContain("The repo list changed");
    expect(labelled("Discard changes")).not.toHaveLength(0);
  });

  it("starts a review only after a confirmation that says where the code goes", async () => {
    await mount();
    await press("Review two");
    expect(host.pending).toHaveLength(0);
    expect(text()).toContain("sent to the model provider");
    await press("Confirm review");
    expect(host.pending[0]).toMatchObject({ name: "fleet.managed.review", input: { name: "two", task: "audit-security" } });
  });

  it("adds a pasted GitHub repo switched off to review it once", async () => {
    await mount();
    await type("Find a repo", "https://github.com/acme/widget");
    await type("What acme/widget is", "Widgets");
    await press("Review once");
    await press("Confirm review");
    expect(await answer("fleet.managed.repos.set", ok({ changed: true, enabled: [], disabled: [], added: ["widget"] })))
      .toMatchObject({ add: [{ github: "acme/widget", spec: "Widgets", enabled: false }] });
    expect(host.pending[0]).toMatchObject({ name: "fleet.managed.review", input: { name: "widget" } });
  });

  it("says a repo was added when its review is then refused, or gets no reply", async () => {
    const refused = { ok: false, observedAt: new Date().toISOString(), error: { code: "run_active", message: "Another run is active" } };
    for (const [reply, said] of [[() => refused, "Another run is active"], [() => Promise.reject(new Error("gone")), "may have started"]] as const) {
      host.pending = [];
      await mount();
      await type("Find a repo", "acme/widget");
      await type("What acme/widget is", "Widgets");
      await press("Review once");
      await press("Confirm review");
      await answer("fleet.managed.repos.set", ok({ changed: true, enabled: [], disabled: [], added: ["widget"] }));
      await answer("fleet.managed.review", reply());
      expect(text()).toContain("Added widget to the list, switched off.");
      expect(text()).toContain(said);
      await act(async () => root!.unmount());
    }
    root = undefined;
  });

  const run = (over: object) => ok({ id: "1".repeat(32), origin: "manual", slot: "daily", phase: "launching", can_stop: true, exit_code: null,
    reason: null, scratch_cleanup_pending: false, fleet_hold: false, retire_pending: false, proof: null, reconciliation: null, ...over });
  it.each([
    [{}, "Started audit-security on two"], [{ phase: "running" }, "Started audit-security on two"],
    [{ phase: "finished", can_stop: false, exit_code: 0 }, "Started audit-security on two"],
    [{ phase: "finished", can_stop: false, exit_code: 75 }, "ended at once without success"],
    [{ phase: "stopped", can_stop: false, proof: { result: "done", cgroup_empty: true } }, "ended at once without success"],
    [{ phase: "launching", reason: "launch response unavailable" }, "may have started"],
    [{ phase: "running", exit_code: 75 }, "may have started"],
    [{ phase: "stopping", can_stop: false }, "may have started"],
    [{ phase: "unconfirmed", can_stop: false, fleet_hold: true }, "may have started"],
  ])("says started only for a review that did: %j", async (over, said) => {
    await mount();
    await press("Review two");
    await press("Confirm review");
    await answer("fleet.managed.review", run(over));
    expect(text()).toContain(said);
    expect(text().includes("Started audit-security")).toBe(said.startsWith("Started"));
  });

  it("stays shut on a list that was asked for before the write ended", async () => {
    await mount();
    await act(async () => { await vi.advanceTimersByTimeAsync(31_000); }); // a poll is now in flight
    await press("Review two");
    await press("Confirm review");
    await answer("fleet.managed.repos", ok(view()));
    await answer("fleet.managed.review", run({}));
    expect(labelled("Review two")).toHaveLength(0);
    expect(labelled("one in scope")[0]!.props["disabled"]).toBe(true);
    await answer("fleet.managed.repos", ok(view()));
    expect(labelled("Review two")).not.toHaveLength(0);
    expect(labelled("one in scope")[0]!.props["disabled"]).toBe(false);
  });

  it("stays shut on a list that was asked for while the write was running", async () => {
    await mount();
    await press("Review two");
    await press("Confirm review");
    await act(async () => { await vi.advanceTimersByTimeAsync(31_000); }); // a poll starts before Meute has answered
    await answer("fleet.managed.review", run({}));
    await answer("fleet.managed.repos", ok(view()));
    expect(labelled("Review two")).toHaveLength(0);
    await answer("fleet.managed.repos", ok(view()));
    expect(labelled("Review two")).not.toHaveLength(0);
  });

  it("explains a confirmation that has to wait for a fresh list", async () => {
    await mount();
    await press("Review two");
    await act(async () => { await vi.advanceTimersByTimeAsync(61_000); }); // the next read hangs
    expect(labelled("Confirm review")).toHaveLength(0);
    expect(text()).toContain("You can confirm once it has been read again");
    await answer("fleet.managed.repos", ok(view()));
    await press("Confirm review");
    expect(host.pending.at(-1)).toMatchObject({ name: "fleet.managed.review" });
  });

  it("keeps a typed repo's confirmation while the list is not current", async () => {
    await mount();
    await type("Find a repo", "acme/widget");
    await type("What acme/widget is", "Widgets");
    await press("Review once");
    await act(async () => { await vi.advanceTimersByTimeAsync(61_000); });
    expect(labelled("Confirm review")).toHaveLength(0);
    expect(labelled("Cancel review")).not.toHaveLength(0);
    expect(text()).toContain("You can confirm once it has been read again");
    await press("Cancel review");
    expect(labelled("Add to scope")).toHaveLength(0);
    await answer("fleet.managed.repos", ok(view()));
    expect(labelled("Add to scope")).not.toHaveLength(0);
  });

  it("reads faster while GitHub loads, not for the length of a run", async () => {
    const reads = () => host.pending.filter((entry) => entry.name === "fleet.managed.repos").length;
    await mount({ running: "" });
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(reads()).toBe(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(11_000); });
    const loading = ok(view({ github: { account: "octo", loading: true, failed: false, partial: false } }));
    await answer("fleet.managed.repos", loading);
    await answer("fleet.managed.repos", loading); // the new period reads once at its start
    expect(reads()).toBe(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(11_000); });
    expect(reads()).toBe(1);
  });

  it("is read-only without the scopes", async () => {
    await mount({ canSet: false, canReview: false });
    expect(labelled("one in scope")[0]!.props["disabled"]).toBe(true);
    expect(labelled("Review one")).toHaveLength(0);
    expect(text()).toContain("no repos permission");
  });
});
