// Settings optimistic concurrency (review 06 paseo F4) and recovery from an invalid document (F5).
import { createElement, type ReactNode } from "react";
import TestRenderer, { act, type Renderer, type TestInstance } from "react-test-renderer";
import { describe, expect, it, vi } from "vitest";

interface Save { values: Record<string, string>; revision: string }
const h = vi.hoisted(() => ({ state: null as unknown, saves: [] as Save[], resets: 0, reloads: 0 }));
vi.mock("react-native", () => ({ Text: (p: { children?: ReactNode }) => createElement("Text", p, p.children) }));
vi.mock("@getpaseo/plugin/client/ui", () => ({
  SettingsSection: (p: { children?: ReactNode }) => createElement("Section", null, p.children),
  SettingsCard: (p: { children?: ReactNode }) => createElement("Card", null, p.children),
  SettingsInput: (p: object) => createElement("Input", p),
  SettingsAction: (p: object) => createElement("Action", p),
  SettingsSwitch: (p: object) => createElement("Switch", p),
}));
vi.mock("@getpaseo/plugin/client", () => ({ useSettings: () => h.state }));
import { FleetSettings } from "../client/settings-screen";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const base = { meutePath: "/a/bin/meute", meuteRoot: "/a", readinessRecordPath: "", readinessPolicyPath: "", runnerPath: "", xdgRuntimeDir: "", ghConfigDir: "", allowDecisions: false, allowManagedRuns: false, allowPromote: false, allowRoadmap: false };
const common = {
  saving: false, saveError: null,
  // Like the host's PluginSettingsStore: a save against any revision but the stored one is a conflict.
  save: async (values: Record<string, string>, revision: string) => {
    h.saves.push({ values, revision });
    return revision === (h.state as { revision?: string }).revision;
  },
  reset: async () => { h.resets += 1; return true; },
  reload: async () => { h.reloads += 1; },
};
const ready = (values: typeof base, revision: string) => ({ status: "ready", values, revision, ...common });
const theme = { colors: { foregroundMuted: "#888", statusWarning: "#f80" } } as never;
const screen = () => createElement(FleetSettings, { theme } as never);

const find = (r: Renderer, type: string) => r.root.findAll((n: TestInstance) => n.type === type);
const action = (r: Renderer, label: string) => find(r, "Action").find((n) => n.props["actionLabel"] === label);
const press = async (node: TestInstance | undefined) => {
  expect(node).toBeDefined();
  await act(async () => { await (node!.props["onPress"] as () => unknown)(); });
};
const type = async (r: Renderer, label: string, text: string) => {
  const input = find(r, "Input").find((n) => String(n.props["label"]).startsWith(label));
  await act(async () => (input!.props["onChangeText"] as (t: string) => void)(text));
};

