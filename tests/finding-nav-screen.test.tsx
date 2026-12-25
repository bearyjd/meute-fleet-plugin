// Previous and Next on the finding screen: they follow the inbox list as it was when the finding was
// opened, and wait while a decision or promotion has no definite answer.
import { createElement, type ReactNode } from "react";
import TestRenderer, { act, type Renderer, type TestInstance } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  findings: [] as Array<{ id: string; state: string; inherited: string; verdict: string }>,
  sent: [] as Array<{ input: Record<string, string>; resolve(v: unknown): void; reject(e: Error): void }>,
}));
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
  FlatList: (p: { data: unknown[]; renderItem(info: { item: unknown }): ReactNode; ListHeaderComponent?: ReactNode }) =>
    createElement("FlatList", null, p.ListHeaderComponent, ...p.data.map((item) => p.renderItem({ item }))),
}));
vi.mock("@getpaseo/plugin/client", () => ({
  useRpc: (contract: { name: string }) => (input: Record<string, string>) => {
    const ok = (data: unknown) => Promise.resolve({ ok: true, observedAt: new Date().toISOString(), data });
    if (contract.name === "fleet.findings.list") return ok({ findings: h.findings, skipped: 0, decisions: true, promote: true });
    if (contract.name === "fleet.finding.get") {
      const found = h.findings.find((entry) => entry.id === input["id"]);
      if (found) return ok({ ...found, excerpt: `body of ${found.id}`, truncated: false });
      return Promise.resolve({ ok: false, observedAt: "", error: { code: "not_found", message: "No such finding" } });
    }
    // "Needs you", which the screen opens on, reads these three; they are not something the operator sent.
    if (["fleet.roadmap.get", "fleet.health.get", "fleet.results.list"].includes(contract.name)) return new Promise(() => undefined);
    return new Promise((resolve, reject) => h.sent.push({ input, resolve, reject }));
  },
}));

import { FleetScreen } from "../client/fleet-screen";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const theme = { colors: {} } as never;
const mk = (id: string, severity: string, state: string) => ({
  id, report: id.split("#")[0]!, n: Number(id.split("#")[1]), repo: id.split("/")[0]!, severity, title: `title ${id}`,
  location: "", state, inherited: "", verdict: "", pr: "", revision: "r1:absent",
});
// With the "New" filter and the inbox's sorting (severity, then id): beta, gamma, alpha#1.
const FIRST = "beta/r#1";
const SECOND = "gamma/r#1";
const LAST = "alpha/r#1";

let root: Renderer;
const nodes = (type: string) => root.root.findAll((n: TestInstance) => n.type === type);
const labels = () => nodes("Pressable").map((n) => String(n.props["accessibilityLabel"]));
const handler = (label: string) =>
  nodes("Pressable").find((n) => n.props["accessibilityLabel"] === label)!.props["onPress"] as () => void;
const texts = () => nodes("Text").map((n) => [n.props["children"]].flat().join(""));
const press = async (label: string) => {
  const node = nodes("Pressable").find((n) => n.props["accessibilityLabel"] === label);
  expect(node, label).toBeDefined();
  await act(async () => (node!.props["onPress"] as () => void)());
};
const moves = () => labels().filter((label) => label === "Previous" || label === "Next");
const position = () => texts().find((text) => /^\d+ of \d+$/.test(text));
const WAIT = "Finish this decision first";
const expectOn = (id: string, at: string, offered: string[]) => {
  expect(texts()).toContain(`body of ${id}`);
  expect([position(), moves()]).toEqual([at, offered]);
};
const openRow = async (id: string) => press(labels().find((label) => label.includes(`${id}:`))!);
const open = async (id: string) => {
  await act(async () => { root = TestRenderer.create(createElement(FleetScreen, { theme, layout: { compact: true } } as never)); });
  await press("Inbox");
  await press("New");
  await openRow(id);
};
const reply = async (outcome: string) => act(async () =>
  h.sent.at(-1)!.resolve({ ok: true, observedAt: "", data: { outcome, replayed: false, unpicked: false, message: `answer ${outcome}` } }));
const sendDismiss = async () => {
  for (const label of ["Dismiss…", "other", "Review", "Confirm dismiss"]) await press(label);
};
const sendPromote = async () => {
  for (const label of ["Promote to ticket…", "Confirm promote"]) await press(label);
};

