// Screen-level checks with react-test-renderer. react-native and the Paseo UI kit are replaced by
// plain host elements, so this proves the component logic, not real native rendering.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement, useEffect, type ReactNode } from "react";
import TestRenderer, { act, type Renderer, type TestInstance } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Envelope, HealthData, ReadinessData } from "../shared/contracts";

const host = vi.hoisted(() => ({
  os: "web",
  inputMounts: 0,
  pending: [] as Array<{ name: string; input: unknown; resolve(answer: unknown): void; reject(error: Error): void }>,
}));
vi.mock("react-native", () => {
  const element = (name: string) => (props: { children?: ReactNode }) => createElement(name, props, props.children);
  return {
    Platform: { get OS() { return host.os; } },
    AppState: { currentState: "active", addEventListener: () => ({ remove: () => undefined }) },
    Text: element("Text"), View: element("View"), Pressable: element("Pressable"),
    TextInput: (props: object) => {
      useEffect(() => { host.inputMounts += 1; }, []); // a remounted input would lose the focus
      return createElement("TextInput", props);
    },
  };
});
vi.mock("@getpaseo/plugin/client/ui", () => ({
  ScrollView: (props: { children?: ReactNode }) => createElement("ScrollView", null, props.children),
  FlatList: (props: { data: unknown[]; renderItem(info: { item: unknown }): ReactNode; ListHeaderComponent?: ReactNode; ListEmptyComponent?: ReactNode }) =>
    createElement("FlatList", null, props.ListHeaderComponent, ...props.data.map((item) => props.renderItem({ item })),
      props.data.length === 0 ? props.ListEmptyComponent : null),
}));
vi.mock("@getpaseo/plugin/client", () => ({
  useRpc: (contract: { name: string }) => (input: unknown) =>
    new Promise((resolve, reject) => host.pending.push({ name: contract.name, input, resolve, reject })),
}));

import { FleetScreen } from "../client/fleet-screen";
import { Inbox } from "../client/inbox";
import { repoSelection } from "../client/repo-selection";
import { Readiness } from "../client/readiness";
import { HealthAndRun } from "../client/run";
import { DEFAULT_INBOX_FILTERS } from "../client/viewmodel";
import { parsePlanQueue } from "../server/parsers";
import { FIXTURES } from "./helpers";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const theme = {
  colors: {
    statusSuccess: "SUCCESS", statusWarning: "WARNING", statusDanger: "DANGER", foreground: "FG", foregroundMuted: "MUTED",
    surface1: "S1", border: "B", accent: "A", accentForeground: "AF",
  },
} as never;
const inboxProps = { theme, compact: true, filters: DEFAULT_INBOX_FILTERS, onFilters: () => undefined, onSelect: () => undefined };
const READY: ReadinessData = { verdict: "ready", exitCode: 0, version: 1, checks: [{ check: "a", status: "passed", reason: "ok" }] };
const ok = <D,>(data: D): Envelope<D> => ({ ok: true, observedAt: new Date().toISOString(), data });

let root: Renderer | undefined;
const texts = (r: Renderer) =>
  r.root.findAll((node: TestInstance) => node.type === "Text").map((node) => ({
    text: [node.props["children"]].flat().join(""),
    color: (node.props["style"] as { color?: string } | undefined)?.color,
  }));
const answer = async (name: string, value: unknown) => {
  const index = host.pending.findIndex((entry) => entry.name === name);
  const [entry] = host.pending.splice(index, 1);
  await act(async () => entry!.resolve(value));
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 10, 25, 9, 0));
  host.pending = [];
  host.os = "web";
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  vi.useRealTimers();
});

describe("Readiness screen", () => {
  it("identifies the repo and plan slice of a pending verdict", async () => {
    await act(async () => { root = TestRenderer.create(<Readiness theme={theme} compact />); });
    await answer("fleet.readiness.get", ok<ReadinessData>({
      verdict: "pending", exitCode: 1, version: 1,
      scope: { repo: "sample", slice_id: "desktop-check", intent_ref: "/local/file" },
      checks: [{ check: "assessment", status: "pending", reason: "assessment_not_affirmed" }],
    }));
    const shown = texts(root!).map(({ text }) => text);
    expect(shown).toContain("NOT READY: pending");
    expect(shown).toContain("Repo: sample");
    expect(shown).toContain("Plan slice: desktop-check");
    expect(shown.join("\n")).not.toContain("/local/file");
    await act(async () => { vi.advanceTimersByTime(60_000); });
    await answer("fleet.readiness.get", {
      ok: false, observedAt: new Date().toISOString(),
      error: { code: "not_configured", message: "Set the readiness paths" },
    });
    const unavailable = texts(root!).map(({ text }) => text);
    expect(unavailable).toContain("NOT CONFIGURED: treat as NOT READY");
    expect(unavailable).not.toContain("Repo: sample");
    expect(unavailable).not.toContain("Plan slice: desktop-check");
  });

  it("shows READY in the success colour with 'as of', then drops the colour when the answer ages", async () => {
    await act(async () => { root = TestRenderer.create(<Readiness theme={theme} compact />); });
    await answer("fleet.readiness.get", ok(READY));
    expect(texts(root!)).toContainEqual({ text: "READY", color: "SUCCESS" });
    expect(texts(root!).some((entry) => entry.text === "as of 09:00")).toBe(true);
    await act(async () => { vi.advanceTimersByTime(60_000); }); // next poll starts and hangs
    await act(async () => { vi.advanceTimersByTime(60_001); });
    const shown = texts(root!);
    expect(shown.some((entry) => entry.color === "SUCCESS")).toBe(false);
    expect(shown.some((entry) => /treat as NOT READY/.test(entry.text))).toBe(true);
    expect(shown.some((entry) => /^Stale: last answer as of 09:00/.test(entry.text))).toBe(true);
  });

  it("zero checks never renders READY", async () => {
    await act(async () => { root = TestRenderer.create(<Readiness theme={theme} compact />); });
    await answer("fleet.readiness.get", ok({ ...READY, checks: [] }));
    const shown = texts(root!);
    expect(shown.some((entry) => entry.text === "READY" || /All 0/.test(entry.text))).toBe(false);
  });
});

