// The "Fix permissions" button: offered only for a refusal the host marks fixable, preview before apply,
// explicit confirmation, and never "fixed" unless the host's own re-check passes.
import { createElement, type ReactNode } from "react";
import TestRenderer, { act, type Renderer, type TestInstance } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Envelope, FixPermissionsData } from "../shared/contracts";

const host = vi.hoisted(() => ({ pending: [] as Array<{ name: string; input: unknown; resolve(answer: unknown): void; reject(error: unknown): void }> }));
vi.mock("react-native", () => {
  const element = (name: string) => (props: { children?: ReactNode }) => createElement(name, props, props.children);
  return {
    AppState: { currentState: "active", addEventListener: () => ({ remove: () => undefined }) },
    Text: element("Text"), View: element("View"), Pressable: element("Pressable"),
  };
});
vi.mock("@getpaseo/plugin/client/ui", () => ({
  ScrollView: (props: { children?: ReactNode }) => createElement("ScrollView", null, props.children),
}));
vi.mock("@getpaseo/plugin/client", () => ({
  useRpc: (contract: { name: string }) => (input: unknown) =>
    new Promise((resolve, reject) => host.pending.push({ name: contract.name, input, resolve, reject })),
}));

import { resetFixNotice } from "../client/fix-permissions";
import { FreshnessBanner } from "../client/common";
import { Readiness } from "../client/readiness";
import { FleetHostContext } from "../client/screen-cover";
import type { PollState } from "../client/viewmodel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const theme = {
  colors: {
    statusSuccess: "SUCCESS", statusWarning: "WARNING", statusDanger: "DANGER", foreground: "FG", foregroundMuted: "MUTED",
    surface1: "S1", border: "B", accent: "A", accentForeground: "AF",
  },
} as never;
const REFUSAL = "Unsafe configuration: the Meute binary is writable by group or others";
const refused = (fixable: boolean): Envelope<never> => ({
  ok: false, observedAt: new Date().toISOString(),
  error: { code: "invalid_config", message: REFUSAL, ...(fixable ? { fixable: true } : {}) },
});
const data = (over: Partial<FixPermissionsData>): Envelope<FixPermissionsData> => ({
  ok: true, observedAt: new Date().toISOString(),
  data: {
    mode: "preview", applied: false, changes: [{ path: "bin/meute", kind: "file", from: "0775", to: "0755" }], changeCount: 1,
    remaining: [], remainingCount: 0, safe: false, message: REFUSAL, ...over,
  },
});

let root: Renderer | undefined;
const texts = () => root!.root.findAll((n: TestInstance) => n.type === "Text").map((n) => [n.props["children"]].flat().join(""));
const button = (label: string) => root!.root.findAll((n: TestInstance) => n.type === "Pressable" && n.props["accessibilityLabel"] === label)[0];
const press = (label: string) => act(async () => (button(label)!.props["onPress"] as () => void)());
const answer = async (name: string, value: unknown) => {
  const index = host.pending.findIndex((entry) => entry.name === name);
  const [entry] = host.pending.splice(index, 1);
  await act(async () => entry!.resolve(value));
};
const calls = (name: string) => host.pending.filter((entry) => entry.name === name);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 10, 25, 9, 0));
  host.pending = [];
  resetFixNotice();
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  vi.useRealTimers();
});

async function mount(fixable: boolean) {
  await act(async () => { root = TestRenderer.create(createElement(Readiness, { theme, compact: true })); });
  await answer("fleet.readiness.get", refused(fixable));
}

