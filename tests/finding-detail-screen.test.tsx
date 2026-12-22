// The finding screen: read once, marked stale by age without polling, and the excerpt's font.
import { createElement, type ReactNode } from "react";
import TestRenderer, { act, type Renderer, type TestInstance } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({ os: "web", calls: [] as string[] }));
vi.mock("react-native", () => {
  const element = (name: string) => (props: { children?: ReactNode }) => createElement(name, props, props.children);
  return {
    Platform: { get OS() { return host.os; } },
    AppState: { currentState: "active", addEventListener: () => ({ remove: () => undefined }) },
    Text: element("Text"), View: element("View"), Pressable: element("Pressable"),
  };
});
vi.mock("@getpaseo/plugin/client/ui", () => ({
  TextInput: (p: object) => createElement("TextInput", p),
  ScrollView: (p: { children?: ReactNode }) => createElement("ScrollView", null, p.children),
}));
const finding = {
  id: "a/b#1", report: "a/b", n: 1, repo: "a", severity: "LOW", title: "t", location: "", state: "new",
  inherited: "", verdict: "", pr: "", revision: "r1:absent",
};
vi.mock("@getpaseo/plugin/client", () => ({
  useRpc: (contract: { name: string }) => async () => {
    host.calls.push(contract.name);
    const data = contract.name === "fleet.finding.get"
      ? { ...finding, excerpt: "report body", truncated: false }
      : { findings: [finding], skipped: 0, decisions: true, promote: true };
    return { ok: true, observedAt: new Date().toISOString(), data };
  },
}));

import { FindingDetail } from "../client/finding-detail";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const theme = { colors: {} } as never;
const MINUTE = 60_000;

let root: Renderer | undefined;
const mount = async () => {
  await act(async () => { root = TestRenderer.create(<FindingDetail theme={theme} compact id="a/b#1" onBack={() => undefined} />); });
};
const texts = () => root!.root.findAll((n: TestInstance) => n.type === "Text")
  .map((n) => [n.props["children"]].flat().join(""));
const buttons = () => root!.root.findAll((n: TestInstance) => n.type === "Pressable").map((n) => String(n.props["accessibilityLabel"]));
const advance = async (ms: number) => { await act(async () => { vi.advanceTimersByTime(ms); }); };

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 13, 9, 0));
  host.os = "web";
  host.calls = [];
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  vi.useRealTimers();
});

describe("open finding", () => {
  it("is marked stale after five minutes without calling again, and Reload reads it anew", async () => {
    await mount();
    const calls = host.calls.length;
    await advance(5 * MINUTE);
    expect(texts()).toContain("as of 09:00");
    expect(texts().some((t) => t.startsWith("Stale"))).toBe(false);
    await advance(1);
    expect(texts()).toContain("Stale: last answer as of 09:00, press Reload to check again");
    await advance(60 * MINUTE);
    expect(host.calls).toHaveLength(calls);
    // The panels keep their own rules: age alone takes no action away.
    expect(buttons()).toEqual(expect.arrayContaining(["Dismiss…", "Resolve…", "Promote to ticket…"]));
    const reload = root!.root.findAll((n: TestInstance) => n.type === "Pressable" && n.props["accessibilityLabel"] === "Reload")[0]!;
    await act(async () => (reload.props["onPress"] as () => void)());
    expect(host.calls.filter((name) => name === "fleet.finding.get")).toHaveLength(2);
    expect(texts()).toContain("as of 10:05");
    expect(texts().some((t) => t.startsWith("Stale"))).toBe(false);
  });

  it.each([["ios", "Menlo"], ["android", "monospace"], ["web", "monospace"]])("shows the excerpt in a font %s ships", async (os, font) => {
    host.os = os;
    await mount();
    const excerpt = root!.root.findAll((n: TestInstance) => n.type === "Text" && n.props["children"] === "report body")[0];
    expect(excerpt?.props["style"]).toMatchObject({ fontFamily: font });
  });
});