describe("Health card", () => {
  it("healthy loses its success colour once stale", async () => {
    await act(async () => { root = TestRenderer.create(<HealthAndRun theme={theme} compact />); });
    await answer("fleet.health.get", ok<HealthData>({ state: "healthy", problems: [] }));
    expect(texts(root!)).toContainEqual({ text: "Healthy", color: "SUCCESS" });
    await act(async () => { vi.advanceTimersByTime(120_001); });
    const shown = texts(root!);
    expect(shown.some((entry) => entry.text === "Healthy")).toBe(false);
    expect(shown).toContainEqual({ text: "Last answer Healthy, not current: treat as unhealthy", color: "MUTED" });
  });

  it("says the answer is the last one after a failed poll", async () => {
    await act(async () => { root = TestRenderer.create(<HealthAndRun theme={theme} compact />); });
    await answer("fleet.health.get", ok<HealthData>({ state: "unhealthy", problems: ["timer never fired"] }));
    expect(texts(root!)).toContainEqual({ text: "Unhealthy", color: "DANGER" });
    await act(async () => { vi.advanceTimersByTime(60_000); });
    await answer("fleet.health.get", { ok: false, observedAt: "", error: { code: "unavailable", message: "x" } });
    const shown = texts(root!);
    expect(shown).toContainEqual({ text: "Last answer Unhealthy, not current", color: "MUTED" });
    expect(shown.some((entry) => entry.text === "timer never fired")).toBe(true);
  });
});

describe("Run card", () => {
  it("'No run holds the lock' loses its success colour once stale", async () => {
    await act(async () => { root = TestRenderer.create(<HealthAndRun theme={theme} compact />); });
    await answer("fleet.run.status", ok({
      lock: { ok: true, data: { state: "none" } },
      log: { ok: true, data: { size: 0, partial: false, entries: [] } },
      queue: { ok: true, data: { present: false, size: 0, names: [], unreadable: 0, attempted: 0 } },
    }));
    expect(texts(root!)).toContainEqual({ text: "No run holds the lock", color: "SUCCESS" });
    await act(async () => { vi.advanceTimersByTime(10_000); }); // next poll hangs
    await act(async () => { vi.advanceTimersByTime(10_001); });
    expect(texts(root!).find((entry) => entry.text === "No run holds the lock")?.color).toBe("MUTED");
  });

  describe("staged plan queue", () => {
    const fixture = parsePlanQueue(readFileSync(join(FIXTURES, "meute-root/state/plan-queue.json"), "utf8"), new Set());
    const show = async (queue: object) => {
      await act(async () => { root = TestRenderer.create(<HealthAndRun theme={theme} compact />); });
      await answer("fleet.run.status", ok({
        lock: { ok: true, data: { state: "none" } }, log: { ok: true, data: { size: 0, partial: false, entries: [] } }, queue,
      }));
    };
    const dimmed = (text: string) => root!.root.findAll((n: TestInstance) =>
      n.type === "View" && (n.props["style"] as { opacity?: number } | undefined)?.opacity === 0.5
      && n.findAll((child: TestInstance) => child.type === "Text" && [child.props["children"]].flat().join("") === text).length > 0).length > 0;

    it("lists the names under the count, one per line in muted text, and dims them once stale", async () => {
      await show(fixture);
      const shown = texts(root!);
      const at = shown.findIndex(({ text }) => text === "2 queued");
      expect(shown.slice(at, at + 3)).toEqual([
        { text: "2 queued", color: "WARNING" }, { text: "sample/audit", color: "MUTED" }, { text: "other/docs", color: "MUTED" },
      ]);
      expect(shown.some(({ text }) => /^and \d+ more$/.test(text))).toBe(false);
      expect(dimmed("sample/audit")).toBe(false);
      await act(async () => { vi.advanceTimersByTime(10_000); }); // next poll hangs
      await act(async () => { vi.advanceTimersByTime(10_001); });
      expect(dimmed("sample/audit")).toBe(true);
    });

    it("says how many more there are after the names", async () => {
      await show({ ok: true, data: { present: true, size: 6, names: ["a/b"], unreadable: 2, attempted: 0 } });
      const shown = texts(root!);
      const at = shown.findIndex(({ text }) => text === "a/b");
      expect(shown[at + 1]).toEqual({ text: "and 3 more", color: "MUTED" });
    });

    it("shows no names when the queue could not be read", async () => {
      await show({ ok: false, error: { code: "malformed", message: "bad" } });
      const shown = texts(root!).map(({ text }) => text);
      expect(shown).toContain("Queue unavailable: bad");
      expect(shown.filter((text) => /sample\/audit|other\/docs|^and \d+ more$/.test(text))).toEqual([]);
    });
  });

  describe("Latest and Not ok", () => {
    const status = (log: object) => ok({
      lock: { ok: true, data: { state: "none" } }, log, queue: { ok: true, data: { present: false, size: 0, names: [], unreadable: 0, attempted: 0 } },
    });
    const entry = (fields: object) => ({ time: "2026-11-25T08:00:00Z", fields });
    // Oldest first, as the server sends them: the failure is older than the newest 20.
    const entries = [entry({ status: "error", repo: "broken", stage: "preflight" }), ...Array.from({ length: 24 }, () => entry({ status: "ok", repo: "fine" }))];
    const chip = (label: string) => root!.root.findAll((n: TestInstance) => n.type === "Pressable" && n.props["accessibilityLabel"] === label)[0];
    const selected = () => ["Latest", "Not ok", "By task"].map((label) => (chip(label)?.props["accessibilityState"] as { selected?: boolean } | undefined)?.selected);
    const lines = () => texts(root!).filter(({ text }) => /(ok fine|error broken)/.test(text));
    const mount = async () => { await act(async () => { root = TestRenderer.create(<HealthAndRun theme={theme} compact />); }); };

    it("asks for 100 lines, shows the newest 20, and lists an older failure under Not ok", async () => {
      await mount();
      expect(host.pending.find(({ name }) => name === "fleet.run.status")?.input).toEqual({ lines: 100 });
      await answer("fleet.run.status", status({ ok: true, data: { size: 1, partial: false, entries } }));
      const count = "1 of the last 25 runs logged was not ok";
      expect(selected()).toEqual([true, false, false]);
      expect(lines()).toHaveLength(20);
      expect(lines().some(({ text }) => text.includes("broken"))).toBe(false);
      expect(texts(root!).map(({ text }) => text)).toContain(count);

      await act(async () => (chip("Not ok")!.props["onPress"] as () => void)());
      expect(selected()).toEqual([false, true, false]);
      expect(lines()).toEqual([{ text: expect.stringMatching(/error broken stage: preflight$/), color: "DANGER" }]);
      expect(texts(root!).map(({ text }) => text)).toContain(count);

      await act(async () => { vi.advanceTimersByTime(10_000); }); // next poll hangs
      await act(async () => { vi.advanceTimersByTime(10_001); });
      expect(lines().map(({ color }) => color)).toEqual(["MUTED"]);
    });

    it("By task shows one line per task with its colour, and a stale answer has none", async () => {
      await mount();
      await answer("fleet.run.status", status({ ok: true, data: { size: 1, partial: false, entries } }));
      await act(async () => (chip("By task")!.props["onPress"] as () => void)());
      expect(selected()).toEqual([false, false, true]);
      const grouped = () => texts(root!).filter(({ text }) => /^(broken|fine): /.test(text));
      expect(grouped()).toEqual([
        { text: expect.stringMatching(/^broken: last error .*, 0 of 1 ok$/), color: "DANGER" },
        { text: expect.stringMatching(/^fine: last ok .*, 24 of 24 ok$/), color: "SUCCESS" },
      ]);
      expect(lines()).toEqual([]);
      expect(texts(root!).map(({ text }) => text)).toContain("1 of the last 25 runs logged was not ok");

      await act(async () => { vi.advanceTimersByTime(10_000); }); // next poll hangs
      await act(async () => { vi.advanceTimersByTime(10_001); });
      expect(grouped().map(({ color }) => color)).toEqual(["MUTED", "MUTED"]);
    });

    it.each([
      ["a whole log", false, true, "No run that was not ok in the last 0 log lines"],
      ["a partial read", true, false, "No run that was not ok in the last 0 log lines, older runs are not shown"],
    ])("without entries, says no runs were logged only for a whole log: %s", async (_name, partial, says, summary) => {
      await mount();
      await answer("fleet.run.status", status({ ok: true, data: { size: partial ? 999_999 : 0, partial, entries: [] } }));
      const shown = texts(root!).map(({ text }) => text);
      expect(shown.includes("No runs logged")).toBe(says);
      expect(shown).toContain(summary);
    });

    it("a log that could not be read shows its message and no count", async () => {
      await mount();
      await answer("fleet.run.status", status({ ok: false, error: { code: "unsafe_path", message: "bad" } }));
      const shown = texts(root!).map(({ text }) => text);
      expect(shown).toContain("Log unavailable: bad");
      expect(chip("By task")).toBeUndefined();
      expect(shown.filter((text) => /: last |only skipped runs|No repo named/.test(text))).toEqual([]);
      expect(shown.filter((text) => /not ok in|runs? logged/i.test(text))).toEqual([]);
    });
  });
});

