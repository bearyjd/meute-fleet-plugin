// The Settings section of the Fleet screen embeds the same form and the same settings store as
// Settings > Plugins > Meute Fleet. The other sections are replaced by markers here.
import { createElement, type ReactNode } from "react";
import TestRenderer, { act, type Renderer, type TestInstance } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ state: null as unknown, saves: [] as Array<{ values: Record<string, string>; revision: string }> }));
vi.mock("react-native", () => {
  const element = (name: string) => (props: { children?: ReactNode }) => createElement(name, props, props.children);
  return { Text: element("Text"), View: element("View"), Pressable: element("Pressable") };
});
vi.mock("@getpaseo/plugin/client/ui", () => ({
  ScrollView: (p: { children?: ReactNode }) => createElement("ScrollView", null, p.children),
  SettingsSection: (p: { children?: ReactNode }) => createElement("Section", null, p.children),
  SettingsCard: (p: { children?: ReactNode }) => createElement("Card", null, p.children),
  SettingsInput: (p: object) => createElement("Input", p),
  SettingsAction: (p: object) => createElement("Action", p),
  SettingsSwitch: (p: object) => createElement("Switch", p),
  SidebarRow: (p: object) => createElement("SidebarRow", p),
}));
vi.mock("@getpaseo/plugin/client", () => ({ useSettings: () => h.state }));
vi.mock("../client/inbox", () => ({ Inbox: () => createElement("Marker", { name: "inbox" }) }));
vi.mock("../client/finding-detail", () => ({ FindingDetail: () => createElement("Marker", { name: "finding" }) }));
vi.mock("../client/readiness", () => ({ Readiness: () => createElement("Marker", { name: "readiness" }) }));
vi.mock("../client/results", () => ({ Results: () => createElement("Marker", { name: "results" }) }));
vi.mock("../client/run", () => ({ HealthAndRun: () => createElement("Marker", { name: "run" }) }));
import { FleetScreen } from "../client/fleet-screen";
import contribute from "../index.client";
import { clearFleetOnTop, FleetHostContext, useScreenVisible } from "../client/screen-cover";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const values = { meutePath: "/a/bin/meute", meuteRoot: "/a", readinessRecordPath: "", readinessPolicyPath: "", runnerPath: "", xdgRuntimeDir: "", allowDecisions: false, allowManagedRuns: false };
const ready = {
  status: "ready", values, revision: "rev1", saving: false, saveError: null,
  save: async (v: Record<string, string>, revision: string) => { h.saves.push({ values: v, revision }); return true; },
  reset: async () => true, reload: async () => undefined,
};
const theme = { colors: { foreground: "FG", foregroundMuted: "MUTED", statusWarning: "W", surface0: "S0", surface1: "S1", border: "B", accent: "A", accentForeground: "AF" } } as never;

let root: Renderer | undefined;
const mount = async () => {
  await act(async () => { root = TestRenderer.create(createElement(FleetScreen, { theme, layout: { compact: true } } as never)); });
  return root!;
};
const find = (r: Renderer, type: string) => r.root.findAll((n: TestInstance) => n.type === type);
const markers = (r: Renderer) => find(r, "Marker").map((n) => n.props["name"]);
const chip = (r: Renderer, label: string) => find(r, "Pressable").find((n) => n.props["accessibilityLabel"] === label);
const open = async (r: Renderer, label: string) => {
  await act(async () => (chip(r, label)!.props["onPress"] as () => void)());
};
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
});

describe("fleet screen settings section", () => {
  it("has a Results chip and a last Settings chip, and starts on the inbox", async () => {
    h.state = ready;
    const r = await mount();
    expect(find(r, "Pressable").map((n) => n.props["accessibilityLabel"])).toEqual(["Inbox", "Finding", "Readiness", "Results", "Health & run", "Settings"]);
    expect(markers(r)).toEqual(["inbox"]);
    expect(find(r, "Input")).toHaveLength(0);
  });

  it("shows the form in a scroll container with a line naming the same settings", async () => {
    h.state = ready;
    const r = await mount();
    await open(r, "Settings");
    expect(markers(r)).toEqual([]);
    expect(find(r, "ScrollView")).toHaveLength(1);
    expect(find(r, "ScrollView")[0]!.findAll((n) => n.type === "Input").length).toBeGreaterThan(0);
    expect(find(r, "Switch").map((n) => n.props["value"])).toEqual([false, false, false]);
    const texts = find(r, "Text").map((n) => [n.props["children"]].flat().join(""));
    expect(texts).toContain("These are the same settings as Settings > Plugins > Meute Fleet.");
    expect(chip(r, "Settings")!.props["accessibilityState"]).toEqual({ selected: true });
  });

  it("shows the loading state", async () => {
    h.state = { status: "loading" };
    const r = await mount();
    await open(r, "Settings");
    expect(find(r, "Text").map((n) => [n.props["children"]].flat().join(""))).toContain("Loading settings…");
  });

  it("saving through the embedded form goes to the same store", async () => {
    h.saves = [];
    h.state = ready;
    const r = await mount();
    await open(r, "Settings");
    const root_ = find(r, "Input").find((n) => String(n.props["label"]).includes("MEUTE_ROOT"));
    expect(root_).toBeDefined();
    await act(async () => (root_!.props["onChangeText"] as (t: string) => void)("/b"));
    const save = find(r, "Action").find((n) => n.props["actionLabel"] === "Save")!;
    await act(async () => { await (save.props["onPress"] as () => unknown)(); });
    expect(h.saves).toHaveLength(1);
    expect(h.saves[0]!.revision).toBe("rev1");
    expect(h.saves[0]!.values).toMatchObject({ meuteRoot: "/b", allowDecisions: false, allowManagedRuns: false });
  });

  it("every other section still renders", async () => {
    h.state = ready;
    const r = await mount();
    for (const [label, name] of [["Finding", "finding"], ["Readiness", "readiness"], ["Health & run", "run"], ["Inbox", "inbox"]] as const) {
      await open(r, label);
      expect(markers(r)).toEqual([name]);
    }
  });
});

