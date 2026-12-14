// Screen-level checks with react-test-renderer. react-native and the Paseo UI kit are replaced by
// plain host elements, so this proves the component logic, not real native rendering.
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
  FlatList: (props: { data: unknown[]; renderItem(info: { item: unknown }): ReactNode; ListHeaderComponent?: ReactNode }) =>
    createElement("FlatList", null, props.ListHeaderComponent, ...props.data.map((item) => props.renderItem({ item }))),
}));
vi.mock("@getpaseo/plugin/client", () => ({
  useRpc: (contract: { name: string }) => (input: unknown) =>
    new Promise((resolve) => host.pending.push({ name: contract.name, input, resolve })),
}));

import { BudgetCard } from "../client/budget";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const theme = {
  colors: {
    statusSuccess: "SUCCESS", statusWarning: "WARNING", statusDanger: "DANGER", foreground: "FG", foregroundMuted: "MUTED",
    surface1: "S1", border: "B", accent: "A", accentForeground: "AF",
  },
} as never;
const ok = <D,>(data: D): Envelope<D> => ({ ok: true, observedAt: new Date().toISOString(), data });
const view = (value: string, canSet = true) => ({
  manifest: { kind: "cost", value }, effective: { kind: "cost", value }, override: [], week: "2026-50",
  spent: "1.25", remaining: "3.75", canSet,
});

let root: Renderer | undefined;
const texts = (r: Renderer) => r.root.findAll((node: TestInstance) => node.type === "Text")
  .map((node) => [node.props["children"]].flat().join(""));
const answer = async (name: string, value: unknown) => {
  const index = host.pending.findIndex((entry) => entry.name === name);
  const [entry] = host.pending.splice(index, 1);
  await act(async () => entry!.resolve(value));
};
const press = async (label: string) => {
  const node = root!.root.findAll((n: TestInstance) => n.type === "Pressable" && n.props["accessibilityLabel"] === label)[0];
  expect(node, label).toBeDefined();
  await act(async () => (node!.props["onPress"] as () => void)());
};
const type = async (text: string) => {
  const input = root!.root.findAll((n: TestInstance) => n.type === "TextInput")[0]!;
  await act(async () => (input.props["onChangeText"] as (value: string) => void)(text));
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 13, 9, 0));
  host.pending = [];
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  vi.useRealTimers();
});

describe("Weekly budget card", () => {
  it("is read-only without the budget scope", async () => {
    await act(async () => { root = TestRenderer.create(<BudgetCard theme={theme} />); });
    await answer("fleet.managed.budget", ok(view("5.00", false)));
    expect(texts(root!)).toContain("Cap: $5.00 a week");
    expect(texts(root!).some((t) => /no budget permission/.test(t))).toBe(true);
    expect(root!.root.findAll((n: TestInstance) => n.type === "TextInput")).toHaveLength(0);
  });

  it("shows a very large effective ceiling as written", async () => {
    await act(async () => { root = TestRenderer.create(<BudgetCard theme={theme} />); });
    await answer("fleet.managed.budget", ok({
      ...view("5.00"), effective: { kind: "cost", value: "250000.00" }, override: ["weekly_cost_usd"], remaining: "249998.75",
    }));
    expect(texts(root!)).toContain("Cap: $5.00 a week");
    expect(texts(root!).some((t) => t.includes("the effective cap is $250000.00 a week"))).toBe(true);
    expect(texts(root!)).toContain("Week 2026-50: $1.25 spent, $249998.75 left");
  });

  it("shows a seven-digit effective ceiling and a very wide one as written", async () => {
    await act(async () => { root = TestRenderer.create(<BudgetCard theme={theme} />); });
    const wide = "1".padEnd(17, "0") + ".00";
    await answer("fleet.managed.budget", ok({
      ...view("5.00"), effective: { kind: "cost", value: "3141592.00" }, override: ["weekly_cost_usd"], remaining: "3141590.75",
    }));
    expect(texts(root!).some((t) => t.includes("the effective cap is $3141592.00 a week"))).toBe(true);
    expect(texts(root!)).toContain("Week 2026-50: $1.25 spent, $3141590.75 left");
    vi.advanceTimersByTime(30_000);
    await answer("fleet.managed.budget", ok({
      ...view("5.00"), effective: { kind: "cost", value: wide }, override: ["weekly_cost_usd"], remaining: wide,
    }));
    expect(texts(root!).some((t) => t.includes(`the effective cap is $${wide} a week`))).toBe(true);
  });

  it("shortens a number too wide to read, and still sends the cap exactly as read", async () => {
    await act(async () => { root = TestRenderer.create(<BudgetCard theme={theme} />); });
    const runs = "7".repeat(4300);
    const cents = "123456" + "0".repeat(303) + ".00";
    const edge = "1".repeat(21) + ".00";
    await answer("fleet.managed.budget", ok({
      ...view("5.00"), manifest: { kind: "runs", value: runs }, effective: { kind: "cost", value: cents },
      override: ["weekly_cost_usd"], spent: edge, remaining: cents,
    }));
    expect(texts(root!)).toContain("Cap: 777777… (4300 digits) runs a week");
    expect(texts(root!).some((t) => t.includes("the effective cap is $123456… (309 digits) a week"))).toBe(true);
    // Twenty-one digits are still shown as written.
    expect(texts(root!)).toContain(`Week 2026-50: $${edge} spent, $123456… (309 digits) left`);
    for (const text of texts(root!)) expect(text.length, text).toBeLessThan(120);
    await type("20");
    await press("Change weekly cap");
    expect(texts(root!)).toContain("Change the permanent weekly cap from 777777… (4300 digits) runs a week to $20 a week?");
    await press("Confirm new cap");
    expect(host.pending.find((e) => e.name === "fleet.managed.budget.set")?.input)
      .toEqual({ kind: "cost", amount: "20", expect: `runs:${runs}` });
  });

  it("sends exactly what was confirmed, against the cap that was read", async () => {
    await act(async () => { root = TestRenderer.create(<BudgetCard theme={theme} />); });
    await answer("fleet.managed.budget", ok(view("5.00")));
    await type("20");
    await press("Change weekly cap");
    expect(host.pending.some((e) => e.name === "fleet.managed.budget.set")).toBe(false);
    expect(texts(root!).some((t) => t === "Change the permanent weekly cap from $5.00 a week to $20 a week?")).toBe(true);
    await press("Confirm new cap");
    expect(host.pending.find((e) => e.name === "fleet.managed.budget.set")?.input)
      .toEqual({ kind: "cost", amount: "20", expect: "cost:5.00" });
  });

  it("drops a confirmation whose cap changed underneath it", async () => {
    await act(async () => { root = TestRenderer.create(<BudgetCard theme={theme} />); });
    await answer("fleet.managed.budget", ok(view("5.00")));
    await type("20");
    await press("Change weekly cap");
    await act(async () => { vi.advanceTimersByTime(30_000); });
    await answer("fleet.managed.budget", ok(view("50.00")));
    expect(texts(root!).some((t) => t.startsWith("Change the permanent weekly cap"))).toBe(false);
    expect(host.pending.some((e) => e.name === "fleet.managed.budget.set")).toBe(false);
  });
});
