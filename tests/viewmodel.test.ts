import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  auditTotalLine, auditTotals, filterFindings, findingStateGroup, findingStatus, healthView, INITIAL_POLL, nextDelayMs, readinessView,
  reducePoll, reportAge, reportDate, repoOptions, runView, severityRank, sortFindings, sortOldestFirst, STALE_DROP_MS,
  staleLabel, unavailableView, type Filters,
} from "../client/viewmodel";
import { parseFindings } from "../server/parsers";
import { RunStatusDataSchema, type Finding, type ReadinessData, type RunStatusData } from "../shared/contracts";
import { FIXTURES } from "./helpers";

const f = (over: Partial<Finding>): Finding => ({
  id: "r/a#1", report: "r/a", n: 1, repo: "r", severity: "LOW", title: "t", location: "", state: "new",
  inherited: "", verdict: "", pr: "", revision: "", ...over,
});
const ALL: Filters = { state: "all", repo: "", severity: "", text: "" };

describe("findings view model", () => {
  const list = [
    f({ id: "b/x#1", repo: "b", severity: "LOW", state: "new" }),
    f({ id: "a/x#2", repo: "a", severity: "CRITICAL", state: "dismissed" }),
    f({ id: "a/x#1", repo: "a", severity: "HIGH", state: "read" }),
    f({ id: "b/y#1", repo: "b", severity: "MEDIUM", state: "claimed" }),
    f({ id: "c/z#1", repo: "c", severity: "HIGH", state: "actioned" }),
    f({ id: "c/z#2", repo: "c", severity: "WEIRD", state: "mystery" }),
  ];

  it("ranks severities, unknown last", () => {
    expect(["LOW", "CRITICAL", "WEIRD", "HIGH", "MEDIUM"].sort((a, b) => severityRank(a) - severityRank(b))).toEqual(["CRITICAL", "HIGH", "MEDIUM", "LOW", "WEIRD"]);
  });

  it("sorts by severity then id without mutating the input", () => {
    const before = [...list];
    expect(sortFindings(list).map((x) => x.id)).toEqual(["a/x#2", "a/x#1", "c/z#1", "b/y#1", "b/x#1", "c/z#2"]);
    expect(list).toEqual(before);
  });

  it.each([
    ["sample/audit-2026-11-20", "2026-11-20"],
    ["sample/2026-11-20.2", "2026-11-20"],
    ["sample/leap-2028-02-29", "2028-02-29"],
    ["sample/audit-0099-01-01", "0099-01-01"],
    ["sample/audit-0099-02-31", null],
    ["sample/audit", null],
    ["sample/audit-2026-02-31", null],
    ["sample/audit-2026-13-01", null],
    ["sample/audit-2026-00-10", null],
    ["sample/audit-12026-11-20", null],
    ["sample/audit-2026-11-201", null],
    ["sample/cve-2024-12-10-fix-2026-11-20", "2026-11-20"],
    ["sample/audit-2026-11-20-to-2026-13-01", "2026-11-20"],
    ["app-2025-01-02/audit", null],
    ["app-2025-01-02/audit-2026-11-20", "2026-11-20"],
  ])("reads the report date of %s as %s", (report, date) => {
    expect(reportDate(report)).toBe(date);
  });

  it("counts whole calendar days on the client, whatever the time of day", () => {
    const at = (report: string, ...time: [number, number, number, number, number]) => reportAge(report, new Date(...time).getTime());
    expect(at("r/a-2026-11-25", 2026, 10, 25, 0, 0)).toBe("reported today");
    expect(at("r/a-2026-11-25", 2026, 10, 25, 23, 59)).toBe("reported today");
    expect(at("r/a-2026-11-25", 2026, 10, 26, 0, 0)).toBe("reported 1 day ago");
    expect(at("r/a-2026-11-20", 2026, 10, 25, 23, 59)).toBe("reported 5 days ago");
    expect(at("r/a-2026-02-27", 2026, 2, 1, 0, 0)).toBe("reported 2 days ago"); // over a month boundary
    expect(at("r/a-2026-03-01", 2026, 10, 25, 9, 0)).toBe("reported 269 days ago"); // over both clock changes
    expect(at("r/a-2026-11-26", 2026, 10, 25, 23, 59)).toBe("2026-11-26"); // in the future
    expect(at("r-2026-11-20/a", 2026, 10, 25, 9, 0)).toBeNull();
    expect(at("r/a-2026-02-31", 2026, 10, 25, 9, 0)).toBeNull();
  });

  it("sorts oldest first: report date, then severity, then id, undated last, without mutating the input", () => {
    const mk = (report: string, n: number, severity: string) => f({ id: `${report}#${n}`, report, n, severity });
    const reports = [
      mk("a-2020-01-01/notes", 1, "LOW"), mk("a/x-2026-02-31", 1, "CRITICAL"), mk("a/x-2026-12-01", 1, "CRITICAL"),
      mk("b/x-2026-11-20", 2, "HIGH"), mk("b/x-2026-11-20", 1, "HIGH"), mk("a/x-2026-11-20", 1, "LOW"),
      mk("z/x-2026-11-20", 1, "CRITICAL"), mk("z/x-2026-10-31", 1, "LOW"),
    ];
    const before = [...reports];
    expect(sortOldestFirst(reports).map((x) => x.id)).toEqual([
      "z/x-2026-10-31#1", "z/x-2026-11-20#1", "b/x-2026-11-20#1", "b/x-2026-11-20#2", "a/x-2026-11-20#1", "a/x-2026-12-01#1",
      "a/x-2026-02-31#1", "a-2020-01-01/notes#1",
    ]);
    expect(reports).toEqual(before);
  });

  describe("totals by audit", () => {
    const lines = (findings: Finding[]) => auditTotals(findings).map(auditTotalLine);
    const audit = (over: Partial<Finding>) => f({ report: "r/audit-2026-11-20", ...over });

    it("counts the captured fixture as one audit over both repos", () => {
      const captured = parseFindings(readFileSync(join(FIXTURES, "captured/findings-all.json"), "utf8"), "");
      expect(captured.ok).toBe(true);
      expect(lines(captured.ok ? captured.data.findings : [])).toEqual(["audit: 4 findings, 3 waiting, 1 dismissed"]);
    });

    it("counts each finding once, so the counts of a line add up to its total", () => {
      const mixed = ["new", "read", "claimed", "mystery", "actioned", "actioned", "resolved", "dismissed", "gone", "superseded", "closed"]
        .flatMap((state) => ["audit-2026-11-20", "deps-2026-11-20"].map((name) => f({ report: `r/${name}`, state })));
      mixed.push(audit({ inherited: "dismissed" }), audit({ verdict: "gone" }), audit({ verdict: "changed" }));
      expect(lines(mixed)).toEqual([
        "audit: 14 findings, 5 waiting, 2 promoted, 1 resolved, 2 dismissed, 4 gone",
        "deps: 11 findings, 4 waiting, 2 promoted, 1 resolved, 1 dismissed, 3 gone",
      ]);
      for (const line of lines(mixed)) {
        const [total, ...counts] = [...line.matchAll(/\d+/g)].map(Number);
        expect(counts.reduce((sum, count) => sum + count, 0)).toBe(total);
      }
      expect(auditTotals(mixed).reduce((sum, entry) => sum + entry.total, 0)).toBe(mixed.length);
    });

    it.each<[string, Partial<Finding>, string]>([
      ["a new finding dismissed in an earlier report", { inherited: "dismissed" }, "0 waiting, 1 dismissed"],
      ["a new finding that was superseded", { verdict: "superseded" }, "0 waiting, 1 gone"],
      ["an unknown state", { state: "mystery" }, "1 waiting"],
    ])("counts %s", (_name, over, counts) => {
      expect(lines([audit(over)])).toEqual([`audit: 1 finding, ${counts}`]);
    });

    it.each([
      ["other/audit-2026-11-21", "audit"], ["r/audit_2026-11-21", "audit"], ["r/audit.2026-11-21", "audit"], ["r/audit-2026-11-21.2", "audit"],
      ["r/test-gaps-2026-11-21", "test-gaps"], ["r/cve-2024-12-10-fix-2026-11-20", "cve-2024-12-10-fix"],
      ["r/audit-2026-11-20-to-2026-13-01", "audit"], ["r/audit-2026-11-20-12026-11-20", "audit"], // the date itself, not the same digits later on
      ["r/notes", "other reports"], ["r/audit-2026-02-31", "other reports"], ["r/2026-11-20.2", "other reports"], ["r/-2026-11-20", "other reports"],
      ["app-2025-01-02/notes", "other reports"],
    ])("puts %s under %s", (report, name) => {
      expect(auditTotals([f({ report })]).map((entry) => entry.audit)).toEqual([name]);
    });

    it("puts the audit with the most waiting first, ties by name", () => {
      const list = [
        f({ report: "r/lint-2026-11-20" }), f({ report: "r/docs-2026-11-20" }), f({ report: "r/audit-2026-11-20", state: "resolved" }),
        f({ report: "r/audit-2026-11-20", state: "resolved" }), f({ report: "r/tests-2026-11-20" }), f({ report: "q/tests-2026-11-21" }),
      ];
      expect(auditTotals(list).map((entry) => entry.audit)).toEqual(["tests", "docs", "lint", "audit"]);
      expect(auditTotals([])).toEqual([]);
    });
  });

  it("groups states: new / open / dismissed / closed, unknown stays visible as open", () => {
    expect(["new", "read", "claimed", "mystery", "dismissed", "actioned", "resolved", "gone", "superseded"].map(findingStateGroup))
      .toEqual(["new", "open", "open", "open", "dismissed", "closed", "closed", "closed", "closed"]);
  });

  it("settles a new finding as Meute's own `findings --new` does, and says why", () => {
    const status = (state: string, inherited = "", verdict = "") => findingStatus({ state, inherited, verdict });
    expect(status("new")).toEqual({ group: "new", label: "new" });
    for (const verdict of ["changed", "current", "unknown"]) expect(status("new", "", verdict)).toEqual({ group: "new", label: "new" });
    expect(status("new", "dismissed")).toEqual({ group: "dismissed", label: "dismissed (seen before)" });
    expect(status("new", "dismissed", "gone").label).toBe("dismissed (seen before)");
    expect(status("new", "", "gone")).toEqual({ group: "closed", label: "gone" });
    expect(status("new", "", "superseded")).toEqual({ group: "closed", label: "superseded" });
    expect(status("claimed", "dismissed", "gone")).toEqual({ group: "open", label: "claimed" }); // a state of its own wins
    const settled = [f({ n: 1 }), f({ n: 2, inherited: "dismissed" }), f({ n: 3, verdict: "gone" })].map((x) => ({ ...x, state: "new" }));
    const shown = (state: Filters["state"]) => filterFindings(settled, { ...ALL, state }).map((x) => x.n);
    expect([shown("new"), shown("open"), shown("dismissed"), shown("all")]).toEqual([[1], [1], [2], [1, 2, 3]]);
  });

  it("filters by state group, repo and severity", () => {
    const ids = (filters: Filters) => filterFindings(list, filters).map((x) => x.id).sort();
    expect(ids(ALL)).toHaveLength(6);
    expect(ids({ ...ALL, state: "new" })).toEqual(["b/x#1"]);
    expect(ids({ ...ALL, state: "open" })).toEqual(["a/x#1", "b/x#1", "b/y#1", "c/z#2"]);
    expect(ids({ ...ALL, state: "dismissed" })).toEqual(["a/x#2"]);
    expect(ids({ ...ALL, repo: "a" })).toEqual(["a/x#1", "a/x#2"]);
    expect(ids({ ...ALL, severity: "HIGH" })).toEqual(["a/x#1", "c/z#1"]);
    expect(ids({ ...ALL, state: "open", repo: "b", severity: "LOW" })).toEqual(["b/x#1"]);
  });

  describe("text search", () => {
    const found = [
      f({ n: 1, id: "one/audit#1", repo: "one", title: "Token leaks in the Log", location: "src/Auth.ts:12", severity: "HIGH" }),
      f({ n: 2, id: "two/deps#2", repo: "two", title: "Old parser", location: "lib/parse.py", severity: "LOW", state: "dismissed" }),
      f({ n: 3, id: "x/y#3", repo: "Solo", title: "Glob (a|b) [x] *.ts", location: "", severity: "HIGH", state: "read" }),
    ];
    const search = (text: string, over: Partial<Filters> = {}) => filterFindings(found, { ...ALL, ...over, text }).map((x) => x.n);

    it("empty or blank text matches everything", () => {
      expect(search("")).toEqual([1, 2, 3]);
      expect(search(" \t ")).toEqual([1, 2, 3]);
    });

    it.each([
      ["title", "leaks", 1], ["location", "auth.ts:12", 1], ["id", "deps#2", 2], ["repo", "solo", 3],
    ])("searches the %s, in any case", (_field, word, n) => {
      expect(search(word)).toEqual([n]);
      expect(search(word.toUpperCase())).toEqual([n]);
    });

    it("treats every form of a letter alike, such as the Greek final sigma", () => {
      const has = (title: string, text: string) => filterFindings([f({ title })], { ...ALL, text }).length === 1;
      for (const title of ["ΟΣ", "ος", "οσ"]) {
        for (const text of ["Σ", "σ", "ς", "ΟΣ", "ος", "οσ"]) expect([title, text, has(title, text)]).toEqual([title, text, true]);
      }
      expect(has("ΟΣΑ", "ΟΣ")).toBe(true);
      expect(has("ΟΣ", "Α")).toBe(false);
      expect([has("src/sık.ts", "sik.ts"), has("src/sık.ts", "SIK.ts"), has("src/sık.ts", "sık.ts")]).toEqual([false, false, true]);
    });

    it("needs every word, in any order and any field, and never matches across two fields", () => {
      expect(search("  one   LEAKS\tauth ")).toEqual([1]);
      expect(search("leaks parser")).toEqual([]);
      expect(search("logsrc")).toEqual([]);
    });

    it("takes regular expression characters literally", () => {
      expect(search("(")).toEqual([3]);
      expect(search("[")).toEqual([3]);
      expect(search("*")).toEqual([3]);
      expect(search("*.ts")).toEqual([3]);
      expect(search("(a|b)")).toEqual([3]);
      expect(search(".")).toEqual([1, 2, 3]);
      expect(search("l.g")).toEqual([]);
      expect(search("\\")).toEqual([]);
    });

    it("combines with the state, severity and repo filters", () => {
      expect(search("t")).toEqual([1, 2, 3]);
      expect(search("t", { state: "dismissed" })).toEqual([2]);
      expect(search("t", { severity: "HIGH" })).toEqual([1, 3]);
      expect(search("t", { repo: "one" })).toEqual([1]);
      expect(search("t", { repos: ["two", "Solo"] })).toEqual([2, 3]);
      expect(search("leaks", { state: "dismissed" })).toEqual([]);
    });
  });

  it("lists repos once, sorted", () => {
    expect(repoOptions(list)).toEqual(["a", "b", "c"]);
  });
});