describe("Fix permissions", () => {
  it("is not offered when the host does not call the refusal fixable", async () => {
    await mount(false);
    expect(texts()).toContain("Unavailable");
    expect(button("Fix permissions…")).toBeUndefined();
  });

  it("previews first and changes nothing until Apply is pressed", async () => {
    await mount(true);
    expect(texts().some((t) => t.includes(REFUSAL))).toBe(true);
    await press("Fix permissions…");
    expect(calls("fleet.permissions.fix")).toMatchObject([{ input: { mode: "preview" } }]);
    await answer("fleet.permissions.fix", data({ remaining: [{ path: "lib/x", reason: "owned_by_other_user" }], remainingCount: 1 }));
    expect(texts()).toContain("bin/meute  0775 -> 0755");
    expect(texts().some((t) => t.startsWith("lib/x: owned by another user"))).toBe(true);
    expect(calls("fleet.permissions.fix")).toEqual([]); // no apply yet
    await press("Cancel");
    expect(calls("fleet.permissions.fix")).toEqual([]);
    expect(button("Fix permissions…")).toBeDefined();
  });

  it("applies after confirmation, sends only the mode, and refreshes the screen", async () => {
    await mount(true);
    await press("Fix permissions…");
    await answer("fleet.permissions.fix", data({}));
    await press("Apply");
    expect(calls("fleet.permissions.fix")).toMatchObject([{ input: { mode: "apply" } }]);
    expect(Object.keys(calls("fleet.permissions.fix")[0]!.input as object)).toEqual(["mode"]);
    await answer("fleet.permissions.fix", data({ mode: "apply", applied: true, safe: true, message: "" }));
    expect(texts().some((t) => /^Fixed: 1 changed/.test(t))).toBe(true);
    expect(calls("fleet.readiness.get").length).toBe(1); // the screen asked again
    // The refresh succeeds: the refusal's banner (and the card inside it) is gone, but the confirmation stays.
    await answer("fleet.readiness.get", { ok: true, observedAt: new Date().toISOString(), data: { verdict: "ready", exitCode: 0, version: 1, checks: [{ check: "a", status: "passed", reason: "ok" }] } });
    expect(texts()).toContain("READY");
    expect(texts().some((t) => t.includes(REFUSAL))).toBe(false);
    expect(button("Fix permissions…")).toBeUndefined();
    const kept = texts().find((t) => t.startsWith("Permissions fixed: 1 entry changed"));
    expect(kept).toMatch(/can differ from the preview/);
    expect(kept).toMatch(/accepted now/);
    // A new refusal replaces the confirmation: it is never shown next to a refusal.
    await press("Refresh");
    await answer("fleet.readiness.get", refused(false));
    expect(texts().some((t) => t.startsWith("Permissions fixed"))).toBe(false);
  });

  it("the confirmation can be dismissed", async () => {
    await mount(true);
    await press("Fix permissions…");
    await answer("fleet.permissions.fix", data({}));
    await press("Apply");
    await answer("fleet.permissions.fix", data({ mode: "apply", applied: true, safe: true, message: "" }));
    await answer("fleet.readiness.get", { ok: true, observedAt: new Date().toISOString(), data: { verdict: "ready", exitCode: 0, version: 1, checks: [{ check: "a", status: "passed", reason: "ok" }] } });
    await press("Dismiss");
    expect(texts().some((t) => t.startsWith("Permissions fixed"))).toBe(false);
  });

  it("the lasting confirmation is not kept when the apply did not clear the refusal", async () => {
    await mount(true);
    await press("Fix permissions…");
    await answer("fleet.permissions.fix", data({}));
    await press("Apply");
    await answer("fleet.permissions.fix", data({ mode: "apply", applied: true, safe: false, message: "Unsafe configuration: still" }));
    await answer("fleet.readiness.get", refused(true));
    expect(texts().some((t) => t.startsWith("Permissions fixed"))).toBe(false);
  });

  it("says in the preview that the apply scans again", async () => {
    await mount(true);
    await press("Fix permissions…");
    await answer("fleet.permissions.fix", data({}));
    expect(texts().some((t) => /scans again when you press Apply, so the count may differ/.test(t))).toBe(true);
  });

  it("a double press on Apply sends one request", async () => {
    await mount(true);
    await press("Fix permissions…");
    await answer("fleet.permissions.fix", data({}));
    const apply = button("Apply")!.props["onPress"] as () => void;
    await act(async () => { apply(); apply(); });
    expect(calls("fleet.permissions.fix").length).toBe(1);
  });

  it("never says fixed while the host's re-check still fails", async () => {
    await mount(true);
    await press("Fix permissions…");
    await answer("fleet.permissions.fix", data({}));
    await press("Apply");
    await answer("fleet.permissions.fix", data({
      mode: "apply", applied: true, safe: false, message: "Unsafe configuration: a directory above the Meute binary is writable by group or others",
      remaining: [{ path: "(above MEUTE_ROOT)", reason: "above_root" }], remainingCount: 1,
    }));
    const shown = texts();
    expect(shown.some((t) => /^Fixed:/.test(t) || /accepted now/.test(t))).toBe(false);
    expect(shown.some((t) => /1 changed, but the configuration is still refused: Unsafe configuration: a directory above/.test(t))).toBe(true);
    expect(shown.some((t) => t.startsWith("(above MEUTE_ROOT): a directory above MEUTE_ROOT: fix on the host"))).toBe(true);
  });

  it("with nothing fixable it offers no Apply", async () => {
    await mount(true);
    await press("Fix permissions…");
    await answer("fleet.permissions.fix", data({ changes: [], changeCount: 0, remaining: [{ path: "lib/l", reason: "symbolic_link" }], remainingCount: 1 }));
    expect(texts()).toContain("Nothing can be fixed from here.");
    expect(button("Apply")).toBeUndefined();
  });

  it("truncates long lists and says how many more", async () => {
    await mount(true);
    await press("Fix permissions…");
    const many = Array.from({ length: 30 }, (_v, i) => ({ path: `lib/f${i}`, kind: "file" as const, from: "0666", to: "0644" }));
    await answer("fleet.permissions.fix", data({ changes: many, changeCount: 500 }));
    expect(texts().filter((t) => t.startsWith("lib/f")).length).toBe(8);
    expect(texts()).toContain("and 492 more");
  });

  it("a host error and a thrown error are shown, not hidden", async () => {
    await mount(true);
    await press("Fix permissions…");
    await answer("fleet.permissions.fix", { ok: false, observedAt: "x", error: { code: "too_large", message: "The Meute code tree has more than 20000 entries; nothing was changed" } });
    expect(texts().some((t) => t.includes("more than 20000 entries"))).toBe(true);
    await press("Close");
    await press("Fix permissions…");
    await answer("fleet.permissions.fix", data({}));
    await press("Apply");
    const [entry] = host.pending.splice(host.pending.findIndex((e) => e.name === "fleet.permissions.fix"), 1);
    await act(async () => entry!.reject(new Error("lost")));
    expect(texts().some((t) => t.includes("Some permissions may have changed."))).toBe(true);
  });

  it("a cut-short apply is not called fixed and leaves no lasting confirmation", async () => {
    await mount(true);
    await press("Fix permissions…");
    await answer("fleet.permissions.fix", data({}));
    await press("Apply");
    await answer("fleet.permissions.fix", data({ mode: "apply", applied: false, safe: true, message: "", changeCount: 0 }));
    expect(texts().some((t) => /^Fixed:/.test(t) || /accepted now/.test(t))).toBe(false);
    expect(texts().some((t) => /before the time limit/.test(t))).toBe(true);
    await answer("fleet.readiness.get", { ok: true, observedAt: new Date().toISOString(), data: { verdict: "ready", exitCode: 0, version: 1, checks: [{ check: "a", status: "passed", reason: "ok" }] } });
    expect(texts().some((t) => t.startsWith("Permissions fixed"))).toBe(false);
  });
});

