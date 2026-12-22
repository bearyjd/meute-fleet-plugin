// The polling hook (review 06 paseo F2/F3, tests C5, verifier M1/M2): foreground pause, resume,
// unmount, refresh storms, out-of-order answers, and staleness that appears with no answer.
import { useLayoutEffect } from "react";
import TestRenderer, { act, type Renderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Envelope } from "../shared/contracts";

const app = vi.hoisted(() => ({ os: "web", state: "active", listeners: [] as Array<(next: string) => void> }));
vi.mock("react-native", () => ({
  Platform: { get OS() { return app.os; } },
  AppState: {
    get currentState() {
      return app.state;
    },
    addEventListener: (_event: string, listener: (next: string) => void) => {
      app.listeners.push(listener);
      return { remove: () => { app.listeners = app.listeners.filter((entry) => entry !== listener); } };
    },
  },
}));

import { clearFleetOnTop, FleetHostContext, publishFleetOnTop } from "../client/screen-cover";
import { usePolled } from "../client/use-polled";
import { freshness } from "../client/viewmodel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Api = ReturnType<typeof usePolled<{ q: number }, string>>;
interface Pending { input: { q: number }; resolve(answer: Envelope<string>): void }

let pending: Pending[] = [];
let api: Api;
let root: Renderer | undefined;
const call = vi.fn((input: { q: number }) => new Promise<Envelope<string>>((resolve) => pending.push({ input, resolve })));
const okAnswer = (data: string): Envelope<string> => ({ ok: true, observedAt: "t", data });
const BASE = 10_000;

function Inner({ q, base }: { q: number; base: number | null }) {
  api = usePolled(call, { q }, base);
  return null;
}
function Probe({ q, base = BASE }: { q: number; base?: number | null }) {
  return <FleetHostContext.Provider value="h1"><Inner q={q} base={base} /></FleetHostContext.Provider>;
}
const publish = async (onTop: boolean | null) => {
  await act(async () => { if (onTop === null) clearFleetOnTop("h1"); else publishFleetOnTop("h1", onTop); });
};
const mount = async (q = 1, base: number | null = BASE) => {
  await act(async () => { root = TestRenderer.create(<Probe q={q} base={base} />); });
};
const answerAll = async (data: string) => {
  const batch = pending.splice(0);
  await act(async () => { for (const entry of batch) entry.resolve(okAnswer(data)); });
};
const advance = async (ms: number) => { await act(async () => { vi.advanceTimersByTime(ms); }); };
const setApp = async (next: string) => {
  app.state = next;
  await act(async () => { for (const listener of [...app.listeners]) listener(next); });
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 10, 25, 9, 0));
  app.state = "active";
  app.os = "web";
  app.listeners = [];
  clearFleetOnTop("h1");
  pending = [];
  call.mockClear();
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  vi.useRealTimers();
});