describe("polling state", () => {
  const T0 = 1_000_000;
  const ok = { ok: true as const, data: { x: 1 }, observedAt: "2026-11-25T10:00:00.000Z" };
  const err = { ok: false as const, error: { code: "timeout" as const, message: "Meute did not answer in time" } };

  it("backs off exponentially up to a cap", () => {
    expect([0, 1, 2, 3, 4, 10].map((n) => nextDelayMs(10_000, n))).toEqual([10_000, 20_000, 40_000, 80_000, 120_000, 120_000]);
    expect(nextDelayMs(10_000, -1)).toBe(10_000);
    expect(nextDelayMs(10_000, Number.NaN)).toBe(10_000);
  });

  it("a success resets failures and clears staleness", () => {
    const failed = reducePoll(reducePoll(INITIAL_POLL, ok, T0), err, T0 + 1000);
    expect(failed.failures).toBe(1);
    const recovered = reducePoll(failed, ok, T0 + 2000);
    expect(recovered).toMatchObject({ failures: 0, data: { x: 1 } });
    expect(recovered.staleSince).toBeUndefined();
    expect(recovered.error).toBeUndefined();
  });

  it("a failure keeps old data but marks it stale since the last good read", () => {
    const first = reducePoll(INITIAL_POLL, ok, T0);
    const failed = reducePoll(first, err, T0 + 5000);
    expect(failed).toMatchObject({ data: { x: 1 }, staleSince: T0, error: { code: "timeout" }, failures: 1 });
    expect(reducePoll(failed, err, T0 + 9000).staleSince).toBe(T0);
  });

  it("drops data entirely after a long outage", () => {
    const first = reducePoll(INITIAL_POLL, ok, T0);
    const long = reducePoll(first, err, T0 + STALE_DROP_MS + 1);
    expect(long.data).toBeUndefined();
    expect(long.error).toBeDefined();
  });

  it("never shows data when the very first call fails", () => {
    const first = reducePoll(INITIAL_POLL, err, T0);
    expect(first.data).toBeUndefined();
    expect(first.error).toMatchObject({ code: "timeout" });
  });

  it("labels staleness with a clock time and says unavailable when there is no data", () => {
    const first = reducePoll(INITIAL_POLL, ok, T0);
    const failed = reducePoll(first, err, T0 + 5000);
    expect(staleLabel(failed)).toMatch(/^Stale since \d{2}:\d{2}/);
    expect(staleLabel(first)).toBeNull();
    expect(staleLabel(reducePoll(INITIAL_POLL, err, T0))).toBe("Unavailable");
    expect(staleLabel(INITIAL_POLL)).toBeNull();
  });
});