describe("index.client", () => {
  it("adds a Command Center item that opens the registered settings screen", () => {
    const client = {
      addScreen: vi.fn(), addSidebarHeaderItem: vi.fn(), addSettingsScreen: vi.fn(), addCommandCenterItem: vi.fn(),
    };
    contribute(client as never);
    const settingsId = (client.addSettingsScreen.mock.calls[0]![0] as { id: string }).id;
    const item = client.addCommandCenterItem.mock.calls[0]![0] as { context: string; title: string; onSelect(c: unknown): void };
    expect(item.context).toBe("global");
    expect(item.title).toBe("Meute Fleet: open settings");
    const openSettings = vi.fn();
    item.onSelect({ openSettings });
    expect(openSettings).toHaveBeenCalledWith(settingsId);
  });

  it("resumes polling after the sidebar item unmounts while the screen stays mounted", async () => {
    clearFleetOnTop("h9");
    const client = { addScreen: vi.fn(), addSidebarHeaderItem: vi.fn(), addSettingsScreen: vi.fn(), addCommandCenterItem: vi.fn() };
    contribute(client as never);
    const Item = (client.addSidebarHeaderItem.mock.calls[0]![0] as { Component: (p: never) => ReactNode }).Component;
    let visible = true;
    const Probe = () => { visible = useScreenVisible(); return null; };
    let screen!: Renderer;
    await act(async () => { screen = TestRenderer.create(createElement(FleetScreen, { theme, layout: { compact: true }, host: { id: "h9" } } as never)); });
    let probe!: Renderer;
    await act(async () => { probe = TestRenderer.create(createElement(FleetHostContext.Provider, { value: "h9" }, createElement(Probe))); });
    expect(visible).toBe(true);
    let item!: Renderer;
    const itemProps = (screenId: string) => createElement(Item as never, { host: { id: "h9" }, currentScreen: { screenId }, openScreen: vi.fn() } as never);
    await act(async () => { item = TestRenderer.create(itemProps("fleet")); });
    await act(async () => { item.update(itemProps("other")); });
    expect(visible).toBe(false);
    await act(async () => item.unmount());
    expect(visible).toBe(true);
    await act(async () => { probe.unmount(); screen.unmount(); });
  });

  it("a screen that mounts after the item reported covered reads as on top", async () => {
    clearFleetOnTop("h8");
    const client = { addScreen: vi.fn(), addSidebarHeaderItem: vi.fn(), addSettingsScreen: vi.fn(), addCommandCenterItem: vi.fn() };
    contribute(client as never);
    const Item = (client.addSidebarHeaderItem.mock.calls[0]![0] as { Component: (p: never) => ReactNode }).Component;
    const itemProps = (screenId: string) => createElement(Item as never, { host: { id: "h8" }, currentScreen: { screenId }, openScreen: vi.fn() } as never);
    let item!: Renderer;
    await act(async () => { item = TestRenderer.create(itemProps("fleet")); });
    await act(async () => { item.update(itemProps("other")); });
    let visible = true;
    const Probe = () => { visible = useScreenVisible(); return null; };
    let probe!: Renderer;
    await act(async () => { probe = TestRenderer.create(createElement(FleetHostContext.Provider, { value: "h8" }, createElement(Probe))); });
    expect(visible).toBe(false);
    let screen!: Renderer;
    await act(async () => { screen = TestRenderer.create(createElement(FleetScreen, { theme, layout: { compact: true }, host: { id: "h8" } } as never)); });
    expect(visible).toBe(true);
    await act(async () => { probe.unmount(); screen.unmount(); item.unmount(); });
  });

  it("ignores an item whose first report is not-on-top, but honours a later covering", async () => {
    clearFleetOnTop("h7");
    const client = { addScreen: vi.fn(), addSidebarHeaderItem: vi.fn(), addSettingsScreen: vi.fn(), addCommandCenterItem: vi.fn() };
    contribute(client as never);
    const Item = (client.addSidebarHeaderItem.mock.calls[0]![0] as { Component: (p: never) => ReactNode }).Component;
    const itemProps = (screenId: string) => createElement(Item as never, { host: { id: "h7" }, currentScreen: { screenId }, openScreen: vi.fn() } as never);
    let visible = true;
    const Probe = () => { visible = useScreenVisible(); return null; };
    let screen!: Renderer;
    await act(async () => { screen = TestRenderer.create(createElement(FleetScreen, { theme, layout: { compact: true }, host: { id: "h7" } } as never)); });
    let probe!: Renderer;
    await act(async () => { probe = TestRenderer.create(createElement(FleetHostContext.Provider, { value: "h7" }, createElement(Probe))); });
    let item!: Renderer;
    await act(async () => { item = TestRenderer.create(itemProps("other")); });
    expect(visible).toBe(true);
    await act(async () => { item.update(itemProps("fleet")); });
    await act(async () => { item.update(itemProps("other")); });
    expect(visible).toBe(false);
    await act(async () => { probe.unmount(); screen.unmount(); item.unmount(); });
  });
});
