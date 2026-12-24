// The promote panel: nothing offered unless promoting is on and the finding is new, a confirmation that
// says what it does before anything is sent, the revision that was on screen, one send per press, and
// no second send after an answer that may have written.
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
vi.mock("@getpaseo/plugin/client/ui", () => ({
  TextInput: (p: object) => createElement("TextInput", p),
  ScrollView: (p: { children?: ReactNode }) => createElement("ScrollView", null, p.children),
}));
vi.mock("@getpaseo/plugin/client", () => ({
  useRpc: (contract: { name: string }) => (input: Record<string, string>) =>
    new Promise((resolve, reject) => {
      if (contract.name === "fleet.findings.list") h.list.push(resolve);
      else if (contract.name === "fleet.finding.get") resolve({ ok: false, observedAt: "", error: { code: "unavailable", message: "x" } });
      else h.sent.push({ input, resolve, reject });
    }),
}));
import { Promote } from "../client/promote";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const theme = { colors: {} } as never;
const ok = (data: unknown) => ({ ok: true, observedAt: new Date().toISOString(), data });
const finding = { id: "a/b#1", report: "a/b", n: 1, repo: "a", severity: "LOW", title: "A title", location: "", state: "new", inherited: "", verdict: "", pr: "", revision: "r1:absent" };

let r: Renderer;
let promoted = 0;
const mount = async (over: object = {}, promote = true, id = "a/b#1") => {
  await act(async () => { r = TestRenderer.create(<Promote theme={theme} id={id} onPromoted={() => { promoted += 1; }} />); });
  await act(async () => h.list.shift()!(ok({ findings: [{ ...finding, ...over }], skipped: 0, decisions: true, promote })));
};
const pressables = () => r.root.findAll((n: TestInstance) => n.type === "Pressable");
const buttons = () => pressables().map((n) => String(n.props["accessibilityLabel"]));
const press = async (label: string) => {
  const node = pressables().find((n) => n.props["accessibilityLabel"] === label);
  expect(node, label).toBeDefined();
  await act(async () => (node!.props["onPress"] as () => void)());
};
const text = () => JSON.stringify(r.toJSON());
const answer = (outcome: string, message = "m", extra: object = {}) => act(async () => h.sent[0]!.resolve(ok({ outcome, unpicked: false, message, ...extra })));

beforeEach(() => {
  h.list = [];
  h.sent = [];
  promoted = 0;
});

