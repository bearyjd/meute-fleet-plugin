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
import { Decide } from "../client/decide";
import { FindingDetail } from "../client/finding-detail";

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
  it("shows nothing when actions are off", async () => {
    await mount({}, false);
    expect(r.toJSON()).toBeNull();
  });

  it.each(["dismissed", "actioned"])("offers nothing for a finding that is %s, and leaves its state to the facts above", async (state) => {
    await mount({ state });
    expect(r.toJSON()).toBeNull();
  });

  it("still offers both for a finding that is new but settled another way, and leaves saying so to the facts above", async () => {
    await mount({ verdict: "gone" }, false);
    expect(r.toJSON()).toBeNull();
    await mount({ inherited: "dismissed", revision: "" });
    expect([text().includes("State:"), text().includes("cannot record decisions"), buttons()]).toEqual([false, true, []]);
    for (const over of [{ inherited: "dismissed" }, { verdict: "gone" }, { verdict: "changed" }]) {
      await mount(over);
      expect([text().includes("State:"), buttons()]).toEqual([false, ["Dismiss…", "Resolve…"]]);
    }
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

  it("Close and reload right after Try again leaves the request alone", async () => {
    await mount();
    await confirmDismiss();
    await act(async () => h.sent[0]!.resolve(ok({ outcome: "retry", replayed: false, message: "Meute is busy" })));
    const [again, closeIt] = ["Try again", "Close and reload"].map((label) =>
      r.root.findAll((n: TestInstance) => n.type === "Pressable" && n.props["accessibilityLabel"] === label)[0]!.props["onPress"] as () => void);
    await act(async () => { again!(); closeIt!(); });
    expect([h.sent.length, h.list.length, decided]).toEqual([2, 0, 0]); // sent, and nothing read again before the answer
    expect(text()).toContain("Sending");
  });

  it("a thrown error names its cause, and only a transport failure says the daemon did not answer", async () => {
    const cases: [Error, string][] = [
      [Object.assign(new Error("Transport not connected"), { name: "DaemonConnectionError" }), "The Paseo daemon did not answer"],
      [Object.assign(new Error("Request failed: Plugin is not available: meute-fleet"), { name: "DaemonRpcError" }), "The plugin host is not running this plugin or has not allowed it"],
      [Object.assign(new Error("Response validation failed for plugin_rpc_response"), { name: "DaemonProtocolError" }), "The plugin host sent an answer this client could not read"],
      [Object.assign(new Error("Request failed: Plugin RPC timed out: meute-fleet.fleet.finding.decide"), { name: "DaemonRpcError" }), "The plugin did not reply to the Paseo daemon in time"],
      [Object.assign(new Error("Request failed: something new"), { name: "DaemonRpcError" }), "The Paseo daemon answered with an error"],
      [new Error("gone"), "The request failed for a reason this client does not recognise"],
    ];
    for (const [error, cause] of cases) {
      h.sent = [];
      await mount();
      await press("Resolve…");
      const input = r.root.findAll((n: TestInstance) => n.type === "TextInput")[0]!;
      await act(async () => (input.props["onChangeText"] as (v: string) => void)("fixed it"));
      await press("Review");
      await press("Confirm resolve");
      await act(async () => h.sent[0]!.reject(error));
      expect(text()).toContain(`${cause}. It may or may not have been recorded.`);
      // The thrown text itself (which can name host details) is never shown.
      expect(text()).not.toContain(error.message);
      await act(async () => r.unmount());
    }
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

  const reload = async (token: number) => act(async () => {
    r.update(<Decide theme={theme} id="a/b#1" reloadToken={token} onDecided={() => undefined} />);
  });
  const answerList = async (over: object) =>
    act(async () => h.list.shift()!(ok({ findings: [{ ...finding, ...over }], skipped: 0, decisions: true })));
  const failList = async () =>
    act(async () => h.list.shift()!({ ok: false, observedAt: new Date().toISOString(), error: { code: "unavailable", message: "x" } }));
  const confirmDismiss = async () => {
    await press("Dismiss…");
    await press("other");
    await press("Review");
    await press("Confirm dismiss");
  };

  it("sends the revision and shows the title from when the form opened, even if the list changes", async () => {
    await mount();
    await press("Dismiss…");
    await press("other");
    await reload(1);
    await answerList({ revision: `r1:${"a".repeat(64)}`, title: "changed" });
    await press("Review");
    expect(text()).not.toContain("changed");
    await press("Confirm dismiss");
    expect(h.sent[0]!.input["expectedRevision"]).toBe("r1:absent");
  });

  it("offers nothing while a reload is pending or after it failed, and says so", async () => {
    await mount();
    await reload(1);
    expect(buttons()).toEqual([]);
    await failList();
    expect(buttons()).toEqual([]);
    expect(text()).toContain("could not be checked");
    await reload(2);
    await answerList({});
    expect(buttons()).toEqual(["Dismiss…", "Resolve…"]);
  });

  it("the finding screen's Reload button fetches the decision state again", async () => {
    await act(async () => { r = TestRenderer.create(<FindingDetail theme={theme} compact id="a/b#1" onBack={() => undefined} />); });
    await answerList({});
    await answerList({}); // the facts and the promote panel read the same list
    await answerList({});
    expect(h.list).toHaveLength(0);
    await press("Reload");
    expect(h.list).toHaveLength(3);
  });

  it("says nothing about actions when they were never known to be on", async () => {
    await act(async () => { r = TestRenderer.create(<Decide theme={theme} id="a/b#1" onDecided={() => undefined} />); });
    await failList();
    expect(r.toJSON()).toBeNull();
    await reload(1);
    await act(async () => h.list.shift()!(ok({ findings: [finding], skipped: 0, decisions: false })));
    await reload(2);
    await failList();
    expect(r.toJSON()).toBeNull();
  });

  it("drops an unsent form when actions are turned off", async () => {
    await mount();
    await press("Dismiss…");
    await reload(1);
    await act(async () => h.list.shift()!(ok({ findings: [finding], skipped: 0, decisions: false })));
    expect(r.toJSON()).toBeNull();
  });

  it("a refusal envelope is never shown as recorded", async () => {
    await mount();
    await confirmDismiss();
    await act(async () => h.sent[0]!.resolve({ ok: false, observedAt: "", error: { code: "disabled", message: "turned off" } }));
    expect(text()).not.toContain("Recorded");
    expect(buttons()).toContain("Try again");
    expect(decided).toBe(0);
  });

  it("keeps an unanswered request and its retry when the finding leaves the list", async () => {
    await mount();
    await confirmDismiss();
    await act(async () => h.sent[0]!.reject(new Error("gone")));
    await reload(1);
    await act(async () => h.list.shift()!(ok({ findings: [], skipped: 0, decisions: false })));
    expect(text()).toContain("may or may not");
    expect(buttons()).toContain("Try again");
  });
});
