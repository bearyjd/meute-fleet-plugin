// The decision panel: nothing offered unless actions are on, a confirmation before anything is sent,
// the revision the operator was looking at, and the same request key until a definite answer.
import { createElement, type ReactNode } from "react";
import TestRenderer, { act, type Renderer, type TestInstance } from "react-test-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ list: [] as Array<(v: unknown) => void>, sent: [] as Array<{ input: Record<string, string>; resolve(v: unknown): void; reject(e: Error): void }> }));
vi.mock("react-native", () => {
  const element = (name: string) => (props: { children?: ReactNode }) => createElement(name, props, props.children);
  return {
    AppState: { currentState: "active", addEventListener: () => ({ remove: () => undefined }) },
    Text: element("Text"), View: element("View"), Pressable: element("Pressable"),
  };
});
vi.mock("@getpaseo/plugin/client/ui", () => ({ TextInput: (p: object) => createElement("TextInput", p) }));
vi.mock("@getpaseo/plugin/client", () => ({
  useRpc: (contract: { name: string }) => (input: Record<string, string>) =>
    new Promise((resolve, reject) => {
      if (contract.name === "fleet.findings.list") h.list.push(resolve);
      else h.sent.push({ input, resolve, reject });
    }),
}));
import { Decide } from "../client/decide";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const theme = { colors: {} } as never;
const ok = (data: unknown) => ({ ok: true, observedAt: new Date().toISOString(), data });
const finding = { id: "a/b#1", report: "a/b", n: 1, repo: "a", severity: "LOW", title: "t", location: "", state: "new", inherited: "", verdict: "", pr: "", revision: "r1:absent" };

let r: Renderer;
let decided = 0;
const mount = async (over: object = {}, decisions = true) => {
  await act(async () => { r = TestRenderer.create(<Decide theme={theme} id="a/b#1" onDecided={() => { decided += 1; }} />); });
  await act(async () => h.list.shift()!(ok({ findings: [{ ...finding, ...over }], skipped: 0, decisions })));
};
const buttons = () => r.root.findAll((n: TestInstance) => n.type === "Pressable").map((n) => String(n.props["accessibilityLabel"]));
const press = async (label: string) => {
  const node = r.root.findAll((n: TestInstance) => n.type === "Pressable" && n.props["accessibilityLabel"] === label)[0];
  expect(node, label).toBeDefined();
  await act(async () => (node!.props["onPress"] as () => void)());
};
const text = () => JSON.stringify(r.toJSON());

beforeEach(() => {
  h.list = [];
  h.sent = [];
  decided = 0;
});

describe("decision panel", () => {
  it.each([
    ["actions are off", {}, false],
    ["the finding is already dismissed", { state: "dismissed" }, true],
    ["the finding is already actioned", { state: "actioned" }, true],
  ])("offers nothing when %s", async (_name, over, decisions) => {
    await mount(over, decisions);
    expect(r.toJSON()).toBeNull();
  });

  it("explains an older Meute instead of offering actions", async () => {
    await mount({ revision: "" });
    expect(buttons()).toEqual([]);
    expect(text()).toContain("cannot record decisions");
  });

  it("sends only after a reason, a review and a confirmation, once", async () => {
    await mount();
    await press("Dismiss…");
    expect(buttons()).not.toContain("Review");
    await press("wont-fix");
    await press("Review");
    expect(h.sent).toHaveLength(0);
    expect(text()).toContain("no undo");
    expect(text()).toContain("later repeats");
    const confirm = r.root.findAll((n: TestInstance) => n.type === "Pressable" && n.props["accessibilityLabel"] === "Confirm dismiss")[0]!;
    await act(async () => {
      (confirm.props["onPress"] as () => void)();
      (confirm.props["onPress"] as () => void)();
    });
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]!.input).toMatchObject({ id: "a/b#1", action: "dismiss", reason: "wont-fix", note: "", pr: "", expectedRevision: "r1:absent" });
    await act(async () => h.sent[0]!.resolve(ok({ outcome: "recorded", replayed: false, message: "Recorded." })));
    expect(text()).toContain("Recorded.");
    expect(decided).toBe(1);
  });

  it("tries again with the same request after no answer or a retry answer", async () => {
    await mount();
    await press("Resolve…");
    const input = r.root.findAll((n: TestInstance) => n.type === "TextInput")[0]!;
    await act(async () => (input.props["onChangeText"] as (v: string) => void)("fixed it"));
    await press("Review");
    await press("Confirm resolve");
    await act(async () => h.sent[0]!.reject(new Error("gone")));
    expect(text()).toContain("may or may not");
    await press("Try again");
    await act(async () => h.sent[1]!.resolve(ok({ outcome: "retry", replayed: false, message: "Meute is busy" })));
    await press("Try again");
    expect(h.sent.map((s) => s.input)).toEqual([h.sent[0]!.input, h.sent[0]!.input, h.sent[0]!.input]);
  });

  it("a stale answer offers no retry, only a reload", async () => {
    await mount();
    await press("Dismiss…");
    await press("other");
    await press("Review");
    await press("Confirm dismiss");
    await act(async () => h.sent[0]!.resolve(ok({ outcome: "stale", replayed: false, message: "Changed." })));
    expect(buttons()).toEqual(["Close and reload"]);
    await press("Close and reload");
    expect(decided).toBe(1);
  });

  it("keeps the revision on screen when the form opened", async () => {
    await mount();
    await press("Dismiss…");
    await press("other");
    await press("Review");
    await press("Confirm dismiss");
    expect(h.sent[0]!.input["expectedRevision"]).toBe("r1:absent");
  });
});