describe("promote panel", () => {
  it("shows nothing when promoting is off, even with decisions on", async () => {
    await mount({}, false);
    expect(r.toJSON()).toBeNull();
  });

  it("shows nothing while the list is loading", async () => {
    await act(async () => { r = TestRenderer.create(<Promote theme={theme} id="a/b#1" onPromoted={() => undefined} />); });
    expect(r.toJSON()).toBeNull();
  });

  it.each(["actioned", "dismissed", "read", "open"])("offers nothing for a finding that is %s", async (state) => {
    await mount({ state });
    expect(buttons()).toEqual([]);
  });

  it("offers nothing for a finding without a revision, or one not in the list", async () => {
    await mount({ revision: "" });
    expect(buttons()).toEqual([]);
    h.list = [];
    await mount({}, true, "a/other#1");
    expect(buttons()).toEqual([]);
  });

  it("offers nothing when the list could not be read", async () => {
    await act(async () => { r = TestRenderer.create(<Promote theme={theme} id="a/b#1" onPromoted={() => undefined} />); });
    await act(async () => h.list.shift()!({ ok: false, observedAt: new Date().toISOString(), error: { code: "unavailable", message: "x" } }));
    expect(r.toJSON()).toBeNull();
  });

  it("offers nothing while a reload is pending or after it failed", async () => {
    await mount();
    expect(buttons()).toEqual(["Promote to ticket…"]);
    await act(async () => { r.update(<Promote theme={theme} id="a/b#1" reloadToken={1} onPromoted={() => undefined} />); });
    expect(buttons()).toEqual([]);
    await act(async () => h.list.shift()!({ ok: false, observedAt: new Date().toISOString(), error: { code: "unavailable", message: "x" } }));
    expect(buttons()).toEqual([]);
    await act(async () => { r.update(<Promote theme={theme} id="a/b#1" reloadToken={2} onPromoted={() => undefined} />); });
    await act(async () => h.list.shift()!(ok({ findings: [finding], skipped: 0, decisions: true, promote: true })));
    expect(buttons()).toEqual(["Promote to ticket…"]);
  });

  it("confirms first, saying what it writes, and sends the revision that was on screen, once", async () => {
    await mount();
    expect(buttons()).toEqual(["Promote to ticket…"]);
    await press("Promote to ticket…");
    expect(h.sent).toHaveLength(0);
    for (const phrase of ["ticket file", "weekly run", "local branch", "Meute pushes only for a repo set up for it in its manifest", "publish token", "its own review approves the reviewed commit", "draft pull request", "never merges", "Otherwise nothing is pushed", "no undo"]) expect(text()).toContain(phrase);
    expect(text()).not.toContain("two tickets");
    const confirm = pressables().find((n) => n.props["accessibilityLabel"] === "Confirm promote")!;
    await act(async () => {
      (confirm.props["onPress"] as () => void)();
      (confirm.props["onPress"] as () => void)(); // a double press must not send twice
    });
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]!.input).toEqual({ id: "a/b#1", expectedRevision: "r1:absent" });
    expect(text()).toContain("Sending");
    await answer("recorded", "Ticket written.", { ticketId: "SA-1" });
    expect(text()).toContain("Ticket written.");
    expect(text()).toContain("SA-1");
    expect(promoted).toBe(1);
    expect(buttons()).toEqual(["Done"]);
  });

  it("Cancel in the confirmation sends nothing", async () => {
    await mount();
    await press("Promote to ticket…");
    await press("Cancel");
    expect(h.sent).toHaveLength(0);
    expect(buttons()).toEqual(["Promote to ticket…"]);
  });

  it("the confirmation disappears if promoting is turned off before it is confirmed", async () => {
    await mount();
    await press("Promote to ticket…");
    // a reload brings a list with promoting off
    await act(async () => { r.update(<Promote theme={theme} id="a/b#1" reloadToken={1} onPromoted={() => undefined} />); });
    await act(async () => h.list.shift()!(ok({ findings: [finding], skipped: 0, decisions: true, promote: false })));
    expect(r.toJSON()).toBeNull();
  });

  it("sends the revision that was on screen when the confirmation opened, not a newer one", async () => {
    await mount();
    await press("Promote to ticket…");
    await act(async () => { r.update(<Promote theme={theme} id="a/b#1" reloadToken={1} onPromoted={() => undefined} />); });
    await act(async () => h.list.shift()!(ok({ findings: [{ ...finding, revision: `r1:${"b".repeat(64)}` }], skipped: 0, decisions: true, promote: true })));
    await press("Confirm promote");
    expect(h.sent[0]!.input).toEqual({ id: "a/b#1", expectedRevision: "r1:absent" });
  });

  it.each(["stale", "refused", "indeterminate"])("a %s answer offers no second send", async (outcome) => {
    await mount();
    await press("Promote to ticket…");
    await press("Confirm promote");
    await answer(outcome, "fixed text");
    expect(text()).toContain("fixed text");
    expect(buttons()).toEqual(["Close and reload"]);
    expect(h.sent).toHaveLength(1);
    expect(promoted).toBe(0);
  });

  it("only an answer that says nothing was written offers Try again, with the same request", async () => {
    await mount();
    await press("Promote to ticket…");
    await press("Confirm promote");
    await answer("retry", "busy");
    expect(buttons()).toEqual(["Try again", "Close and reload"]);
    await press("Try again");
    expect(h.sent).toHaveLength(2);
    expect(h.sent[1]!.input).toEqual(h.sent[0]!.input);
  });

  it("Close and reload right after Try again leaves the request alone", async () => {
    await mount();
    await press("Promote to ticket…");
    await press("Confirm promote");
    await answer("retry", "busy");
    const [again, closeIt] = ["Try again", "Close and reload"].map((label) =>
      pressables().find((n) => n.props["accessibilityLabel"] === label)!.props["onPress"] as () => void);
    await act(async () => { again!(); closeIt!(); });
    expect([h.sent.length, h.list.length, promoted]).toEqual([2, 0, 0]); // sent, and nothing read again before the answer
    expect(text()).toContain("Sending");
  });

  it("a lost reply is indeterminate and offers no second send", async () => {
    await mount();
    await press("Promote to ticket…");
    await press("Confirm promote");
    await act(async () => h.sent[0]!.reject(new Error("gone")));
    expect(text()).toContain("may or may not");
    expect(text()).toContain("Do not promote again");
    expect(buttons()).toEqual(["Close and reload"]);
  });

  it("a refusal envelope is shown as nothing written", async () => {
    await mount();
    await press("Promote to ticket…");
    await press("Confirm promote");
    await act(async () => h.sent[0]!.resolve({ ok: false, observedAt: "", error: { code: "disabled", message: "off" } }));
    expect(text()).toContain("Nothing was written");
    expect(buttons()).toEqual(["Close and reload"]);
  });

  it("Close and reload fetches the list again", async () => {
    await mount();
    await press("Promote to ticket…");
    await press("Confirm promote");
    await answer("stale");
    await press("Close and reload");
    expect(h.list).toHaveLength(1);
    expect(promoted).toBe(1);
  });
});