describe("Run card log font", () => {
  it.each([["ios", "Menlo"], ["android", "monospace"], ["web", "monospace"]])("uses a font %s ships", async (os, font) => {
    host.os = os;
    await act(async () => { root = TestRenderer.create(<HealthAndRun theme={theme} compact />); });
    await answer("fleet.run.status", ok({
      lock: { ok: true, data: { state: "none" } },
      log: { ok: true, data: { size: 1, partial: false, entries: [{ time: "2026-11-25T08:00:00Z", fields: { status: "ok", repo: "sample" } }] } },
      queue: { ok: true, data: { present: false, size: 0, names: [] } },
    }));
    const line = root!.root.findAll((n: TestInstance) =>
      n.type === "Text" && [n.props["children"]].flat().join("").includes("ok sample"))[0];
    expect(line?.props["style"]).toMatchObject({ fontFamily: font });
  });
});

describe("Inbox screen (re-review 07 paseo N12)", () => {
  const finding = { id: "sample/r#1", report: "r", n: 1, repo: "sample", severity: "HIGH", title: "Bad thing", location: "", state: "dismissed", inherited: "", verdict: "" };

  it("keeps the alert banner outside the scrolling list, and rows announce state and staleness", async () => {
    await act(async () => { root = TestRenderer.create(createElement(Inbox, inboxProps)); });
    await answer("fleet.findings.list", ok({ findings: [finding], skipped: 0 }));
    const row = () => root!.root.findAll((n: TestInstance) => n.type === "Pressable" && String(n.props["accessibilityLabel"]).includes("sample/r#1"))[0];
    expect(row()?.props["accessibilityLabel"]).toBe("HIGH sample/r#1: Bad thing, dismissed");
    expect(row()?.props["style"]).toMatchObject({ opacity: 1 });
    await act(async () => { vi.advanceTimersByTime(30_000 * 2 + 1_000); }); // the next poll hangs: the answer ages
    const banner = root!.root.findAll((n: TestInstance) => n.type === "View" && n.props["accessibilityRole"] === "alert");
    expect(banner.length).toBe(1);
    // C1: announced when it appears (Android TalkBack needs a live region; iOS reads role alert).
    expect(banner[0]!.props["accessibilityLiveRegion"]).toBe("polite");
    // U6: stale rows are dimmed.
    expect(row()?.props["style"]).toMatchObject({ opacity: 0.5 });
    const list = root!.root.findAll((n: TestInstance) => n.type === "FlatList")[0]!;
    expect(list.findAll((n: TestInstance) => n.props["accessibilityRole"] === "alert")).toEqual([]);
    expect(row()?.props["accessibilityLabel"]).toBe("HIGH sample/r#1: Bad thing, dismissed, not current");
  });

  const PR = "https://github.com/acme/sample/pull/7";
  const shownRow = async (fields: object) => {
    await act(async () => { root = TestRenderer.create(createElement(Inbox, inboxProps)); });
    await answer("fleet.findings.list", ok({ findings: [{ ...finding, ...fields }], skipped: 0 }));
    const row = root!.root.findAll((n: TestInstance) => n.type === "Pressable" && String(n.props["accessibilityLabel"]).includes("sample/r#1"))[0]!;
    const lines = row.findAll((n: TestInstance) => n.type === "Text");
    return { row, lines, shown: lines.map((n) => [n.props["children"]].flat().join("")) };
  };

  it("a row shows the location, the verdict and the pull request as plain text", async () => {
    const { row, lines, shown } = await shownRow({ location: "src/db.py:42", verdict: "approve", pr: PR });
    expect(shown).toEqual(["sample/r#1", "Bad thing", "src/db.py:42", "HIGH", "dismissed", "verdict: approve", PR]);
    expect(lines[2]!.props).toMatchObject({ numberOfLines: 1, style: { color: "MUTED" } });
    expect(lines[5]!.props["style"]).toMatchObject({ color: "MUTED" });
    expect(row.props["accessibilityLabel"]).toBe("HIGH sample/r#1: Bad thing, dismissed, at src/db.py:42");
  });

  it.each([
    [{ state: "new", inherited: "dismissed" }, ["dismissed (seen before)"]], [{ state: "new", verdict: "superseded" }, ["superseded"]],
    [{ state: "new", verdict: "changed" }, ["new", "verdict: changed"]],
  ])("a row says why Meute settled a finding that is still new: %j", async (fields, badges) => {
    const { row, shown } = await shownRow(fields);
    expect(shown).toEqual(["sample/r#1", "Bad thing", "HIGH", ...badges]);
    expect(row.props["accessibilityLabel"]).toBe(`HIGH sample/r#1: Bad thing, ${badges[0]}`);
  });

  it("a row with empty fields adds no text, and its label is unchanged", async () => {
    const { row, shown } = await shownRow({ location: "", verdict: "", pr: "" });
    expect(shown).toEqual(["sample/r#1", "Bad thing", "HIGH", "dismissed"]);
    expect(row.props["accessibilityLabel"]).toBe("HIGH sample/r#1: Bad thing, dismissed");
  });

  it.each([
    `${PR}/files`, `${PR}?x=1`, `${PR}#c`, ` ${PR}`, "https://github.com/acme/sample/issues/7", "https://evil.example/acme/sample/pull/7",
    "http://github.com/acme/sample/pull/7", "javascript:alert(1)", "#7",
  ])("a row shows nothing for a pr that is not exactly a GitHub pull request: %j", async (pr) => {
    expect((await shownRow({ pr })).shown).toEqual(["sample/r#1", "Bad thing", "HIGH", "dismissed"]);
  });
});