describe("settings screen", () => {
  it("actions are off until the switch is turned on and saved", async () => {
    h.saves = [];
    h.state = ready(base, "rev1");
    let r!: Renderer;
    await act(async () => { r = TestRenderer.create(screen()); });
    const toggle = () => find(r, "Switch")[0]!;
    expect(toggle().props["value"]).toBe(false);
    await act(async () => (toggle().props["onValueChange"] as (v: boolean) => void)(true));
    await press(action(r, "Save"));
    expect(h.saves[0]?.values).toMatchObject({ allowDecisions: true });
  });

  it("managed run controls are a separate switch, off until turned on and saved", async () => {
    h.saves = [];
    h.state = ready(base, "rev1");
    let r!: Renderer;
    await act(async () => { r = TestRenderer.create(screen()); });
    const switches = find(r, "Switch");
    expect(switches.map((n) => n.props["label"])).toEqual(["Allow dismiss and resolve", "Allow managed run controls", "Allow promoting findings to tickets", "Allow roadmap controls"]);
    expect(switches.map((n) => n.props["value"])).toEqual([false, false, false, false]);
    expect(String(switches[1]!.props["hint"])).toMatch(/Claude subscription/);
    expect(String(switches[1]!.props["hint"])).toMatch(/every plugin or device sharing it/);
    await act(async () => (switches[1]!.props["onValueChange"] as (v: boolean) => void)(true));
    await press(action(r, "Save"));
    expect(h.saves[0]?.values).toMatchObject({ allowDecisions: false, allowManagedRuns: true });
    r.unmount();
  });

  it("the promote switch is its own, off until turned on and saved", async () => {
    h.saves = [];
    h.state = ready(base, "rev1");
    let r!: Renderer;
    await act(async () => { r = TestRenderer.create(screen()); });
    const promote = find(r, "Switch")[2]!;
    expect(String(promote.props["hint"])).toMatch(/no undo/i);
    expect(String(promote.props["hint"])).toMatch(/local branch/);
    expect(String(promote.props["hint"])).toMatch(/only for a repo set up for it in its manifest \(push, review, a publish token\), after its review approves, as a draft pull request; it never merges/);
    await act(async () => (promote.props["onValueChange"] as (v: boolean) => void)(true));
    await press(action(r, "Save"));
    expect(h.saves[0]?.values).toMatchObject({ allowDecisions: false, allowManagedRuns: false, allowPromote: true });
    r.unmount();
  });

  it("a later document that differs only in the managed switch is another client's change", async () => {
    h.saves = [];
    h.state = ready(base, "rev1");
    let r!: Renderer;
    await act(async () => { r = TestRenderer.create(screen()); });
    await act(async () => (find(r, "Switch")[1]!.props["onValueChange"] as (v: boolean) => void)(true));
    await press(action(r, "Save"));
    h.state = ready({ ...base, allowManagedRuns: false }, "rev2"); // someone else switched it back
    await act(async () => r.update(screen()));
    expect(find(r, "Text").some((n) => /changed on another client/i.test([n.props["children"]].flat().join("")))).toBe(true);
    r.unmount();
  });

  it("saving only the managed switch is not a self-conflict when the host pushes it back", async () => {
    h.saves = [];
    h.state = ready(base, "rev1");
    let r!: Renderer;
    await act(async () => { r = TestRenderer.create(screen()); });
    await act(async () => (find(r, "Switch")[1]!.props["onValueChange"] as (v: boolean) => void)(true));
    await press(action(r, "Save"));
    h.state = ready({ ...base, allowManagedRuns: true }, "rev2"); // the push for our own save
    await act(async () => r.update(screen()));
    expect(find(r, "Text").some((n) => /changed on another client/i.test([n.props["children"]].flat().join("")))).toBe(false);
    r.unmount();
  });

  it("saves against the revision the draft started from, so another client's change is a conflict", async () => {
    h.saves = [];
    h.state = ready(base, "rev1");
    let r!: Renderer;
    await act(async () => { r = TestRenderer.create(screen()); });
    await type(r, "XDG_RUNTIME_DIR", "/run/user/7");
    h.state = ready({ ...base, meutePath: "/b/bin/meute", meuteRoot: "/b" }, "rev2"); // client B saved
    await act(async () => r.update(screen()));
    expect(find(r, "Text").some((n) => /changed on another client/i.test([n.props["children"]].flat().join("")))).toBe(true);
    expect(action(r, "Save")!.props["disabled"]).toBe(true);
    // The button is disabled; a forced press must still send the draft's base revision (the host is mocked here,
    // so the host-side rejection itself is Paseo's and is not tested in this file).
    await press(action(r, "Save"));
    expect(h.saves[0]?.revision).toBe("rev1"); // the host rejects a stale base revision
    await press(action(r, "Reload"));
    expect(find(r, "Input").find((n) => n.props["label"] === "MEUTE_ROOT")?.props["initialValue"]).toBe("/b");
    await press(action(r, "Save"));
    expect(h.saves[1]).toMatchObject({ revision: "rev2", values: { meuteRoot: "/b" } });
    r.unmount();
  });

  it("after its own successful save, the form adopts the new revision (no self-conflict)", async () => {
    h.saves = [];
    h.state = ready(base, "rev1");
    let r!: Renderer;
    await act(async () => { r = TestRenderer.create(screen()); });
    await type(r, "XDG_RUNTIME_DIR", "/run/user/7");
    await press(action(r, "Save"));
    h.state = ready({ ...base, xdgRuntimeDir: "/run/user/7" }, "rev2"); // the push for our own save
    await act(async () => r.update(screen()));
    expect(find(r, "Text").some((n) => /changed on another client/i.test([n.props["children"]].flat().join("")))).toBe(false);
    await press(action(r, "Save"));
    expect(h.saves.map((s) => s.revision)).toEqual(["rev1", "rev2"]);
    r.unmount();
  });

  it("N8: a no-op Save does not disarm conflict detection: another client's later save is a conflict", async () => {
    h.saves = [];
    h.state = ready(base, "rev1");
    let r!: Renderer;
    await act(async () => { r = TestRenderer.create(screen()); });
    await press(action(r, "Save")); // nothing edited: the host keeps revision rev1
    await act(async () => r.update(screen()));
    h.state = ready({ ...base, meutePath: "/b/bin/meute", meuteRoot: "/b" }, "rev2"); // client B saved
    await act(async () => r.update(screen()));
    expect(find(r, "Text").some((n) => /changed on another client/i.test([n.props["children"]].flat().join("")))).toBe(true);
    await type(r, "XDG_RUNTIME_DIR", "/run/user/7");
    // Save is disabled in a conflict; a forced press must still send the base revision (host is mocked).
    expect(action(r, "Save")!.props["disabled"]).toBe(true);
    await press(action(r, "Save"));
    expect(h.saves.map((save) => save.revision)).toEqual(["rev1", "rev1"]); // the stale base revision is sent, so a real host rejects it
    r.unmount();
  });

  it("Save is disabled while another client's save makes this draft a conflict", async () => {
    h.state = ready(base, "rev1");
    let r!: Renderer;
    await act(async () => { r = TestRenderer.create(screen()); });
    expect(action(r, "Save")!.props["disabled"]).toBe(false);
    h.state = ready({ ...base, meuteRoot: "/b" }, "rev2");
    await act(async () => r.update(screen()));
    expect(action(r, "Save")!.props["disabled"]).toBe(true);
    r.unmount();
  });

  it("Reset asks first: the first press stores nothing, cancel keeps, confirm discards", async () => {
    h.resets = 0;
    h.state = { status: "invalid", error: "Settings version 2 requires a migration", revision: "r", ...common };
    let r!: Renderer;
    await act(async () => { r = TestRenderer.create(screen()); });
    await press(action(r, "Reset"));
    expect(h.resets).toBe(0);
    expect(find(r, "Text").some((n) => [n.props["children"]].flat().join("") === "Discard stored settings?")).toBe(true);
    await press(action(r, "Cancel"));
    expect(h.resets).toBe(0);
    expect(action(r, "Reset")).toBeDefined();
    await press(action(r, "Reset"));
    await press(action(r, "Discard"));
    expect(h.resets).toBe(1);
    r.unmount();
  });

  it("a Reset confirmation is for the revision it was pressed on, and Reload clears it", async () => {
    h.resets = 0;
    const invalid = (revision: string) => ({ status: "invalid", error: "bad", revision, ...common });
    h.state = invalid("A");
    let r!: Renderer;
    await act(async () => { r = TestRenderer.create(screen()); });
    await press(action(r, "Reset"));
    expect(action(r, "Discard")).toBeDefined();
    h.state = invalid("B"); // another client or a reload changed what would be discarded
    await act(async () => r.update(screen()));
    expect(action(r, "Discard")).toBeUndefined();
    expect(action(r, "Reset")).toBeDefined();
    await press(action(r, "Reset"));
    await press(action(r, "Reload"));
    expect(action(r, "Discard")).toBeUndefined();
    await press(action(r, "Reset"));
    h.state = ready(base, "C"); // leaves invalid, then comes back with the same revision
    await act(async () => r.update(screen()));
    h.state = invalid("B");
    await act(async () => r.update(screen()));
    expect(action(r, "Discard")).toBeUndefined();
    expect(h.resets).toBe(0);
    r.unmount();
  });

  it("a Reset confirmation does not come back when the same revision returns after another one", async () => {
    h.resets = 0;
    const invalid = (revision: string) => ({ status: "invalid", error: "bad", revision, ...common });
    h.state = invalid("A");
    let r!: Renderer;
    await act(async () => { r = TestRenderer.create(screen()); });
    await press(action(r, "Reset"));
    expect(action(r, "Discard")).toBeDefined();
    h.state = invalid("B");
    await act(async () => r.update(screen()));
    h.state = invalid("A"); // the exact bytes of A are restored, so the revision is A again
    await act(async () => r.update(screen()));
    expect(action(r, "Discard")).toBeUndefined();
    expect(action(r, "Reset")).toBeDefined();
    expect(h.resets).toBe(0);
    r.unmount();
  });

  it("an invalid stored document offers Reset as well as Reload", async () => {
    h.resets = 0;
    h.state = { status: "invalid", error: "Settings version 2 requires a migration", revision: "r", ...common };
    let r!: Renderer;
    await act(async () => { r = TestRenderer.create(screen()); });
    expect(find(r, "Action").map((n) => n.props["actionLabel"]).sort()).toEqual(["Reload", "Reset"]);
    await press(action(r, "Reset"));
    await press(action(r, "Discard"));
    expect(h.resets).toBe(1);
    r.unmount();
  });

  it("a transport error offers Reload only", async () => {
    h.state = { status: "error", error: "offline", ...common };
    let r!: Renderer;
    await act(async () => { r = TestRenderer.create(screen()); });
    expect(find(r, "Action").map((n) => n.props["actionLabel"])).toEqual(["Reload"]);
    r.unmount();
  });
});
