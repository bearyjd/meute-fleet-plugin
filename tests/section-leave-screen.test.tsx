// A button pressed after a section chip, before that is rendered, is pressed on a section already left: it does nothing.
import { createElement, type ReactNode } from "react";
import TestRenderer, { act, type Renderer, type TestInstance } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ sent: [] as unknown[], saves: 0, resets: 0, settings: "ready" }));
vi.mock("react-native", () => {
  const element = (name: string) => (props: { children?: ReactNode }) => createElement(name, props, props.children);
  return {
    Platform: { OS: "web" },
    AppState: { currentState: "active", addEventListener: () => ({ remove: () => undefined }) },
    Text: element("Text"), TextInput: element("TextInput"), View: element("View"), Pressable: element("Pressable"),
  };
});
vi.mock("@getpaseo/plugin/client/ui", () => ({
  TextInput: (p: object) => createElement("TextInput", p),
  ScrollView: (p: { children?: ReactNode }) => createElement("ScrollView", null, p.children),
  FlatList: (p: { ListHeaderComponent?: ReactNode }) => createElement("FlatList", null, p.ListHeaderComponent),
  SettingsSection: (p: { children?: ReactNode }) => createElement("Section", null, p.children),
  SettingsCard: (p: { children?: ReactNode }) => createElement("Card", null, p.children),
  SettingsInput: (p: object) => createElement("Input", p),
  SettingsAction: (p: object) => createElement("Action", p),
  SettingsSwitch: (p: object) => createElement("Switch", p),
}));
vi.mock("@getpaseo/plugin/client", () => ({
  useSettings: () => ({
    status: h.settings, revision: "rev1", saving: false, saveError: null, error: "unreadable",
    values: { meutePath: "/a/bin/meute", meuteRoot: "/a", readinessRecordPath: "", readinessPolicyPath: "", runnerPath: "", xdgRuntimeDir: "", allowDecisions: false, allowManagedRuns: false, allowPromote: false, allowRoadmap: false },
    save: async () => { h.saves += 1; return true; },
    reset: async () => { h.resets += 1; return true; },
    reload: async () => undefined,
  }),
  useRpc: (contract: { name: string }) => (input: unknown) => {
    if (contract.name === "fleet.roadmap.get") {
      return Promise.resolve({ ok: true, observedAt: new Date().toISOString(), data: {
        desired: "stopped", installed: true, driver_running: false, finished: false, working_on: null, sync: false, wait: null, plan: null,
        allowed: true, proposed_rev: "f".repeat(16), setup: [], repos: ["app"],
        items: [{ id: "R-1", repo: "app", title: "t", spec: "s", after: [], waits_for: [], state: "ready", reason: null, branch: null,
          pr_url: null, checks: null, needs_pull: false, rev: "1".repeat(16), updated: "", actions: ["skip"] }],
      } });
    }
    if (contract.name === "fleet.roadmap.act") h.sent.push(input);
    return new Promise(() => undefined);
  },
}));

import { FleetScreen } from "../client/fleet-screen";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const theme = { colors: {} } as never;
let root: Renderer;
const button = (label: string) => root.root.findAll((n: TestInstance) =>
  (n.type === "Pressable" && n.props["accessibilityLabel"] === label) || (n.type === "Action" && n.props["actionLabel"] === label))[0];
const handler = (label: string) => {
  expect(button(label), label).toBeDefined();
  return button(label)!.props["onPress"] as () => void;
};
const press = async (label: string) => { const go = handler(label); await act(async () => go()); };
const mount = async () => {
  await act(async () => { root = TestRenderer.create(createElement(FleetScreen, { theme, layout: { compact: true } } as never)); });
};

beforeEach(() => { h.sent = []; h.saves = 0; h.resets = 0; h.settings = "ready"; });
afterEach(async () => { await act(async () => root.unmount()); });

describe("a section chip, then a button, before one render", () => {
  const confirmStart = async () => { await mount(); await press("Roadmap"); await press("Start…"); };

  it.each(["Inbox", "Finding", "Settings", "Needs you"])("%s, then Start building, sends nothing", async (section) => {
    await confirmStart();
    const [chip, start] = [handler(section), handler("Start building")];
    await act(async () => { chip(); start(); });
    expect(h.sent).toEqual([]);
  });

  it("the section it is already in, then Start building, sends", async () => {
    await confirmStart();
    const [chip, start] = [handler("Roadmap"), handler("Start building")];
    await act(async () => { chip(); start(); });
    expect(h.sent).toEqual([{ action: "start" }]);
  });

  it("another section and back, then Start building, sends", async () => {
    await confirmStart();
    const [away, back, start] = [handler("Inbox"), handler("Roadmap"), handler("Start building")];
    await act(async () => { away(); back(); start(); });
    expect(h.sent).toEqual([{ action: "start" }]);
  });

  it("a section opened from Needs you keeps its buttons", async () => {
    await mount();
    await press("Open Roadmap");
    await press("Start…");
    await press("Start building");
    expect(h.sent).toEqual([{ action: "start" }]);
  });

  it("then Save in Settings saves nothing", async () => {
    await mount();
    await press("Settings");
    const [chip, save] = [handler("Inbox"), handler("Save")];
    await act(async () => { chip(); save(); });
    expect(h.saves).toBe(0);
  });

  it("then the reset confirmation in Settings discards nothing", async () => {
    h.settings = "invalid";
    await mount();
    await press("Settings");
    await press("Reset");
    const reset = root.root.findAll((n: TestInstance) => n.type === "Action")
      .find((n) => String(n.props["label"]).startsWith("Discard") || String(n.props["actionLabel"]).startsWith("Discard"));
    const [chip, discard] = [handler("Inbox"), reset!.props["onPress"] as () => void];
    await act(async () => { chip(); discard(); });
    expect(h.resets).toBe(0);
  });
});