describe("Inbox repo picker", () => {
  const mk = (repo: string, n: number) => ({ id: `${repo}/r#${n}`, report: "r", n, repo, severity: "HIGH", title: `T ${repo}`, location: "", state: "new", inherited: "", verdict: "" });
  const findings = [mk("alpha", 1), mk("beta", 1), mk("gamma", 1)];
  const rows = () => root!.root.findAll((n: TestInstance) => n.type === "Pressable" && /#\d+:/.test(String(n.props["accessibilityLabel"])));
  const chip = (label: string) => root!.root.findAll((n: TestInstance) => n.type === "Pressable" && n.props["accessibilityLabel"] === label)[0]!;
  const press = (label: string) => act(async () => (chip(label).props["onPress"] as () => void)());
  const mount = async () => {
    await act(async () => { root = TestRenderer.create(createElement(Inbox, inboxProps)); });
    await answer("fleet.findings.list", ok({ findings, skipped: 0 }));
  };

  it("defaults to all repos, filters to the chosen repos, and remembers the choice across remounts", async () => {
    await mount();
    expect(rows()).toHaveLength(3);
    expect(chip("All repos").props["accessibilityState"]).toMatchObject({ selected: true });
    await press("alpha");
    await press("gamma");
    expect(rows().map((r) => r.props["accessibilityLabel"] as string).every((l) => !l.includes("beta"))).toBe(true);
    expect(rows()).toHaveLength(2);
    await act(async () => root!.unmount());
    await mount();
    expect(rows()).toHaveLength(2);
    await press("All repos");
    expect(rows()).toHaveLength(3);
  });

  it("keeps a remembered repo that is temporarily absent when another chip is toggled", async () => {
    repoSelection.set(["alpha", "delta"]); // delta has no findings right now
    await mount();
    await press("gamma");
    expect(repoSelection.get()).toEqual(["alpha", "delta", "gamma"]);
    await press("alpha");
    expect(repoSelection.get()).toEqual(["delta", "gamma"]);
    repoSelection.set([]);
  });
});

describe("Inbox filters on the Fleet screen", () => {
  const mk = (repo: string, n: number, severity: string, state: string) =>
    ({ id: `${repo}/r#${n}`, report: "r", n, repo, severity, title: `T${n}`, location: "", state, inherited: "", verdict: "" });
  const findings = [
    mk("alpha", 1, "HIGH", "new"), mk("beta", 2, "HIGH", "new"),
    mk("alpha", 3, "LOW", "new"), mk("beta", 4, "HIGH", "dismissed"),
  ];
  const buttons = (r: Renderer) => r.root.findAll((n: TestInstance) => n.type === "Pressable");
  const button = (r: Renderer, label: string) => buttons(r).find((n) => n.props["accessibilityLabel"] === label);
  const press = async (r: Renderer, label: string) => {
    const node = button(r, label);
    expect(node, label).toBeDefined();
    await act(async () => (node!.props["onPress"] as () => void)());
  };
  const selected = (r: Renderer, label: string) =>
    (button(r, label)?.props["accessibilityState"] as { selected: boolean } | undefined)?.selected;
  const rows = (r: Renderer) =>
    buttons(r).map((n) => String(n.props["accessibilityLabel"])).filter((label) => /#\d+:/.test(label));
  const list = (data: object[] = findings) => answer("fleet.findings.list", ok({ findings: data, skipped: 0 }));
  const mount = async (data?: object[]) => {
    let screen!: Renderer;
    await act(async () => { screen = TestRenderer.create(createElement(FleetScreen, { theme, layout: { compact: true } } as never)); });
    host.pending = []; // "Needs you", which the screen opens on, asks for the same list; what follows is the inbox's call
    await press(screen, "Inbox");
    await list(data);
    return screen;
  };
  afterEach(async () => { await act(async () => repoSelection.set([])); });

  it("keeps the state and severity filters after opening a finding and going back", async () => {
    root = await mount();
    expect(rows(root)).toHaveLength(4);
    await press(root, "New");
    await press(root, "HIGH");
    const before = rows(root);
    expect(before).toEqual(["HIGH alpha/r#1: T1, new", "HIGH beta/r#2: T2, new"]);
    await press(root, before[0]!);
    expect(rows(root)).toEqual([]);
    host.pending = []; // the finding's own panels ask for the same list; what follows is the inbox's call
    await press(root, "Back to inbox");
    // The filters stay on this client: the list is asked for without them.
    expect(host.pending.find((entry) => entry.name === "fleet.findings.list")?.input).toEqual({});
    await list();
    expect([selected(root, "New"), selected(root, "HIGH")]).toEqual([true, true]);
    expect([selected(root, "All"), selected(root, "Any severity")]).toEqual([false, false]);
    expect(rows(root)).toEqual(before);
  });

  it("Clear filters resets state and severity, not the picked repos, and shows only when there is something to clear", async () => {
    root = await mount();
    await press(root, "alpha");
    expect(button(root, "Clear filters")).toBeUndefined(); // a picked repo alone does not offer it
    await press(root, "HIGH");
    expect(button(root, "Clear filters")).toBeDefined();
    await press(root, "Any severity");
    expect(button(root, "Clear filters")).toBeUndefined();
    await press(root, "New");
    await press(root, "HIGH");
    expect(rows(root)).toEqual(["HIGH alpha/r#1: T1, new"]);
    await press(root, "Clear filters");
    expect([selected(root, "All"), selected(root, "Any severity"), selected(root, "alpha")]).toEqual([true, true, true]);
    expect(rows(root)).toEqual(["HIGH alpha/r#1: T1, new", "LOW alpha/r#3: T3, new"]);
    expect(button(root, "Clear filters")).toBeUndefined();
  });

  describe("search box", () => {
    const box = (r: Renderer) => r.root.findAll((n: TestInstance) => n.type === "TextInput" && n.props["accessibilityLabel"] === "Search findings")[0];
    const type = async (r: Renderer, text: string) => {
      expect(box(r), "search box").toBeDefined();
      await act(async () => (box(r)!.props["onChangeText"] as (value: string) => void)(text));
    };
    const shown = (r: Renderer) => texts(r).map(({ text }) => text);

    it("shows only the matching rows and their count, and keeps the text over a poll and over opening a finding", async () => {
      root = await mount();
      await type(root, "BETA t2");
      const row = "HIGH beta/r#2: T2, new";
      expect(rows(root)).toEqual([row]);
      expect(shown(root)).toContain("1 of 4 findings");
      expect(host.pending.filter((entry) => entry.name === "fleet.findings.list")).toEqual([]); // typing asks the daemon nothing

      await act(async () => { vi.advanceTimersByTime(30_000); });
      expect(host.pending.find((entry) => entry.name === "fleet.findings.list")?.input).toEqual({});
      await answer("fleet.findings.list", ok({ findings: [...findings, mk("alpha", 5, "LOW", "new"), mk("beta", 25, "LOW", "new")], skipped: 1 }));
      expect(box(root)!.props["value"]).toBe("BETA t2");
      expect(rows(root)).toEqual([row, "LOW beta/r#25: T25, new"]);
      expect(shown(root)).toContain("2 of 6 findings");

      await press(root, row);
      expect(box(root)).toBeUndefined();
      host.pending = [];
      await press(root, "Back to inbox");
      expect(host.pending.find((entry) => entry.name === "fleet.findings.list")?.input).toEqual({});
      await list();
      expect(box(root)!.props["value"]).toBe("BETA t2");
      expect(rows(root)).toEqual([row]);
      expect(shown(root)).toContain("1 of 4 findings");
    });

    it("is one plain line of at most 100 characters above the list, and is never remounted (focus)", async () => {
      host.inputMounts = 0;
      root = await mount();
      expect(box(root)?.props).toMatchObject({ autoCorrect: false, autoCapitalize: "none", maxLength: 100, value: "" });
      expect(box(root)!.props["multiline"]).toBeFalsy();
      const flatList = root.root.findAll((n: TestInstance) => n.type === "FlatList")[0]!;
      expect(flatList.findAll((n: TestInstance) => n.type === "TextInput")).toEqual([]);
      await type(root, "t");
      await type(root, "t2");
      await act(async () => { vi.advanceTimersByTime(30_000); });
      await answer("fleet.findings.list", { ok: false, observedAt: "", error: { code: "timeout", message: "x" } }); // the banner appears
      await act(async () => { vi.advanceTimersByTime(60_000); });
      await list(); // and goes
      expect(box(root)!.props["value"]).toBe("t2");
      expect(host.inputMounts).toBe(1);
    });

    it("combines with the chips, says when nothing matches, and Clear filters empties it", async () => {
      root = await mount();
      await type(root, "beta");
      await press(root, "New");
      expect(rows(root)).toEqual(["HIGH beta/r#2: T2, new"]);
      await press(root, "All");
      await type(root, "nothing like this");
      expect(rows(root)).toEqual([]);
      expect(shown(root)).toEqual(expect.arrayContaining(["0 of 4 findings", "No findings match these filters."]));
      await press(root, "Clear filters"); // offered for the text alone
      expect(box(root)!.props["value"]).toBe("");
      expect(rows(root)).toHaveLength(4);
      expect(button(root, "Clear filters")).toBeUndefined();
    });
  });

  describe("report age and order", () => {
    // The clock is fixed at 2026-11-25 09:00.
    const dated = (report: string, n: number, severity: string) =>
      ({ ...mk(report.split("/")[0]!, n, severity, "new"), id: `${report}#${n}`, report });
    const reports = [
      dated("alpha/audit-2026-11-24", 1, "HIGH"), dated("beta/deps-2026-10-31", 2, "LOW"), dated("gamma/audit-2026-11-25", 3, "CRITICAL"),
      dated("delta/notes", 4, "HIGH"), dated("alpha/audit-2026-11-26", 5, "MEDIUM"),
    ];
    const numbers = (r: Renderer) => rows(r).map((label) => Number(/#(\d+):/.exec(label)![1]));
    const ages = (r: Renderer) => buttons(r).filter((n) => /#\d+:/.test(String(n.props["accessibilityLabel"]))).map((row) =>
      row.findAll((n: TestInstance) => n.type === "Text")
        .map((n) => ({ text: [n.props["children"]].flat().join(""), color: (n.props["style"] as { color?: string }).color }))
        .filter(({ text }) => /^(reported|\d{4}-)/.test(text)));
    const muted = (text: string) => [{ text, color: "MUTED" }];

    it("shows each report's age, and 'Oldest first' changes the row order and is kept after opening a finding", async () => {
      root = await mount(reports);
      expect(ages(root)).toEqual([muted("reported today"), muted("reported 1 day ago"), [], muted("2026-11-26"), muted("reported 25 days ago")]);
      expect(rows(root)[0]).toBe("CRITICAL gamma/audit-2026-11-25#3: T3, new, reported today");
      expect(numbers(root)).toEqual([3, 1, 4, 5, 2]);
      expect([selected(root, "Most severe first"), selected(root, "Oldest first")]).toEqual([true, false]);

      await press(root, "Oldest first");
      expect(numbers(root)).toEqual([2, 1, 3, 5, 4]);
      expect([selected(root, "Most severe first"), selected(root, "Oldest first")]).toEqual([false, true]);

      await press(root, rows(root)[0]!);
      expect(rows(root)).toEqual([]);
      host.pending = [];
      await press(root, "Back to inbox");
      await list(reports);
      expect(selected(root, "Oldest first")).toBe(true);
      expect(numbers(root)).toEqual([2, 1, 3, 5, 4]);

      await press(root, "Most severe first");
      expect(numbers(root)).toEqual([3, 1, 4, 5, 2]);
    });

    it("Clear filters does not change the order, and the order alone does not offer it", async () => {
      root = await mount(reports);
      await press(root, "Oldest first");
      expect(button(root, "Clear filters")).toBeUndefined();
      await press(root, "HIGH");
      expect(numbers(root)).toEqual([1, 4]);
      await press(root, "Clear filters");
      expect(selected(root, "Any severity")).toBe(true);
      expect(selected(root, "Oldest first")).toBe(true);
      expect(numbers(root)).toEqual([2, 1, 3, 5, 4]);
    });
  });

  describe("totals by audit", () => {
    const SHOW = "Show totals by audit";
    const HIDE = "Hide totals by audit";
    const SCOPE = "All findings of the repos picked, whatever the other filters say.";
    const at = (report: string, n: number, severity: string, state: string, over: object = {}) =>
      ({ ...mk(report.split("/")[0]!, n, severity, state), id: `${report}#${n}`, report, ...over });
    const reports = [
      at("alpha/audit-2026-11-20", 1, "HIGH", "new"), at("alpha/audit-2026-11-20", 2, "LOW", "actioned"),
      at("alpha/audit-2026-11-20", 3, "LOW", "new", { inherited: "dismissed" }),
      at("beta/audit-2026-11-21", 1, "LOW", "read"), at("beta/notes", 1, "LOW", "resolved"),
    ];
    const ALL_REPOS = ["audit: 4 findings, 2 waiting, 1 promoted, 1 dismissed", "other reports: 1 finding, 0 waiting, 1 resolved"];
    const lines = (r: Renderer) => texts(r).map(({ text }) => text).filter((text) => /^[^:]+: \d+ findings?, /.test(text));
    const opacity = (r: Renderer, text: string) => r.root.findAll((n: TestInstance) =>
      n.type === "View" && (n.props["style"] as { opacity?: number } | undefined)?.opacity !== undefined
      && n.findAll((child: TestInstance) => child.type === "Text" && [child.props["children"]].flat().join("") === text).length > 0)
      .map((n) => (n.props["style"] as { opacity: number }).opacity);

    it("shows the totals only while asked to, in the list header", async () => {
      root = await mount(reports);
      expect(buttons(root).map((n) => n.props["accessibilityLabel"])).toContain(SHOW);
      expect(lines(root)).toEqual([]);
      expect(texts(root).map(({ text }) => text)).not.toContain(SCOPE);
      await press(root, SHOW);
      expect(button(root, SHOW)).toBeUndefined();
      expect(lines(root)).toEqual(ALL_REPOS);
      expect(texts(root).map(({ text }) => text)).toContain(SCOPE);
      await press(root, HIDE);
      expect(lines(root)).toEqual([]);
      expect(button(root, SHOW)).toBeDefined();
    });

    it("follows the repo picker and ignores the state, severity and search filters", async () => {
      root = await mount(reports);
      await press(root, SHOW);
      await press(root, "HIGH");
      expect(rows(root)).toHaveLength(1);
      expect(lines(root)).toEqual(ALL_REPOS);
      await press(root, "Dismissed");
      const box = root.root.findAll((n: TestInstance) => n.type === "TextInput")[0]!;
      await act(async () => (box.props["onChangeText"] as (value: string) => void)("nothing like this"));
      expect(rows(root)).toEqual([]);
      expect(lines(root)).toEqual(ALL_REPOS);
      await press(root, "beta");
      expect(lines(root)).toEqual(["audit: 1 finding, 1 waiting", "other reports: 1 finding, 0 waiting, 1 resolved"]);
      await press(root, "All repos");
      expect(lines(root)).toEqual(ALL_REPOS);
    });

    it("stays open over a poll, under the warning about unreadable reports, and is dimmed once stale", async () => {
      root = await mount(reports);
      await press(root, SHOW);
      await act(async () => { vi.advanceTimersByTime(30_000); });
      await answer("fleet.findings.list", ok({ findings: reports.slice(0, 1), skipped: 2 }));
      const line = "audit: 1 finding, 1 waiting";
      expect(lines(root)).toEqual([line]);
      const shown = texts(root).map(({ text }) => text);
      const warning = shown.indexOf("2 report(s) could not be read: this list may be incomplete.");
      expect(warning).toBeGreaterThanOrEqual(0);
      expect(warning).toBeLessThan(shown.indexOf(line));
      expect(opacity(root, line)).toEqual([1]);
      await act(async () => { vi.advanceTimersByTime(30_000 * 2 + 1_000); }); // the next poll hangs: the answer ages
      expect(opacity(root, line)).toEqual([0.5]);
    });

    it("is not offered without an answer to count", async () => {
      await act(async () => { root = TestRenderer.create(createElement(Inbox, inboxProps)); });
      expect(button(root!, SHOW)).toBeUndefined();
      await answer("fleet.findings.list", { ok: false, observedAt: "", error: { code: "timeout", message: "x" } });
      expect(button(root!, SHOW)).toBeUndefined();
    });
  });

  it("a second Fleet screen starts with the defaults and leaves the first one's filters alone", async () => {
    root = await mount();
    await press(root, "New");
    await press(root, "HIGH");
    const second = await mount();
    expect([selected(second, "All"), selected(second, "Any severity")]).toEqual([true, true]);
    expect(rows(second)).toHaveLength(4);
    await press(second, "Dismissed");
    expect([selected(root, "New"), selected(root, "HIGH")]).toEqual([true, true]);
    await act(async () => second.unmount());
  });
});

describe("Managed runs", () => {
  it("confirms the concrete scheduled run and presents an unconfirmed reply honestly", async () => {
    const id = "b".repeat(32);
    const run = { id, origin: "scheduled", slot: "weekly", phase: "running",
      can_stop: true, exit_code: null, reason: null, scratch_cleanup_pending: false, proof: null };
    await act(async () => { root = TestRenderer.create(<HealthAndRun theme={theme} compact />); });
    await answer("fleet.managed.list", ok({ runs: [run], canStart: false, canStop: true }));
    const press = async (label: string) => {
      const node = root!.root.findAll((n: TestInstance) =>
        n.type === "Pressable" && n.props["accessibilityLabel"] === label)[0];
      expect(node, label).toBeDefined();
      await act(async () => (node!.props["onPress"] as () => void)());
    };
    await press("Stop run");
    expect(host.pending.some((entry) => entry.name === "fleet.managed.stop")).toBe(false);
    expect(texts(root!).some(({ text }) => text === `Stop scheduled weekly run ${id}?`)).toBe(true);
    await press("Confirm stop");
    expect(host.pending.find((entry) => entry.name === "fleet.managed.stop")?.input).toEqual({ runId: id });
    const done = { ...run, phase: "unconfirmed", can_stop: false, reason: "Completion proof unavailable" };
    await answer("fleet.managed.stop", ok(done));
    await answer("fleet.managed.list", ok({ runs: [done], canStart: false, canStop: true }));
    expect(texts(root!).some(({ text }) => text === "Scheduled weekly · Unconfirmed")).toBe(true);
    expect(texts(root!).some(({ text }) => text.includes("Stopped"))).toBe(false);
  });

  it.each(["start", "stop", "reconcile"])("a thrown %s says what went wrong and keeps the retry of the same request", async (kind) => {
    const id = "b".repeat(32);
    const run = { id, origin: "scheduled", slot: "weekly", phase: kind === "reconcile" ? "unconfirmed" : "running",
      can_stop: kind === "stop", exit_code: null, reason: null, scratch_cleanup_pending: false, proof: null,
      fleet_hold: false, reconciliation: null };
    const press = async (label: string) => {
      const node = root!.root.findAll((n: TestInstance) => n.type === "Pressable" && n.props["accessibilityLabel"] === label)[0];
      expect(node, label).toBeDefined();
      await act(async () => (node!.props["onPress"] as () => void)());
    };
    await act(async () => { root = TestRenderer.create(<HealthAndRun theme={theme} compact />); });
    await answer("fleet.managed.list", ok({ canStart: kind === "start", canStop: true, canReconcile: true,
      truncated: false, unreadable: 0, apiVersion: null, runs: kind === "start" ? [] : [run] }));
    if (kind === "start") {
      const input = root!.root.findAll((n: TestInstance) => n.type === "TextInput")[0]!;
      await act(async () => (input.props["onChangeText"] as (value: string) => void)(id));
    }
    await press({ start: "Start managed run", stop: "Stop run", reconcile: "Reconcile run" }[kind]!);
    const confirm = { start: "Confirm start", stop: "Confirm stop", reconcile: "Confirm reconciliation" }[kind]!;
    await press(confirm);
    const sent = () => host.pending.filter((entry) => entry.name === `fleet.managed.${kind}`);
    const first = sent()[0]!;
    host.pending.splice(host.pending.indexOf(first), 1);
    await act(async () => first.reject(Object.assign(new Error("Request failed: Plugin RPC timed out: meute-fleet.x"), { name: "DaemonRpcError" })));
    const shown = texts(root!).map(({ text }) => text);
    expect(shown).toContain("The plugin did not reply to the Paseo daemon in time. It may or may not have gone through. Confirm again to retry the same request.");
    expect(shown.join("\n")).not.toContain("meute-fleet.x");
    await press(confirm);
    expect(sent()[0]?.input).toEqual(first.input);
  });

  describe("setting, list and refusals", () => {
    const id = "b".repeat(32);
    const run = { id, origin: "scheduled", slot: "weekly", phase: "running",
      can_stop: true, exit_code: null, reason: null, scratch_cleanup_pending: false, proof: null,
      fleet_hold: false, reconciliation: null };
    const labels = () => root!.root.findAll((n: TestInstance) => n.type === "Pressable")
      .map((n) => String(n.props["accessibilityLabel"]));
    const mountList = async (data: object) => {
      await act(async () => { root = TestRenderer.create(<HealthAndRun theme={theme} compact />); });
      await answer("fleet.managed.list", ok({ canStart: false, canStop: true, canReconcile: true,
        truncated: false, unreadable: 0, apiVersion: null, ...data }));
    };

    it("shows nothing about managed runs while the setting is off", async () => {
      await act(async () => { root = TestRenderer.create(<HealthAndRun theme={theme} compact />); });
      await answer("fleet.managed.list", { ok: false, observedAt: "", error: { code: "disabled", message: "off" } });
      expect(texts(root!).some(({ text }) => /managed|Staged selection/i.test(text))).toBe(false);
      expect(labels().some((label) => /managed|Stop run|Reconcile/i.test(label))).toBe(false);
    });

    it("drops a card that was showing when the setting is switched off", async () => {
      await mountList({ runs: [run] });
      expect(labels()).toContain("Stop run");
      await act(async () => { vi.advanceTimersByTime(6_000); });
      await answer("fleet.managed.list", { ok: false, observedAt: "", error: { code: "disabled", message: "off" } });
      expect(labels()).not.toContain("Stop run");
      expect(texts(root!).some(({ text }) => /Managed runs|Staged selection/.test(text))).toBe(false);
    });

    it("says when the list is truncated and counts unreadable rows", async () => {
      await mountList({ runs: [run], truncated: true, unreadable: 2 });
      const shown = texts(root!).map(({ text }) => text);
      expect(shown).toContain("Showing the 1 most recent runs. Active, stopping, unconfirmed and held runs are always listed.");
      expect(shown).toContain("2 runs from Meute could not be read and are not shown.");
    });

    it("an unknown phase is a neutral row with no actions", async () => {
      const odd = { ...run, phase: "unknown", can_stop: false };
      await mountList({ runs: [odd] });
      expect(texts(root!).some(({ text }) => text === "Scheduled weekly · Unknown state")).toBe(true);
      expect(labels().filter((label) => /Stop run|Reconcile run/.test(label))).toEqual([]);
    });

    it("a pending confirmation does not come back after an off-then-on toggle", async () => {
      const press = async (label: string) => {
        const node = root!.root.findAll((n: TestInstance) => n.type === "Pressable" && n.props["accessibilityLabel"] === label)[0];
        await act(async () => (node!.props["onPress"] as () => void)());
      };
      const data = { canStart: false, canStop: true, canReconcile: true, truncated: false, unreadable: 0, apiVersion: null, runs: [run] };
      await mountList({ runs: [run] });
      await press("Stop run");
      expect(labels()).toContain("Confirm stop");
      await act(async () => { vi.advanceTimersByTime(6_000); });
      await answer("fleet.managed.list", { ok: false, observedAt: "", error: { code: "disabled", message: "off" } });
      await act(async () => { vi.advanceTimersByTime(60_000); });
      await answer("fleet.managed.list", ok(data));
      expect(labels()).toContain("Stop run");
      expect(labels()).not.toContain("Confirm stop");
    });

    it("a confirmation is dropped when the run is no longer stoppable", async () => {
      const press = async (label: string) => {
        const node = root!.root.findAll((n: TestInstance) => n.type === "Pressable" && n.props["accessibilityLabel"] === label)[0];
        await act(async () => (node!.props["onPress"] as () => void)());
      };
      await mountList({ runs: [run] });
      await press("Stop run");
      await act(async () => { vi.advanceTimersByTime(6_000); });
      await answer("fleet.managed.list", ok({ canStart: false, canStop: true, canReconcile: true, truncated: false,
        unreadable: 0, apiVersion: null, runs: [{ ...run, phase: "finished", can_stop: false }] }));
      await act(async () => { vi.advanceTimersByTime(6_000); });
      await answer("fleet.managed.list", ok({ canStart: false, canStop: true, canReconcile: true, truncated: false,
        unreadable: 0, apiVersion: null, runs: [run] }));
      expect(labels()).not.toContain("Confirm stop");
    });

    describe("Reconcile is offered only for an unreconciled unconfirmed run with the scope", () => {
      const receipt = { operator: "o", evidence: "cgroup-drained", observed_at: 1 };
      const proof = { result: "done", cgroup_empty: true };
      const pending = { ...run, phase: "unconfirmed", can_stop: false, fleet_hold: true };
      const press = async (label: string) => {
        const node = root!.root.findAll((n: TestInstance) => n.type === "Pressable" && n.props["accessibilityLabel"] === label)[0];
        await act(async () => (node!.props["onPress"] as () => void)());
      };
      it("is offered for the unconfirmed run", async () => {
        await mountList({ runs: [pending] });
        expect(labels()).toContain("Reconcile run");
      });
      it.each([
        ["launching", { phase: "launching" }], ["running", { phase: "running" }],
        ["stopping", { phase: "stopping", can_stop: false }], ["finished", { phase: "finished", can_stop: false }],
        ["stopped", { phase: "stopped", can_stop: false, proof }], ["unknown", { phase: "unknown", can_stop: false }],
        ["already reconciled", { phase: "unconfirmed", can_stop: false, reconciliation: receipt }],
      ])("is not offered for a %s run", async (_name, over) => {
        await mountList({ runs: [{ ...run, ...over }] });
        expect(labels()).not.toContain("Reconcile run");
      });
      it("is not offered when the token lacks the reconcile scope", async () => {
        await mountList({ runs: [pending], canReconcile: false });
        expect(labels()).not.toContain("Reconcile run");
      });
      it("a pending reconcile confirmation is dropped when the run stops being unconfirmed", async () => {
        await mountList({ runs: [pending] });
        await press("Reconcile run");
        expect(labels()).toContain("Confirm reconciliation");
        await act(async () => { vi.advanceTimersByTime(6_000); });
        await answer("fleet.managed.list", ok({ canStart: false, canStop: true, canReconcile: true, truncated: false,
          unreadable: 0, apiVersion: null, runs: [{ ...pending, fleet_hold: false, reconciliation: receipt }] }));
        expect(labels()).not.toContain("Confirm reconciliation");
        expect(labels()).not.toContain("Reconcile run");
      });
      it.each([["running", { phase: "running", can_stop: true }], ["finished", { phase: "finished" }]])(
        "a pending reconcile confirmation is dropped when the run is %s with no receipt", async (_name, over) => {
          await mountList({ runs: [pending] });
          await press("Reconcile run");
          await act(async () => { vi.advanceTimersByTime(6_000); });
          await answer("fleet.managed.list", ok({ canStart: false, canStop: true, canReconcile: true, truncated: false,
            unreadable: 0, apiVersion: null, runs: [{ ...pending, fleet_hold: false, ...over }] }));
          expect(labels()).not.toContain("Confirm reconciliation");
        });
      it("a pending reconcile confirmation is dropped when the scope is lost", async () => {
        await mountList({ runs: [pending] });
        await press("Reconcile run");
        await act(async () => { vi.advanceTimersByTime(6_000); });
        await answer("fleet.managed.list", ok({ canStart: false, canStop: true, canReconcile: false, truncated: false,
          unreadable: 0, apiVersion: null, runs: [pending] }));
        expect(labels()).not.toContain("Confirm reconciliation");
      });
    });

    it("a finished row that claims can_stop gets no Stop button", async () => {
      await mountList({ runs: [{ ...run, phase: "finished", can_stop: true }] });
      expect(labels()).not.toContain("Stop run");
    });

    it("shows a note for a stopped run whose unit is not retired, with no action", async () => {
      await mountList({ runs: [{ ...run, phase: "stopped", can_stop: false, proof: { evidence: "admission-closed" }, retire_pending: true }] });
      expect(texts(root!).some(({ text }) => text === "Unit not yet retired")).toBe(true);
      expect(labels().filter((l) => /Stop run|Reconcile/.test(l))).toEqual([]);
    });

    it("a fleet hold refusal names the next step", async () => {
      await mountList({ runs: [run] });
      const press = async (label: string) => {
        const node = root!.root.findAll((n: TestInstance) => n.type === "Pressable" && n.props["accessibilityLabel"] === label)[0];
        await act(async () => (node!.props["onPress"] as () => void)());
      };
      await press("Stop run");
      await press("Confirm stop");
      await answer("fleet.managed.stop", { ok: false, observedAt: "", error: { code: "fleet_held", message: "The fleet is held." } });
      expect(texts(root!).some(({ text }) => /The fleet is held\. Find the unconfirmed run below and reconcile it\./.test(text))).toBe(true);
    });
  });
});