describe("the lasting confirmation belongs to the banner and the host that made the fix", () => {
  const fixable: PollState<unknown> = { failures: 1, error: { code: "invalid_config", message: REFUSAL, fixable: true } };
  const failing: PollState<unknown> = { failures: 1, error: { code: "unavailable", message: "The host is down" } };
  const fine = (at: number): PollState<unknown> => ({ failures: 0, data: {}, observedAt: "x", lastOkAt: Date.now() - 1000 + at });
  const screen = (hostId: string, states: Array<PollState<unknown>>) => createElement(
    FleetHostContext.Provider, { value: hostId },
    ...states.map((state, index) => createElement(FreshnessBanner, {
      key: index, theme, state, now: Date.now(), baseMs: 60_000, onFixed: () => undefined,
    })),
  );
  const notices = () => texts().filter((t) => t.startsWith("Permissions fixed"));
  const fixIt = async () => {
    await act(async () => { root = TestRenderer.create(screen("h1", [fixable, fine(1), fine(1)])); });
    await press("Fix permissions…");
    await answer("fleet.permissions.fix", data({}));
    await press("Apply");
    await answer("fleet.permissions.fix", data({ mode: "apply", applied: true, safe: true, message: "" }));
  };
  const update = (element: ReturnType<typeof screen>) => act(async () => root!.update(element));

  it("is shown once, even with several banners on the screen, and stays through re-renders", async () => {
    await fixIt();
    await update(screen("h1", [fine(2), fine(1), fine(1)]));
    expect(notices().length).toBe(1);
    await update(screen("h1", [fine(2), fine(1), fine(1)]));
    expect(notices().length).toBe(1);
    expect(root!.root.findAll((n: TestInstance) => n.type === "Pressable" && n.props["accessibilityLabel"] === "Dismiss").length).toBe(1);
  });

  it("is gone once the next refresh has come in after it was shown", async () => {
    await fixIt();
    await update(screen("h1", [fine(2), fine(1), fine(1)]));
    expect(notices().length).toBe(1);
    await update(screen("h1", [fine(3), fine(1), fine(1)]));
    expect(notices().length).toBe(0);
  });

  it("is not shown for another host, and does not come back with the first", async () => {
    await fixIt();
    await update(screen("h2", [fine(2), fine(1), fine(1)]));
    expect(notices().length).toBe(0);
    await update(screen("h1", [fine(2), fine(1), fine(1)]));
    expect(notices().length).toBe(0);
  });

  it("is never even rendered for another host (not just removed afterwards)", async () => {
    let successReads = 0; // statusSuccess is read only while the confirmation box is rendered
    const spying = { colors: new Proxy((theme as unknown as { colors: Record<string, string> }).colors, { get: (c, key: string) => { if (key === "statusSuccess") successReads += 1; return c[key]; } }) };
    const withSpy = (hostId: string, states: Array<PollState<unknown>>) => createElement(
      FleetHostContext.Provider, { value: hostId },
      ...states.map((state, index) => createElement(FreshnessBanner, {
        key: index, theme: spying as never, state, now: Date.now(), baseMs: 60_000, onFixed: () => undefined,
      })),
    );
    await act(async () => { root = TestRenderer.create(withSpy("h1", [fixable])); });
    await press("Fix permissions…");
    await answer("fleet.permissions.fix", data({}));
    await press("Apply");
    await answer("fleet.permissions.fix", data({ mode: "apply", applied: true, safe: true, message: "" }));
    await act(async () => root!.update(withSpy("h1", [fine(2)])));
    expect(successReads).toBeGreaterThan(0); // the box was rendered for its own host
    successReads = 0;
    await act(async () => root!.update(withSpy("h2", [fine(2)])));
    expect(successReads).toBe(0);
  });

  it("is not shown after a later unrelated failure, nor when the host answers again", async () => {
    await fixIt();
    await update(screen("h1", [fine(2), fine(1), fine(1)]));
    expect(notices().length).toBe(1);
    await update(screen("h1", [failing, fine(1), fine(1)]));
    expect(notices().length).toBe(0);
    await update(screen("h1", [fine(2), fine(1), fine(1)]));
    expect(notices().length).toBe(0);
  });

  it("is not shown by a banner on another screen mounted later", async () => {
    await fixIt();
    await update(screen("h1", [fine(2), fine(1), fine(1)]));
    let other: Renderer | undefined;
    await act(async () => { other = TestRenderer.create(screen("h1", [fine(2)])); });
    const shown = other!.root.findAll((n: TestInstance) => n.type === "Text").map((n) => [n.props["children"]].flat().join(""));
    expect(shown.filter((x) => x.startsWith("Permissions fixed"))).toEqual([]);
    await act(async () => other!.unmount());
  });
});