describe("readiness wording is fail-closed", () => {
  const base: ReadinessData = { verdict: "ready", exitCode: 0, version: 1, checks: [
    { check: "input", status: "passed", reason: "input_valid" },
    { check: "evidence", status: "passed", reason: "ok", purpose: "docs" },
  ] };

  it("ready needs exit 0, verdict ready and every check passed", () => {
    expect(readinessView(base)).toMatchObject({ tone: "success", headline: "READY" });
  });

  it("pending is NOT READY and lists outstanding checks first", () => {
    const view = readinessView({ ...base, verdict: "pending", exitCode: 1, checks: [
      { check: "input", status: "passed", reason: "input_valid" },
      { check: "evidence", status: "pending", reason: "evidence_missing", purpose: "docs" },
    ] });
    expect(view.headline).toBe("NOT READY: pending");
    expect(view.tone).toBe("warning");
    expect(view.rows[0]).toMatchObject({ label: "evidence (docs)", status: "pending", tone: "warning" });
    expect(view.summary).toMatch(/1 of 2 checks outstanding/);
  });

  it("invalid is NOT READY and danger", () => {
    expect(readinessView({ ...base, verdict: "invalid", exitCode: 2, checks: [{ check: "input", status: "invalid", reason: "policy_unreadable" }] }))
      .toMatchObject({ headline: "NOT READY: invalid input", tone: "danger" });
  });

  it("a ready verdict with a non-passed check is never shown as ready", () => {
    const view = readinessView({ ...base, checks: [{ check: "x", status: "failed", reason: "r" }] });
    expect(view.headline).not.toBe("READY");
    expect(view.tone).not.toBe("success");
  });

  it("an unavailable answer says unknown and not ready", () => {
    expect(unavailableView("readiness", { code: "timeout", message: "x" })).toMatchObject({ headline: "UNKNOWN: treat as NOT READY", tone: "danger" });
    expect(unavailableView("readiness", { code: "not_configured", message: "x" }).headline).toBe("NOT CONFIGURED: treat as NOT READY");
  });
});