describe("usePolled", () => {
  it("pauses on iOS while inactive and resumes when active again", async () => {
    app.os = "ios";
    await mount();
    await answerAll("a");
    call.mockClear();
    await setApp("inactive");
    await advance(BASE * 3);
    expect(call).not.toHaveBeenCalled();
    await setApp("active");
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("pauses while another route covers the screen and refetches on return", async () => {
    await mount();
    await answerAll("a");
    call.mockClear();
    await publish(false);
    await advance(BASE * 3);
    expect(call).not.toHaveBeenCalled();
    await publish(true);
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("does not call at all when it mounts covered", async () => {
    await publish(false);
    await mount();
    expect(call).not.toHaveBeenCalled();
    await publish(true);
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("keeps polling when no signal was published, or the publisher went away", async () => {
    await mount();
    await answerAll("a");
    call.mockClear();
    await advance(BASE);
    expect(call).toHaveBeenCalledTimes(1);
    await answerAll("a");
    await publish(false);
    await publish(null);
    expect(call).toHaveBeenCalledTimes(2);
  });

  it("stays paused while covered even if the app returns to the foreground", async () => {
    await mount();
    await answerAll("a");
    await setApp("background");
    await publish(false);
    call.mockClear();
    await setApp("active");
    expect(call).not.toHaveBeenCalled();
  });

  it("does not issue a call at all when it starts inactive on iOS", async () => {
    app.os = "ios";
    app.state = "inactive";
    await mount();
    expect(call).not.toHaveBeenCalled();
  });

  it.each(["web", "macos", "windows", "android"])("keeps polling while inactive on %s", async (os) => {
    app.os = os;
    await mount();
    await answerAll("a");
    call.mockClear();
    await setApp("inactive");
    await advance(BASE);
    expect(call).toHaveBeenCalledTimes(1);
  });

  it.each([
    // The names and messages below are the ones Paseo's client and server throw (daemon-client.ts,
    // plugins/runtime.ts, plugin-process.ts, session.ts "Request failed: ...").
    ["transport", Object.assign(new Error("Transport not connected"), { name: "DaemonConnectionError" }), "unavailable", /did not answer/],
    ["timeout", Object.assign(new Error("Request timed out"), { name: "DaemonConnectionError" }), "unavailable", /did not answer/],
    // The app and the client throw these two as plain Errors.
    ["disconnected host", new Error("Paseo host is disconnected: srv_1"), "unavailable", /did not answer/],
    ["closed client", new Error("Daemon client closed"), "unavailable", /did not answer/],
    // The same words inside a daemon reply are still a reply.
    ["daemon reply quoting a disconnect", Object.assign(new Error("Paseo host is disconnected: srv_1"), { name: "DaemonRpcError" }), "internal", /daemon answered with an error/],
    ["authorisation refusal", Object.assign(new Error("Session is not authorized for plugin.rpc.invoke.request requestType=plugin.rpc.invoke.request code=access_denied"), { name: "DaemonRpcError" }), "internal", /not running this plugin or has not allowed it/],
    ["plugin not available", Object.assign(new Error("Request failed: Plugin is not available: meute-fleet"), { name: "DaemonRpcError" }), "internal", /not running this plugin/],
    ["plugin stopping", Object.assign(new Error("Request failed: Plugin is stopping"), { name: "DaemonRpcError" }), "internal", /not running this plugin/],
    ["plugin process exit", Object.assign(new Error("Plugin process exited: meute-fleet"), { name: "DaemonRpcError" }), "internal", /not running this plugin/],
    ["plugin service unavailable", Object.assign(new Error("Request failed: Plugin service is unavailable"), { name: "DaemonRpcError" }), "internal", /not running this plugin/],
    // The app throws this one itself (a plain Error) once the plugin's lifetime has ended.
    ["plugin stopped by the daemon", Object.assign(new Error("Plugin stopped: meute-fleet"), { name: "DaemonRpcError" }), "internal", /not running this plugin/],
    ["plugin stopped in the app", new Error("Plugin has stopped"), "internal", /not running this plugin/],
    ["host RPC deadline", Object.assign(new Error("Request failed: Plugin RPC timed out: meute-fleet.fleet.health"), { name: "DaemonRpcError" }), "timeout", /did not reply to the Paseo daemon in time/],
    // A daemon reply with a text this client has never seen is still a reply, not silence.
    ["unlisted daemon reply", Object.assign(new Error("Request failed: something new"), { name: "DaemonRpcError" }), "internal", /daemon answered with an error/],
    // An error with no Paseo name is not known to be a transport failure.
    ["unknown shape", new Error("gone"), "internal", /does not recognise/],
    ["non-Error value", "boom", "internal", /does not recognise/],
    ["protocol", Object.assign(new Error("Response validation failed for plugin_rpc_response"), { name: "DaemonProtocolError" }), "malformed", /could not read/],
    ["schema", Object.assign(new Error("bad shape"), { name: "ZodError" }), "malformed", /could not read/],
  ])("a thrown %s error gets its own message", async (_name, error, code, message) => {
    call.mockImplementationOnce(() => Promise.reject(error));
    await mount();
    await act(async () => undefined);
    expect(api.state.error?.code).toBe(code);
    expect(api.state.error?.message).toMatch(message);
    if (code !== "unavailable") expect(api.state.error?.message).not.toMatch(/did not answer/);
  });

  it("polls once per period after an answer", async () => {
    await mount();
    expect(call).toHaveBeenCalledTimes(1);
    await answerAll("a");
    await advance(BASE);
    expect(call).toHaveBeenCalledTimes(2);
  });

  it("refresh while a call is in flight does not start a second loop (refresh storm)", async () => {
    await mount();
    for (let i = 0; i < 10; i++) await act(async () => api.refresh());
    expect(call).toHaveBeenCalledTimes(1);
    await answerAll("a"); // the queued refresh runs once, now
    expect(call).toHaveBeenCalledTimes(2);
    await answerAll("b");
    await advance(BASE);
    expect(call).toHaveBeenCalledTimes(3); // one loop: one call per period
    await answerAll("c");
    await advance(BASE);
    expect(call).toHaveBeenCalledTimes(4);
  });

  it("pauses in the background, then resumes with the old data marked stale until the answer", async () => {
    await mount();
    await answerAll("old");
    await setApp("background");
    await advance(3 * 60 * 60 * 1000);
    expect(call).toHaveBeenCalledTimes(1);
    await setApp("active");
    expect(call).toHaveBeenCalledTimes(2);
    expect(api.state.data).toBe("old");
    expect(freshness(api.state, api.now, BASE).stale).toBe(true);
    await answerAll("new");
    expect(api.state.data).toBe("new");
    expect(freshness(api.state, api.now, BASE).stale).toBe(false);
  });

  it.each(["app", "cover"])("no committed frame shows the old data as current on resume (%s)", async (how) => {
    const frames: boolean[] = [];
    function Frames() {
      const polled = usePolled(call, { q: 1 }, BASE);
      useLayoutEffect(() => {
        if (polled.state.data !== undefined) frames.push(freshness(polled.state, polled.now, BASE).stale);
      });
      return null;
    }
    await act(async () => {
      root = TestRenderer.create(<FleetHostContext.Provider value="h1"><Frames /></FleetHostContext.Provider>);
    });
    await answerAll("old");
    await (how === "app" ? setApp("background") : publish(false));
    await advance(BASE / 2); // well inside the age limit: only the resume makes it old
    frames.length = 0;
    await (how === "app" ? setApp("active") : publish(true));
    expect(frames.length).toBeGreaterThan(0);
    expect(frames).not.toContain(false);
  });

  it("marks the held data old when the input changes, until the new answer", async () => {
    await mount(1);
    await answerAll("for-1");
    await act(async () => root!.update(<Probe q={2} />));
    expect(api.state.data).toBe("for-1");
    expect(freshness(api.state, api.now, BASE).stale).toBe(true);
  });

  it("refresh while backgrounded does nothing (no call from a dead loop)", async () => {
    await mount();
    await answerAll("a");
    await setApp("background");
    await act(async () => api.refresh());
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("loading is not stuck when a call is cancelled by backgrounding", async () => {
    await mount();
    expect(api.loading).toBe(true);
    await setApp("background");
    expect(api.loading).toBe(false);
  });

  it("goes stale by age while a call hangs, with no answer arriving", async () => {
    await mount();
    await answerAll("a");
    await advance(BASE); // next call starts and never answers
    expect(call).toHaveBeenCalledTimes(2);
    expect(freshness(api.state, api.now, BASE).stale).toBe(false);
    await advance(BASE + 1);
    expect(freshness(api.state, api.now, BASE).stale).toBe(true);
  });

  it("drops an answer that arrives after the input changed (out of order)", async () => {
    await mount(1);
    await act(async () => root!.update(<Probe q={2} />));
    expect(pending.map((entry) => entry.input.q)).toEqual([1, 2]);
    const [first, second] = pending.splice(0);
    await act(async () => second!.resolve(okAnswer("for-2")));
    await act(async () => first!.resolve(okAnswer("for-1")));
    expect(api.state.data).toBe("for-2");
  });

  it("makes no call after unmount", async () => {
    await mount();
    await answerAll("a");
    await act(async () => root!.unmount());
    root = undefined;
    await advance(10 * BASE);
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("a one-shot fetch (no period) does not poll", async () => {
    await mount(1, null);
    await answerAll("a");
    await advance(10 * BASE);
    expect(call).toHaveBeenCalledTimes(1);
  });
});