beforeEach(() => {
  h.sent = [];
  h.findings = [mk(LAST, "LOW", "new"), mk("alpha/r#2", "HIGH", "dismissed"), mk(SECOND, "HIGH", "new"), mk(FIRST, "HIGH", "new")];
});
afterEach(async () => { await act(async () => root.unmount()); });

describe("Previous and Next on the finding screen", () => {
  it("follow the filtered and sorted inbox order, and are absent at the ends", async () => {
    await open(FIRST);
    expectOn(FIRST, "1 of 3", ["Next"]);
    await press("Next");
    expectOn(SECOND, "2 of 3", ["Previous", "Next"]);
    await press("Next");
    expectOn(LAST, "3 of 3", ["Previous"]);
    await press("Previous");
    expectOn(SECOND, "2 of 3", ["Previous", "Next"]);
  });

  it("offer neither button for a list of one, but still show the position and the wait", async () => {
    h.findings = [mk(FIRST, "HIGH", "new")];
    await open(FIRST);
    expectOn(FIRST, "1 of 1", []);
    expect(texts()).not.toContain(WAIT);
    await sendDismiss();
    expectOn(FIRST, "1 of 1", []);
    expect(texts()).toContain(WAIT);
    await reply("recorded");
    expectOn(FIRST, "1 of 1", []);
    expect(texts()).not.toContain(WAIT);
  });

  it("keep the order and position after a decision is recorded, and do not advance", async () => {
    await open(SECOND);
    await sendDismiss();
    h.findings = h.findings.map((entry) => (entry.id === SECOND ? { ...entry, state: "dismissed" } : entry));
    await reply("recorded");
    expect(texts()).toContain("answer recorded");
    expectOn(SECOND, "2 of 3", ["Previous", "Next"]);
    await press("Next");
    expectOn(LAST, "3 of 3", ["Previous"]);
    await press("Previous");
    expectOn(SECOND, "2 of 3", ["Previous", "Next"]);
    // Opening from the inbox again takes a new list.
    await press("Back to inbox");
    await openRow(LAST);
    expectOn(LAST, "2 of 2", ["Previous"]);
  });

  it("still work on a finding Meute no longer has", async () => {
    await open(FIRST);
    h.findings = h.findings.filter((entry) => entry.id !== SECOND);
    await press("Next");
    expect(texts()).toContain("No such finding");
    expect([position(), moves()]).toEqual(["2 of 3", ["Previous", "Next"]]);
    await press("Next");
    expectOn(LAST, "3 of 3", ["Previous"]);
  });

  it.each([["decision", sendDismiss], ["promotion", sendPromote]])("wait while a %s is sending or can be tried again", async (_name, send) => {
    await open(SECOND);
    expect(texts()).not.toContain(WAIT);
    await send();
    const held = () => {
      expect([position(), moves()]).toEqual(["2 of 3", []]);
      expect(texts()).toContain(WAIT);
      expect(labels()).toContain("Back to inbox");
    };
    held();
    await reply("retry");
    held();
    await press("Try again");
    held();
    await reply("recorded");
    expect(moves()).toEqual(["Previous", "Next"]);
    expect(texts()).not.toContain(WAIT);
  });

  it.each([
    ["decision", ["Dismiss…", "other", "Review"], "Confirm dismiss"], ["promotion", ["Promote to ticket…"], "Confirm promote"],
  ])("a press on Next right after a %s was sent, before the buttons are gone, does not leave it", async (_name, steps, confirm) => {
    await open(SECOND);
    for (const label of steps) await press(label);
    const [send, next, previous] = [handler(confirm), handler("Next"), handler("Previous")];
    await act(async () => { send(); next(); previous(); });
    expect(h.sent).toHaveLength(1);
    expectOn(SECOND, "2 of 3", []);
    expect(texts()).toContain(WAIT);
    await reply("recorded");
    expect(texts()).toContain("answer recorded");
    await press("Next");
    expectOn(LAST, "3 of 3", ["Previous"]);
  });

  describe.each([
    ["decision", ["Dismiss…", "other", "Review"], "Confirm dismiss"], ["promotion", ["Promote to ticket…"], "Confirm promote"],
  ])("two events before one render, for a %s", (_name, steps, confirm) => {
    const ready = async () => { await open(SECOND); for (const label of steps) await press(label); };

    it("Cancel right after Confirm does not cancel what was sent, and the buttons come back with the answer", async () => {
      await ready();
      const [send, cancel] = [handler(confirm), handler("Cancel")];
      await act(async () => { send(); cancel(); });
      expect([h.sent.length, moves(), texts().includes(WAIT)]).toEqual([1, [], true]);
      expect(labels()).not.toContain(steps[0]); // still sending, not back to where a new one can be started
      await reply("recorded");
      expect(moves()).toEqual(["Previous", "Next"]);
    });

    it.each(["Next", "Previous", "Back to inbox"])("%s, then Confirm, leaves and sends nothing", async (leave) => {
      await ready();
      const [go, send] = [handler(leave), handler(confirm)];
      await act(async () => { go(); send(); });
      expect(h.sent).toEqual([]);
      expect(texts()).not.toContain(`body of ${SECOND}`);
      expect(texts()).not.toContain(WAIT);
      if (leave === "Back to inbox") await openRow(SECOND); else await press(leave === "Next" ? "Previous" : "Next");
      expectOn(SECOND, "2 of 3", ["Previous", "Next"]);
      for (const label of steps) await press(label); // nothing was sent, so it can still be done
      await press(confirm);
      expect(h.sent).toHaveLength(1);
    });

    it.each(["Inbox", "Roadmap", "Needs you"])("the section %s, then Confirm, leaves and sends nothing", async (section) => {
      await ready();
      const [chip, send] = [handler(section), handler(confirm)];
      await act(async () => { chip(); send(); });
      expect(h.sent).toEqual([]);
      expect(texts()).not.toContain(`body of ${SECOND}`);
      await press("Finding");
      for (const label of steps) await press(label); // nothing was sent, so it can still be done
      await press(confirm);
      expect(h.sent).toHaveLength(1);
    });

    it("the section it is already in, then Confirm, sends", async () => {
      await ready();
      const [chip, send] = [handler("Finding"), handler(confirm)];
      await act(async () => { chip(); send(); });
      expect(h.sent).toHaveLength(1);
    });

    it("another section and back before one render keeps the finding, and Confirm then sends", async () => {
      await ready();
      const [away, back] = [handler("Repos"), handler("Finding")];
      await act(async () => { away(); back(); });
      await press(confirm);
      expect(h.sent).toHaveLength(1);
    });

    it("Back and then the Finding section, with a request out, keeps the finding and its retry", async () => {
      await ready();
      await press(confirm);
      const [back, finding] = [handler("Back to inbox"), handler("Finding")];
      await act(async () => { back(); finding(); });
      await reply("retry");
      expect([moves(), texts().includes(WAIT)]).toEqual([[], true]);
      await press("Try again");
      expect(h.sent).toHaveLength(2);
      await reply("retry");
      await press("Close and reload");
      expect([moves(), texts().includes(WAIT)]).toEqual([["Previous", "Next"], false]);
    });

    it("Back and then the Finding section, with only the card open, still lets Confirm send", async () => {
      await ready();
      const [back, finding] = [handler("Back to inbox"), handler("Finding")];
      await act(async () => { back(); finding(); });
      await press(confirm);
      expect(h.sent).toHaveLength(1);
    });

    it("Back, the Finding section and the answer, all before one render, do not hold the buttons", async () => {
      await ready();
      const [send, back, finding] = [handler(confirm), handler("Back to inbox"), handler("Finding")];
      await act(async () => {
        send(); back(); finding();
        h.sent.at(-1)!.resolve({ ok: true, observedAt: "", data: { outcome: "stale", replayed: false, unpicked: false, message: "answer stale" } });
      });
      expect(texts()).toContain("answer stale");
      expect(moves()).toEqual(["Previous", "Next"]);
    });

    it("an answer that comes before the sending state was shown does not hold the buttons", async () => {
      await ready();
      const send = handler(confirm);
      await act(async () => {
        send();
        h.sent.at(-1)!.resolve({ ok: true, observedAt: "", data: { outcome: "stale", replayed: false, unpicked: false, message: "answer stale" } });
      });
      expect(texts()).toContain("answer stale");
      expect(moves()).toEqual(["Previous", "Next"]);
    });

    it.each(["retry", "indeterminate"])("Confirm, the answer %s and Cancel, all before one render, keep the answer and the hold", async (outcome) => {
      await ready();
      const [send, cancel] = [handler(confirm), handler("Cancel")];
      await act(async () => {
        send();
        h.sent.at(-1)!.resolve({ ok: true, observedAt: "", data: { outcome, replayed: false, unpicked: false, message: `answer ${outcome}` } });
        await Promise.resolve(); await Promise.resolve();
        cancel();
      });
      expect(texts()).toContain(`answer ${outcome}`);
      expect([moves(), texts().includes(WAIT)]).toEqual([[], true]);
      await press("Close and reload");
      expect([moves(), texts().includes(WAIT)]).toEqual([["Previous", "Next"], false]);
    });

    it("a lost answer before one render stays, whatever else is pressed, and is not sent over", async () => {
      await ready();
      const [send, cancel] = [handler(confirm), handler("Cancel")];
      await act(async () => {
        send();
        h.sent.at(-1)!.reject(new Error("lost"));
        await Promise.resolve(); await Promise.resolve();
        send(); cancel();
      });
      expect(h.sent).toHaveLength(1);
      expect(texts().join("\n")).toMatch(/may or may not have been (written|recorded)/);
      expect([moves(), texts().includes(WAIT)]).toEqual([[], true]);
    });

    it("Try again, its answer and Close and reload, all before one render, keep the new answer", async () => {
      await ready();
      await press(confirm);
      await reply("retry");
      const [again, closeIt] = [handler("Try again"), handler("Close and reload")];
      await act(async () => {
        again();
        h.sent.at(-1)!.resolve({ ok: true, observedAt: "", data: { outcome: "indeterminate", replayed: false, unpicked: false, message: "second answer" } });
        await Promise.resolve(); await Promise.resolve();
        closeIt();
      });
      expect(texts()).toContain("second answer");
      expect([moves(), texts().includes(WAIT)]).toEqual([[], true]);
    });

    it("Cancel and then Confirm before one render closes the card and sends nothing", async () => {
      await ready();
      const [cancel, send] = [handler("Cancel"), handler(confirm)];
      await act(async () => { cancel(); send(); });
      expect([h.sent.length, labels().includes(confirm), moves()]).toEqual([0, false, ["Previous", "Next"]]);
    });

    it("Close and reload right after Try again does not drop the second request", async () => {
      await ready();
      await press(confirm);
      await reply("retry");
      const [again, closeIt] = [handler("Try again"), handler("Close and reload")];
      await act(async () => { again(); closeIt(); });
      expect([h.sent.length, moves()]).toEqual([2, []]);
      await reply("recorded");
      expect(texts()).toContain("answer recorded");
      expect(moves()).toEqual(["Previous", "Next"]);
    });
  });

  it("Cancel and then Review before one render closes the form, and nothing comes back", async () => {
    await open(SECOND);
    await press("Resolve…");
    await act(async () => (nodes("TextInput")[0]!.props["onChangeText"] as (value: string) => void)("fixed it"));
    const [cancel, review] = [handler("Cancel"), handler("Review")];
    await act(async () => { cancel(); review(); });
    expect(labels()).toEqual(expect.arrayContaining(["Dismiss…", "Resolve…"]));
    expect(labels().filter((label) => /^(Confirm|Cancel)/.test(label))).toEqual([]);
  });

  it("the confirm card shows the request it sends, also when the note changed after Review", async () => {
    await open(SECOND);
    await press("Resolve…");
    await act(async () => (nodes("TextInput")[0]!.props["onChangeText"] as (value: string) => void)("fixed it"));
    const [review, note] = [handler("Review"), nodes("TextInput")[0]!.props["onChangeText"] as (value: string) => void];
    await act(async () => { review(); note("something else"); });
    expect(texts()).toEqual(expect.arrayContaining(["Confirm: resolve this finding", `title ${SECOND}`, "Note: fixed it"]));
    await press("Confirm resolve");
    expect(h.sent.map(({ input }) => [input["action"], input["note"]])).toEqual([["resolve", "fixed it"]]);
    await reply("retry");
    expect(texts()).toContain(`title ${SECOND}`);
  });

  it.each([["decision", sendDismiss], ["promotion", sendPromote]])("wait after an indeterminate %s until it is closed", async (_name, send) => {
    await open(SECOND);
    await send();
    await reply("indeterminate");
    expect(moves()).toEqual([]);
    expect(texts()).toContain(WAIT);
    await press("Close and reload");
    expect(moves()).toEqual(["Previous", "Next"]);
    expect(texts()).not.toContain(WAIT);
  });

  it.each([["decision", sendDismiss], ["promotion", sendPromote]])("do not wait after a %s that was refused as out of date", async (_name, send) => {
    await open(SECOND);
    await send();
    await reply("stale");
    expect(moves()).toEqual(["Previous", "Next"]);
  });

  it("Promote goes away with the decision that was recorded", async () => {
    await open(SECOND);
    await sendDismiss();
    expect(labels()).toContain("Promote to ticket…");
    h.findings = h.findings.map((entry) => (entry.id === SECOND ? { ...entry, state: "dismissed" } : entry));
    await reply("recorded");
    expect(texts()).toContain("answer recorded");
    expect(labels()).not.toContain("Promote to ticket…");
    expect(moves()).toEqual(["Previous", "Next"]);
  });

  it("an open promotion card goes away too, but one that was sent keeps its answer and its hold", async () => {
    const decide = async () => {
      await sendDismiss();
      h.findings = h.findings.map((entry) => (entry.id === SECOND ? { ...entry, state: "dismissed" } : entry));
      await reply("recorded");
    };
    await open(SECOND);
    await press("Promote to ticket…");
    await decide();
    expect(labels()).not.toContain("Confirm promote");
    h.findings = h.findings.map((entry) => ({ ...entry, state: "new" }));
    await press("Back to inbox");
    await openRow(SECOND);
    await sendPromote();
    await reply("retry");
    await decide();
    expect(labels()).toContain("Try again");
    expect([moves(), texts().includes(WAIT)]).toEqual([[], true]);
  });

  it("a finding Meute settled another way says how, and offers Dismiss and Resolve but not Promote", async () => {
    h.findings = [{ ...mk(FIRST, "HIGH", "new"), inherited: "dismissed" }, { ...mk(SECOND, "HIGH", "new"), verdict: "superseded" }];
    await act(async () => { root = TestRenderer.create(createElement(FleetScreen, { theme, layout: { compact: true } } as never)); });
    await press("Inbox");
    await openRow(FIRST);
    expect(texts()).toContain("State: dismissed (seen before)");
    expect(labels()).toEqual(expect.arrayContaining(["Dismiss…", "Resolve…"]));
    expect(labels()).not.toContain("Promote to ticket…");
    await press("Next");
    expect(texts()).toContain("State: superseded");
    await sendDismiss();
    expect(h.sent).toHaveLength(1);
  });

  it("wait until both a decision and a promotion are answered", async () => {
    await open(SECOND);
    await sendDismiss();
    await sendPromote();
    expect(h.sent).toHaveLength(2);
    const answer = (index: number) => act(async () =>
      h.sent[index]!.resolve({ ok: true, observedAt: "", data: { outcome: "stale", replayed: false, unpicked: false, message: "answer stale" } }));
    await answer(0);
    expect([moves(), texts().includes(WAIT)]).toEqual([[], true]);
    await answer(1);
    expect([moves(), texts().includes(WAIT)]).toEqual([["Previous", "Next"], false]);
  });

  it("Back to inbox still works while a decision is unanswered, and the next finding opened is not held", async () => {
    await open(SECOND);
    await sendDismiss();
    await press("Back to inbox");
    await openRow(FIRST);
    expectOn(FIRST, "1 of 3", ["Next"]);
  });

  it("an open form does not block moving on, and does not carry over", async () => {
    await open(FIRST);
    await press("Dismiss…");
    await press("other");
    await act(async () => (nodes("TextInput")[0]!.props["onChangeText"] as (v: string) => void)("only for the first"));
    await press("Next");
    expectOn(SECOND, "2 of 3", ["Previous", "Next"]);
    expect(nodes("TextInput")).toEqual([]);
    await press("Dismiss…");
    expect(nodes("TextInput")[0]!.props["value"]).toBe("");
    expect(labels()).not.toContain("Review"); // no reason chosen here yet
    await press("Previous");
    expect(nodes("TextInput")).toEqual([]);
    expect(h.sent).toEqual([]);
  });
});
