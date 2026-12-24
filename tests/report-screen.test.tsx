// "Read the whole report" on the finding screen: one page per press, plain text, and honest when the file changes.
import { createElement, type ReactNode } from "react";
import TestRenderer, { act, type Renderer, type TestInstance } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Input = { id: string; page: number };
const h = vi.hoisted(() => ({
  os: "web",
  truncated: false,
  asked: [] as number[],
  answer: (_input: { id: string; page: number }): unknown => undefined,
}));
vi.mock("react-native", () => {
  const element = (name: string) => (props: { children?: ReactNode }) => createElement(name, props, props.children);
  return {
    Platform: { get OS() { return h.os; } },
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
  useRpc: (contract: { name: string }) => async (input: Input) => {
    if (contract.name === "fleet.report.get") {
      h.asked.push(input.page);
      return h.answer(input);
    }
    const data = contract.name === "fleet.finding.get"
      ? { ...finding, excerpt: "the excerpt", truncated: h.truncated }
      : { findings: [finding], skipped: 0, decisions: false, promote: false };
    return { ok: true, observedAt: new Date().toISOString(), data };
  },
}));

import { FindingDetail } from "../client/finding-detail";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const theme = { colors: {} } as never;
const OPEN = "Read the whole report";
const CHANGED = "The report changed while you were reading";

let root: Renderer | undefined;
const nodes = (type: string) => root!.root.findAll((n: TestInstance) => n.type === type);
const texts = () => nodes("Text").map((n) => [n.props["children"]].flat().join(""));
const has = (part: string) => texts().some((text) => text.includes(part));
const READER = [OPEN, "Previous page", "Next page", "Close report"];
const offered = () => nodes("Pressable").map((n) => String(n.props["accessibilityLabel"])).filter((label) => READER.includes(label));
const press = async (label: string) => {
  const node = nodes("Pressable").find((n) => n.props["accessibilityLabel"] === label);
  expect(node, label).toBeDefined();
  await act(async () => (node!.props["onPress"] as () => void)());
};
const ok = (page: number, pages: number, digest: string, text = `${digest} page ${page}`) =>
  ({ ok: true, observedAt: "", data: { text, page, pages, digest } });
const failed = (code: string, message: string) => ({ ok: false, observedAt: "", error: { code, message } });
const report = (digest: string, pages = 3) => ({ page }: Input) =>
  page <= pages ? ok(page, pages, digest) : failed("not_found", "The report has no such page");

beforeEach(async () => {
  h.os = "web";
  h.truncated = false;
  h.asked = [];
  h.answer = report("one");
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  vi.useRealTimers();
});
const mount = async () => {
  await act(async () => { root = TestRenderer.create(<FindingDetail theme={theme} compact id="a/b#1" onBack={() => undefined} />); });
};