describe("health and run views", () => {
  it("health: only the healthy state is success", () => {
    expect(healthView({ state: "healthy", problems: [] })).toMatchObject({ headline: "Healthy", tone: "success" });
    expect(healthView({ state: "unhealthy", problems: ["a"] })).toMatchObject({ headline: "Unhealthy", tone: "danger" });
    expect(healthView({ state: "unknown", problems: ["b"] })).toMatchObject({ headline: "Unknown", tone: "warning" });
  });

  const run = (over: Partial<RunStatusData>): RunStatusData => ({
    lock: { ok: true, data: { state: "none" } },
    log: { ok: true, data: { size: 10, partial: false, entries: [] } },
    queue: { ok: true, data: { present: true, size: 3, names: ["a/b"], unreadable: 0, attempted: 0 } },
    ...over,
  });

  it("describes the lock holder from lock-info as a hint", () => {
    expect(runView(run({})).lock).toMatchObject({ text: "No run holds the lock", tone: "success" });
    const live = runView(run({ lock: { ok: true, data: { state: "info", pid: 4242, alive: true, startedAt: "2026-11-24T03:17:00+00:00", slot: "daily", key: "sample/audit" } } }));
    expect(live.lock.text).toMatch(/daily.*sample\/audit.*pid 4242/);
    const stale = runView(run({ lock: { ok: true, data: { state: "info", pid: 4242, alive: false, startedAt: "x", slot: "daily", key: "-" } } }));
    expect(stale.lock).toMatchObject({ tone: "warning" });
    expect(stale.lock.text).toMatch(/not running/i);
    const unknown = runView(run({ lock: { ok: true, data: { state: "info", pid: null, alive: null, startedAt: "x", slot: "daily", key: "-" } } }));
    expect(unknown.lock.tone).toBe("warning");
  });

  it("summarises the queue and the newest log lines first", () => {
    const view = runView(run({ log: { ok: true, data: { size: 9, partial: false, entries: [
      { time: "2026-11-23T03:17:02+00:00", fields: { status: "ok", repo: "sample", task: "audit", code: "ok", dur: "412s" } },
      { time: "2026-11-24T03:17:01+00:00", fields: { status: "error", repo: "other", task: "audit", code: "failed", dur: "9s" } },
    ] } } }));
    expect(view.queue.text).toBe("3 queued");
    const some = runView(run({ queue: { ok: true, data: { present: true, size: 3, names: [], unreadable: 2, attempted: 0 } } }));
    expect(some.queue).toMatchObject({ text: "3 queued (2 unreadable)", tone: "warning" });
    expect(view.logLines).toHaveLength(2);
    expect(view.logLines[0]).toMatchObject({ tone: "danger" });
    expect(view.logLines[0]?.text).toContain("other/audit");
  });

  describe("names in the staged plan queue", () => {
    const names = (count: number) => Array.from({ length: count }, (_, n) => `r${n}/audit`);
    const queued = (over: object) => runView(run({ queue: { ok: true, data: { present: true, size: 0, names: [], unreadable: 0, attempted: 0, ...over } } })).queue;

    it.each<[string, object, string, string[], string | null]>([
      ["no queue", { present: false }, "No staged plan queue", [], null],
      ["an empty queue", {}, "0 queued", [], null],
      ["two names", { size: 2, names: ["sample/audit", "other/docs"] }, "2 queued", ["sample/audit", "other/docs"], null],
      ["exactly 20 entries", { size: 20, names: names(20) }, "20 queued", names(20), null],
      ["more than 20 entries", { size: 23, names: names(20) }, "23 queued", names(20), "and 3 more"],
      ["unreadable entries only beside the names", { size: 3, names: ["a/b"], unreadable: 2 }, "3 queued (2 unreadable)", ["a/b"], null],
      ["unreadable entries and more than 20", { size: 27, names: names(20), unreadable: 2 }, "27 queued (2 unreadable)", names(20), "and 5 more"],
      ["one entry more than the names", { size: 21, names: names(20) }, "21 queued", names(20), "and 1 more"],
      ["attempted entries, too", { size: 7, names: ["a/b", "c/d"], unreadable: 1, attempted: 3 }, "4 queued (1 unreadable), 3 already attempted", ["a/b", "c/d"], "and 1 more"],
      ["all attempted", { size: 2, attempted: 2 }, "0 queued, 2 already attempted", [], null],
      ["no record of what was attempted", { size: 3, names: ["a/b"], unreadable: 1, attempted: null },
        "3 staged (1 unreadable). Entries already attempted may be included: Meute's record of them could not be read", ["a/b"], "and 1 more"],
      ["an empty queue and no record", { attempted: null }, "0 queued", [], null],
      ["nothing readable", { size: 2, unreadable: 2 }, "2 queued (2 unreadable)", [], null],
    ])("%s", (_name, data, text, shown, more) => {
      expect(queued(data)).toMatchObject({ text, names: shown, more });
    });

    it("keeps the spaces in a name, so two different names do not look the same", () => {
      const spaced = ["a b/audit", "a  b/audit"];
      expect(queued({ size: 2, names: spaced }).names).toEqual(spaced);
    });

    it("an older server's answer, without a count of attempted entries, reads as not known", () => {
      const queue = { ok: true, data: { present: true, size: 1, names: ["a/b"], unreadable: 0 } };
      const answer = RunStatusDataSchema.parse({ ...run({}), queue });
      expect(answer.queue).toMatchObject({ ok: true, data: { attempted: null } });
      expect(runView(answer).queue.text).toContain("may be included");
    });

    it("is a plain fact, not a warning, once everything was attempted", () => {
      expect([queued({ size: 2, attempted: 2 }).tone, queued({ size: 2, attempted: 1 }).tone, queued({ size: 2, attempted: null }).tone]).toEqual(["muted", "warning", "warning"]);
    });

    it("has no names when the queue could not be read", () => {
      const view = runView(run({ queue: { ok: false, error: { code: "malformed", message: "bad" } } }));
      expect(view.queue).toMatchObject({ names: [], more: null });
    });
  });

  describe("runs that were not ok", () => {
    type Fields = Record<string, string>;
    const logged = (all: Fields[], partial = false) => runView(run({ log: { ok: true, data: { size: 9, partial,
      entries: all.map((fields) => ({ time: "2026-11-24T03:17:01+00:00", fields })) } } }));
    const okRuns = (count: number): Fields[] => Array.from({ length: count }, () => ({ status: "ok", repo: "fine" }));

    it("lists every status but ok, a missing or unknown one included, newest first", () => {
      const view = logged([
        { status: "error", repo: "a" }, { status: "ok", repo: "b" }, { status: "skipped", repo: "c" },
        { repo: "d" }, { status: "", repo: "e" }, { status: "exploded", repo: "f" },
      ]);
      expect(view.notOkLines.map(({ text }) => text.split(" ").slice(2).join(" ")))
        .toEqual(["exploded f", "? e", "? d", "skipped c", "error a"]);
      expect(view.notOkLines.map(({ tone }) => tone)).toEqual(["muted", "muted", "muted", "muted", "danger"]);
      expect(view.logSummary).toBe("5 of the last 6 runs logged were not ok");
    });

    it("finds one older than the newest 20, which are all that Latest holds", () => {
      const view = logged([{ status: "ok", repo: "oldest" }, { status: "error", repo: "early" }, ...okRuns(20)]);
      expect(view.logLines).toHaveLength(20);
      expect(view.logLines.every(({ text }) => text.endsWith("ok fine"))).toBe(true);
      expect(view.notOkLines.map(({ text }) => text)).toEqual([expect.stringContaining("error early")]);
    });

    it("says at which stage a run that was not ok ended, when there is one", () => {
      const view = logged([
        { status: "ok", repo: "a", stage: "review" }, { status: "error", repo: "b", stage: "-" },
        { status: "error", repo: "c", stage: "" }, { status: "error", repo: "d", code: "failed", dur: "9s", stage: "preflight" },
      ]);
      expect(view.notOkLines[0]?.text).toMatch(/ error d failed 9s stage: preflight$/);
      expect(view.logLines[0]).toEqual(view.notOkLines[0]);
      expect(view.logLines.slice(1).some(({ text }) => text.includes("stage"))).toBe(false);
    });

    const OLDER = ", older runs are not shown";
    const error = { status: "error" };
    it.each<[string, Fields[], boolean, string]>([
      ["a whole log", [error, ...okRuns(86)], false, "1 of the last 87 runs logged was not ok"],
      ["a partial answer", [error, error, error, ...okRuns(84)], true, `3 of the last 87 runs logged were not ok${OLDER}`],
      ["99 lines", okRuns(99), false, "No run that was not ok in the last 99 log lines"],
      ["100 lines", okRuns(100), false, `No run that was not ok in the last 100 log lines${OLDER}`],
      ["100 lines with a failure", [error, ...okRuns(99)], false, `1 of the last 100 runs logged was not ok${OLDER}`],
      ["none in a partial answer", okRuns(5), true, `No run that was not ok in the last 5 log lines${OLDER}`],
      ["an empty log", [], false, "No run that was not ok in the last 0 log lines"],
    ])("says how much was looked at: %s", (_name, all, partial, summary) => {
      expect(logged(all, partial).logSummary).toBe(summary);
    });

    it("counts nothing when the log could not be read", () => {
      const view = runView(run({ log: { ok: false, error: { code: "unsafe_path", message: "bad" } } }));
      expect(view).toMatchObject({ logNote: "Log unavailable: bad", logSummary: null, logLines: [], notOkLines: [] });
    });
  });

  describe("by task", () => {
    type Fields = Record<string, string>;
    // Given oldest first, a minute apart, as the server sends them.
    const view = (all: Fields[]) => runView(run({ log: { ok: true, data: { size: 9, partial: false,
      entries: all.map((fields, n) => ({ time: `2026-11-23T03:${String(10 + n).padStart(2, "0")}:00`, fields })) } } }));
    const runs = (repo: string, ...statuses: string[]): Fields[] => statuses.map((status) => ({ repo, task: "audit", status }));
    const lines = (all: Fields[]) => view(all).taskLines.map(({ text }) => text);

    it("gives five runs of one task one line with the right counts", () => {
      expect(view(runs("sample", "ok", "ok", "error", "ok", "ok")).taskLines)
        .toEqual([{ text: "sample/audit: last ok 11-23 03:14, 4 of 5 ok", tone: "success" }]);
    });

    it("counts the newest failures in a row from two", () => {
      expect(view(runs("sample", "ok", "error", "error", "error")).taskLines)
        .toEqual([{ text: "sample/audit: last error 11-23 03:13, 1 of 4 ok, not ok 3 times in a row", tone: "danger" }]);
      expect(lines(runs("sample", "error", "ok", "error"))).toEqual(["sample/audit: last error 11-23 03:12, 1 of 3 ok"]);
    });

    it("does not let a skipped run break a row of failures, and counts it apart", () => {
      expect(view(runs("sample", "error", "skipped", "error", "skipped")).taskLines)
        .toEqual([{ text: "sample/audit: last error 11-23 03:12, 0 of 2 ok, not ok 2 times in a row, 2 skipped", tone: "danger" }]);
      expect(view(runs("sample", "skipped", "skipped")).taskLines).toEqual([{ text: "sample/audit: only skipped runs", tone: "muted" }]);
    });

    it("gives entries without a repo only the last line", () => {
      expect(view([{ status: "skipped", code: "lock" }, { status: "error", repo: "-" }, { status: "ok", repo: "" }]).taskLines)
        .toEqual([{ text: "No repo named: 3 runs", tone: "muted" }]);
      expect(lines([{ status: "skipped" }, ...runs("sample", "error")]))
        .toEqual(["sample/audit: last error 11-23 03:11, 0 of 1 ok", "No repo named: 1 run"]);
    });

    it("groups an entry with a repo and no task under the repo alone", () => {
      expect(lines([{ repo: "sample", status: "ok" }, { repo: "sample", task: "-", status: "ok" }, ...runs("sample", "ok")]))
        .toEqual(["sample/audit: last ok 11-23 03:12, 1 of 1 ok", "sample: last ok 11-23 03:11, 2 of 2 ok"]);
    });

    it("counts an unknown or missing status as not ok, muted", () => {
      expect(view(runs("sample", "exploded", "exploded")).taskLines)
        .toEqual([{ text: "sample/audit: last exploded 11-23 03:11, 0 of 2 ok, not ok 2 times in a row", tone: "muted" }]);
      expect(lines([{ repo: "sample", task: "audit" }])).toEqual(["sample/audit: last ? 11-23 03:10, 0 of 1 ok"]);
    });

    it("puts failing tasks first, the longest row first, then the newest, ties by name, the same on every poll", () => {
      const all = [
        ...runs("old-ok", "ok"), ...runs("long", "error", "error"), ...runs("only-skipped", "skipped"), ...runs("new-ok", "ok"),
        ...runs("a-short", "error"), ...runs("b-short", "error"),
      ];
      const order = ["long", "a-short", "b-short", "new-ok", "only-skipped", "old-ok"].map((name) => `${name}/audit`);
      const names = () => lines(all).map((text) => text.split(":")[0]);
      expect(names()).toEqual(order);
      expect(names()).toEqual(order);
    });

    it("breaks a tie in time between tasks that are not failing by name", () => {
      const entries = ["a", "b"].map((repo) => ({ time: "2026-11-23T03:10:00", fields: { repo, status: "ok" } }));
      const tied = runView(run({ log: { ok: true, data: { size: 9, partial: false, entries } } }));
      expect(tied.taskLines.map(({ text }) => text.split(":")[0])).toEqual(["a", "b"]);
    });

    it("has no lines when the log could not be read", () => {
      expect(runView(run({ log: { ok: false, error: { code: "unsafe_path", message: "bad" } } })).taskLines).toEqual([]);
    });
  });

  it("shows section errors instead of values", () => {
    const view = runView(run({ queue: { ok: false, error: { code: "malformed", message: "bad" } } }));
    expect(view.queue).toMatchObject({ text: "Queue unavailable: bad", tone: "danger" });
  });
});