describe("Read the whole report", () => {
  it("reads nothing until pressed, then one page per press, and closes", async () => {
    await mount();
    expect([h.asked, offered()]).toEqual([[], [OPEN]]);
    await press(OPEN);
    expect([h.asked, offered(), has("one page 1"), has("Page 1 of 3")]).toEqual([[1], ["Next page", "Close report"], true, true]);
    expect(texts().indexOf("one page 1")).toBeGreaterThan(texts().indexOf("the excerpt"));
    await press("Next page");
    expect([h.asked, offered(), has("Page 2 of 3")]).toEqual([[1, 2], ["Previous page", "Next page", "Close report"], true]);
    await press("Next page");
    expect([offered(), has("one page 3"), has("one page 2")]).toEqual([["Previous page", "Close report"], true, false]);
    await press("Previous page");
    expect([h.asked, has("one page 2")]).toEqual([[1, 2, 3, 2], true]);
    await press("Close report");
    expect([offered(), has("one page"), has("the excerpt")]).toEqual([[OPEN], false, true]);
  });

  it("does not poll", async () => {
    vi.useFakeTimers();
    await mount();
    await press(OPEN);
    await act(async () => { vi.advanceTimersByTime(60 * 60_000); });
    expect(h.asked).toEqual([1]);
  });

  it("points a truncated excerpt to the button", async () => {
    h.truncated = true;
    await mount();
    expect(has(`Excerpt truncated. Press "${OPEN}"`)).toBe(true);
    expect(has("on the Meute host")).toBe(false);
  });

  it("says so and goes back to page 1 when the report changed between pages", async () => {
    await mount();
    await press(OPEN);
    await press("Next page");
    h.answer = report("two");
    await press("Next page");
    expect([h.asked, has(CHANGED), has("two page 1"), has("Page 1 of 3")]).toEqual([[1, 2, 3, 1], true, true, true]);
    await press("Next page");
    expect([has(CHANGED), has("two page 2")]).toEqual([false, true]);
  });

  it("does the same when the changed report no longer has that page", async () => {
    await mount();
    await press(OPEN);
    h.answer = report("two", 1);
    await press("Next page");
    expect([has(CHANGED), has("two page 1"), has("Page 1 of 1")]).toEqual([true, true, true]);
  });

  it("does not say the report changed when the file is gone", async () => {
    await mount();
    await press(OPEN);
    await press("Next page");
    h.answer = () => failed("not_found", "File not found");
    await press("Next page");
    expect([h.asked, has(CHANGED), has("Page 3 could not be read: File not found"), has("one page 2")]).toEqual([[1, 2, 3, 1], false, true, true]);
    await press("Previous page");
    expect([h.asked, has(CHANGED), has("Page 1 could not be read: File not found"), has("one page 2")]).toEqual([[1, 2, 3, 1, 1], false, true, true]);
  });

  it("keeps the page when page 1 shows that the report did not change", async () => {
    await mount();
    await press(OPEN);
    await press("Next page");
    h.answer = ({ page }) => page === 1 ? ok(1, 3, "one") : failed("not_found", "File not found");
    await press("Next page");
    expect([has(CHANGED), has("Page 3 could not be read: File not found"), has("one page 2")]).toEqual([false, true, true]);
  });

  it("still says so when the digest differed and page 1 then fails", async () => {
    await mount();
    await press(OPEN);
    h.answer = ({ page }) => page === 1 ? failed("not_found", "File not found") : ok(page, 3, "two");
    await press("Next page");
    expect([has(CHANGED), has("Page 1 could not be read: File not found"), has("one page 1")]).toEqual([true, true, true]);
  });

  it("does not ask for page 1 twice when that is the page that changed", async () => {
    await mount();
    await press(OPEN);
    await press("Next page");
    h.answer = report("two");
    await press("Previous page");
    expect([h.asked, has(CHANGED), has("two page 1")]).toEqual([[1, 2, 1], true, true]);
  });

  it("keeps the page on screen when the next one fails, and can be tried again", async () => {
    await mount();
    await press(OPEN);
    h.answer = () => failed("unavailable", "File is not readable");
    await press("Next page");
    expect([has("Page 2 could not be read: File is not readable"), has("one page 1"), has(CHANGED)]).toEqual([true, true, false]);
    h.answer = () => { throw new Error("boom"); };
    await press("Next page");
    expect([has("Page 2 could not be read"), has("one page 1")]).toEqual([true, true]);
    h.answer = report("one");
    await press("Next page");
    expect([has("could not be read"), has("one page 2")]).toEqual([false, true]);
  });

  it("Reload reads the open page again, says when the report changed, and reads nothing for a closed one", async () => {
    await mount();
    await press("Reload");
    expect(h.asked).toEqual([]);
    await press(OPEN);
    await press("Next page");
    await press("Reload");
    expect([h.asked, has(CHANGED), has("one page 2")]).toEqual([[1, 2, 2], false, true]);
    h.answer = report("two");
    await press("Reload");
    expect([h.asked, has(CHANGED), has("two page 1")]).toEqual([[1, 2, 2, 2, 1], true, true]);
    await press("Close report");
    await press("Reload");
    expect([h.asked.length, offered()]).toEqual([5, [OPEN]]);
  });

  it("Reload reads the first page again after it could not be read", async () => {
    h.answer = () => failed("unavailable", "File is not readable");
    await mount();
    await press(OPEN);
    await press("Reload");
    expect([h.asked, has("could not be read")]).toEqual([[1, 1], true]);
    h.answer = report("one");
    await press("Reload");
    expect([h.asked, has("could not be read"), has("one page 1")]).toEqual([[1, 1, 1], false, true]);
  });

  it("Reload drops an answer still on its way: it may be older", async () => {
    await mount();
    let resolve: (value: unknown) => void = () => undefined;
    h.answer = () => new Promise((done) => { resolve = done; });
    await press(OPEN);
    const old = resolve;
    h.answer = report("two");
    await press("Reload");
    await act(async () => old(ok(1, 3, "one")));
    expect([h.asked, has("two page 1"), has("one page 1"), has("Loading")]).toEqual([[1, 1], true, false, false]);
  });

  it("offers the button again when the first page fails", async () => {
    h.answer = () => failed("too_large", "File is too large");
    await mount();
    await press(OPEN);
    expect([has("Page 1 could not be read: File is too large"), offered()]).toEqual([true, [OPEN]]);
  });

  it("sends one request for two quick presses, and drops an answer that comes after Close", async () => {
    await mount();
    await press(OPEN);
    let resolve: (value: unknown) => void = () => undefined;
    h.answer = () => new Promise((done) => { resolve = done; });
    const next = nodes("Pressable").find((n) => n.props["accessibilityLabel"] === "Next page")!.props["onPress"] as () => void;
    await act(async () => { next(); next(); });
    expect(h.asked).toEqual([1, 2]);
    await press("Close report");
    await act(async () => resolve(ok(2, 3, "one")));
    expect([offered(), has("one page")]).toEqual([[OPEN], false]);
  });

  it.each([["ios", "Menlo"], ["web", "monospace"]])("shows markup as literal, selectable text in a font %s ships", async (os, font) => {
    h.os = os;
    const text = "<script>alert(1)</script> [link](https://example.com) # not a heading";
    h.answer = () => ok(1, 1, "one", text);
    await mount();
    await press(OPEN);
    const shown = nodes("Text").find((n) => n.props["children"] === text);
    expect(shown?.props).toMatchObject({ selectable: true, style: { fontFamily: font } });
    expect(shown?.props["onPress"]).toBeUndefined();
  });
});
