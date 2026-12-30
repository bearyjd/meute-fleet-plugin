import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  extractFindingExcerpt, parseFindings, parseHealth, parseLockInfo, parseLogLine, parsePlanMarks, parsePlanQueue,
  parseReadiness, pyStrip,
} from "../server/parsers";
import { redactPaths } from "../shared/validate";

const fixture = (name: string) => readFileSync(join(__dirname, "fixtures", name), "utf8");
const ROOT = "/tmp/some/meute root";
const NONE: ReadonlySet<string> = new Set();

describe("parseFindings (real captured `findings --all --json`)", () => {
  it.each([
    ["app/[id]/srv/meute/reports/a.md:12", "app/[id]<path>:12"],
    ["x>/srv/meute/a.ts", "x><path>"],
    ["x*/run/user/1/sock", "x*<path>"],
    ["x]/srv/meutex/a.ts", "x]/srv/meutex/a.ts"],
    ["app/[id]/page.tsx:3", "app/[id]/page.tsx:3"],
  ])("hides a configured path even straight after a folder-like character: %j", (location, shown) => {
    const raw = JSON.stringify([{ id: "a/b#1", report: "a/b", n: 1, repo: "a", severity: "LOW", title: "t", state: "new", location, pr: "" }]);
    expect(parseFindings(raw, "", ["/srv/meute", "/run/user/1"])).toMatchObject({ ok: true, data: { findings: [{ location: shown }] } });
  });
  const located = (location: string, known: readonly string[]) => {
    const raw = JSON.stringify([{ id: "a/b#1", report: "a/b", n: 1, repo: "a", severity: "LOW", title: "t", state: "new", location, pr: "" }]);
    const result = parseFindings(raw, "", known);
    return result.ok ? result.data.findings[0]?.location : undefined;
  };
  it.each([[286], [289], [292], [298]])("redacts a configured path before it cuts a long location, at offset %i", (length) => {
    const before = `${"a".repeat(length)}]`;
    const full = `${before}<path>`;
    expect(located(`${before}/srv/meute/reports/x.md`, ["/srv/meute"])).toBe(full.length > 300 ? `${full.slice(0, 300)}…` : full);
  });
  it("shows nothing of a location too long to be one", () => {
    expect(located(`x]/srv/meute/${"a".repeat(5000)}`, ["/srv/meute"])).toBe("…");
  });
  it.each([".", "#", "?", "*", "!", "=", "-", "\\", ".bak/x", "-old/x", "#L3", "~", "+"])(
    "hides a configured path that %j follows", (tail) => {
      expect(located(`x]/srv/meute${tail}`, ["/srv/meute"])).toBe("x]<path>");
    });
  it.each(["x]/srv//meute/a.ts", "x]/srv/./meute/a.ts", "x]//srv/meute", "x]/srv/.//./meute:3"])(
    "hides a configured path written with extra slashes: %j", (location) => {
      expect(located(location, ["/srv/meute"])).toBe(location.endsWith(":3") ? "x]<path>:3" : "x]<path>");
    });
  it.each([
    "src/app/page.tsx:3", "src/app.ts", "my-app/app", "./app/page.tsx", "../app/x",
    "https://github.com/o/r/blob/main/app/x.ts#L3", "https://app.example.com/x", "http://app/x", "see https://app",
  ])("keeps a relative path or web address that holds a one-folder configured path: %j", (location) => {
    expect(located(location, ["/app"])).toBe(location);
  });
  // Quadratic scanning takes many seconds here and linear a few milliseconds, so the limit holds on a busy host.
  it.each(["/", "/./"])("stays quick on long runs of %j", (run) => {
    const roots = ["/srv/meute", "/srv/record/r.json", "/srv/policy/p.json", "/run/user/1"];
    const location = `x]${run.repeat(Math.floor(4000 / run.length))}`;
    const row = { id: "a/b#1", report: "a/b", n: 1, repo: "a", severity: "LOW", title: "t", state: "new", location, pr: "" };
    const raw = JSON.stringify(Array.from({ length: 500 }, () => row));
    const prose = run.repeat(Math.floor(6100 / run.length));
    const began = process.cpuUsage();
    parseFindings(raw, "", roots);
    for (let i = 0; i < 330; i += 1) redactPaths(prose, ["/srv/meute"]);
    const spent = process.cpuUsage(began);
    expect((spent.user + spent.system) / 1000).toBeLessThan(2500);
  }, 60_000);
  it.each([
    "app/[slug]/app-shell.tsx", "src/[x]/app.config.ts", "x/./app", "x]/app.bak", "x]/app-old/a", "x]/app@2x.png",
  ])("keeps a name that only starts like a one-folder configured path: %j", (location) => {
    expect(located(location, ["/app"])).toBe(location);
  });
  it.each([
    ["x]/app.", "x]<path>"], ["x]/app#L3", "x]<path>"], ["x]/app?a=1", "x]<path>"], ["x]/app\\b", "x]<path>"],
    ["x]/app-", "x]<path>"], ["x]/./app", "x]<path>"], ["x]//app/a", "x]<path>"],
  ])("hides a one-folder configured path that only marks follow: %j", (location, shown) => {
    expect(located(location, ["/app"])).toBe(shown);
  });
  it("still hides a configured path of two folders straight after a word", () => {
    expect(located("at/srv/meute/a.ts", ["/srv/meute"])).toBe("at<path>");
  });
  it.each([
    ["/app/x.ts:3", "<path>:3"], ["see /app.", "see <path>"], ["x]/app/x", "x]<path>"], ["x>/app", "x><path>"],
    ["x*/app*", "x*<path>"], ["a//app/x", "a/<path>"], ["file:///app/x", "file:<path>"],
  ])("still hides an absolute one-folder configured path: %j", (location, shown) => {
    expect(located(location, ["/app"])).toBe(shown);
  });
  it("parses the real output", () => {
    const result = parseFindings(fixture("captured/findings-all.json"), "");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.findings).toHaveLength(4);
    const critical = result.data.findings.find((f) => f.severity === "CRITICAL");
    expect(critical).toMatchObject({ id: "other/audit-2026-11-21#2", repo: "other", state: "dismissed", n: 2 });
    expect(result.data.findings.find((f) => f.id.startsWith("other/") && f.n === 1)?.title).toBe("Café token compared with == (naïve)");
  });

  it("tolerates unknown fields", () => {
    const raw = JSON.stringify([{ id: "a/b#1", report: "a/b", n: 1, repo: "a", severity: "LOW", title: "t", state: "new", future: { x: 1 } }]);
    expect(parseFindings(raw, "").ok).toBe(true);
  });

  it.each([
    ["not json", "{nope"], ["an object", "{}"], ["a string", '"x"'], ["empty", ""],
    ["wrong types", JSON.stringify([{ id: 5 }])], ["missing fields", JSON.stringify([{ id: "a/b#1" }])],
    ["null item", "[null]"], ["n float", JSON.stringify([{ id: "a/b#1", report: "r", n: 1.5, repo: "a", severity: "L", title: "t", state: "new" }])],
  ])("returns a structured malformed error for %s", (_name, raw) => {
    const result = parseFindings(raw, "");
    expect(result).toMatchObject({ ok: false, error: { code: "malformed" } });
  });

  it("counts skipped reports from stderr and sanitizes text", () => {
    const raw = JSON.stringify([{ id: "a/b#1", report: "a/b", n: 1, repo: "a", severity: "LOW", title: "bad \u001b[31mred\u001b[0m \u0007title", state: "new" }]);
    const result = parseFindings(raw, "meute: skipping reports/x/y.md: unreadable\nmeute: skipping z\nother\n");
    expect(result.ok && result.data.skipped).toBe(2);
    expect(result.ok && result.data.findings[0]?.title).toBe("bad red title");
  });

  it.each([
    ["/home/op/repo/src/db.py:42", "<path>:42"], [`${ROOT}/repos/a/db.py:42`, "<path>:42"],
    ["src/db.py:42", "src/db.py:42"], ["./src/db.py:42-50", "./src/db.py:42-50"], ["Makefile:3", "Makefile:3"], ["", ""],
    // Relative paths with brackets, spaces and non-ASCII letters are kept whole.
    ["app/[id]/page.tsx:3", "app/[id]/page.tsx:3"], ["app/(shop)/[[...slug]]/page.tsx:3", "app/(shop)/[[...slug]]/page.tsx:3"],
    ["[locale]/page.tsx:3", "[locale]/page.tsx:3"], ["src/My Café/db.py:42", "src/My Café/db.py:42"],
    // Absolute ones are replaced whole, configured or not.
    ["/home/op/Private Project/src/db.py:42", "<path>:42"], ["/home/op/Private Project/src/db.py", "<path>"],
    ["/home/op/app/[id]/page.tsx:3:7", "<path>:3:7"], [`${ROOT}/Private Project/db.py:42-50`, "<path>:42-50"],
    ["src/a.py:1, /home/op/Private Project/b.py:2", "src/a.py:1, <path>:2"], ["`/home/op/My App/b.py:2`", "`<path>:2"],
    ["/home/op/a:1/My App/b.py:2", "<path>:2"], ["/home/op/a.py:1, src/b.py:2", "<path>"],
    ...["src/c#/Program.cs:3", "src/*/index.ts:3", "src/**/*.ts", "reports/<repo>/x.md:2", "docs/🚀/x.md:1", "src//db.py:3", "a&/b!/c~/d.ts:1"]
      .map((path): [string, string] => [path, path]),
    // Meute's GitHub triage writes a web address here: not a host path. A path after one still is.
    ["octo/widgets#12 (issue), https://github.com/octo/widgets/issues/12", "octo/widgets#12 (issue), https://github.com/octo/widgets/issues/12"],
    ["https://h.example:8080/x, /home/op/a.py:3", "https://h.example:8080/x, <path>:3"], ["https://h.example/?f=/home/op/a", "https://h.example/?f=<path>"],
    ["file:///home/op/a.py:3", "file:<path>:3"], ["https:///home/op/a", "https:<path>"], ["//home/op/a", "<path>"], ["-/home/op/a", "-<path>"],
    ["(/home/op/a.py:3)", "(<path>:3"], ["see:/home/op/a", "see:<path>"], ["HTTPS://github.com/o/r/issues/1", "HTTPS://github.com/o/r/issues/1"],
    ...["“", "‘", "«", "• ", "•", "：", "（", "a -> ", "a->"].map((before): [string, string] => [`${before}/home/op/a.py:3`, `${before}<path>:3`]),
    // Every character that can stand before an absolute path, without a space. After a closing quotation mark it cannot be
    // told from a folder name that ends in one, so what may be a host path is hidden there too.
    ...[..." \t\u00a0([{<\"'`,;:=|→–—“”„‘’‚«»‹›•·（［｛【「『，；：｜＝", "->"].map((before): [string, string] => [`a${before}/x/b.py:3`, `a${before}<path>:3`]),
    ...["-", "+", "%", "~", "@"].flatMap((before): Array<[string, string]> => [[`${before}/x/b.py`, `${before}<path>`], [`a${before}/x/b.py`, `a${before}/x/b.py`]]),
    ["docs/“x”/a.md", "docs/“x”<path>"],
    // Other opening brackets and quotes, separators and arrows: a host path after one is hidden too.
    ...[..."〈《〔〖〘〚⟨⟦｢⌈﹙༺‛‟＂＇｀、。､｡︰！？‒―‣◦▪・‖¦⇐⇒⇿➔➜➾⟰⟶⟿", "=>"]
      .map((before): [string, string] => [`a${before}/x/b.py:3`, `a${before}<path>:3`]),
    // Cleaned first, then redacted.
    ...["\u000b", "\f", "\u0085"].map((end): [string, string] => [`a${end}/x/b.py:3`, "a <path>:3"]),
    ["\u200b/home/op/a", "<path>"], ["a\u200b /home/op/a", "a <path>"],
    ["a → /home/op/b", "a → <path>"],
    // Where an absolute path ends cannot be told, and a relative path may hold the name of a configured one.
    ["/home/op/run:42 notes/src/db.py:7", "<path>"], [`infra${ROOT}/a.py:1`, `infra${ROOT}/a.py:1`],
  ])("replaces an absolute path in a location and keeps a relative one: %j", (location, shown) => {
    const pr = "https://github.com/a/b/pull/7";
    const raw = JSON.stringify([{ id: "a/b#1", report: "a/b", n: 1, repo: "a", severity: "LOW", title: "t", state: "new", location, pr }]);
    // `pr` is not redacted: the client decides whether it is shown.
    expect(parseFindings(raw, "")).toMatchObject({ ok: true, data: { findings: [{ location: shown, pr }] } });
  });
});

describe("parseReadiness (real captured `readiness validate`)", () => {
  it("ready: exit 0, every check passed", () => {
    const result = parseReadiness(0, fixture("captured/readiness-ready.json"), ROOT);
    expect(result.ok && result.data.verdict).toBe("ready");
    expect(result.ok && result.data.checks.every((c) => c.status === "passed")).toBe(true);
    expect(result.ok && result.data.scope).toMatchObject({ repo: "sample" });
  });

  it("pending: exit 1 and the pending checks are kept", () => {
    const result = parseReadiness(1, fixture("captured/readiness-pending.json"), ROOT);
    expect(result.ok && result.data.verdict).toBe("pending");
    expect(result.ok && result.data.checks.filter((c) => c.status === "pending")).toHaveLength(5);
  });

  it("invalid: exit 2 and the host path in detail is redacted", () => {
    const raw = fixture("captured/readiness-invalid.json");
    expect(raw).toMatch(/\/tmp\//); // the real capture does contain a host path
    const result = parseReadiness(2, raw, ROOT);
    expect(result.ok && result.data.verdict).toBe("invalid");
    expect(JSON.stringify(result)).not.toMatch(/\/tmp\//);
  });

  it("never reports ready when the exit code and the status disagree", () => {
    for (const [code, file] of [[0, "pending"], [0, "invalid"], [1, "ready"], [2, "ready"], [2, "pending"], [1, "invalid"]] as const) {
      const result = parseReadiness(code, fixture(`captured/readiness-${file}.json`), ROOT);
      expect(result.ok).toBe(false);
    }
  });

  it("never reports ready when a check did not pass, even with exit 0 and status ready", () => {
    const body = JSON.parse(fixture("captured/readiness-ready.json"));
    body.checks[3].status = "pending";
    const result = parseReadiness(0, JSON.stringify(body), ROOT);
    expect(result.ok).toBe(false);
  });

  it("never reports ready with zero checks (fail closed: no checks reported is unknown)", () => {
    const result = parseReadiness(0, JSON.stringify({ version: 1, status: "ready", checks: [] }), ROOT);
    expect(result).toMatchObject({ ok: false, error: { code: "malformed" } });
    expect(!result.ok && result.error.message).toMatch(/no checks/);
  });

  it("rejects an unknown version and malformed payloads", () => {
    const body = JSON.parse(fixture("captured/readiness-ready.json"));
    body.version = 2;
    expect(parseReadiness(0, JSON.stringify(body), ROOT)).toMatchObject({ ok: false, error: { code: "unsupported_version" } });
    for (const raw of ["", "nope", "[]", "{}", JSON.stringify({ version: 1 }), JSON.stringify({ version: 1, status: "ready", checks: "x" })]) {
      expect(parseReadiness(0, raw, ROOT)).toMatchObject({ ok: false, error: { code: "malformed" } });
    }
  });

  it("tolerates unknown fields in checks and top level", () => {
    const body = JSON.parse(fixture("captured/readiness-ready.json"));
    body.future = 1;
    body.checks[0].extra = { a: 1 };
    expect(parseReadiness(0, JSON.stringify(body), ROOT).ok).toBe(true);
  });
});

describe("parseHealth", () => {
  it("empty output with exit 0 is healthy", () => {
    expect(parseHealth(0, "", "", ROOT)).toEqual({ ok: true, data: { state: "healthy", problems: [] } });
  });

  it("exit 0 with stderr noise is unknown, never healthy (fail closed)", () => {
    const result = parseHealth(0, "", "lib/timers.sh: line 56: USER: unbound variable\n", ROOT);
    expect(result.ok && result.data.state).toBe("unknown");
  });

  it("real unhealthy output: exit 1 and the problem lines", () => {
    const result = parseHealth(1, fixture("captured/health-unhealthy.txt"), "", ROOT);
    expect(result.ok && result.data.state).toBe("unhealthy");
    expect(result.ok && result.data.problems).toHaveLength(2);
    expect(result.ok && result.data.problems[0]).toMatch(/no run logged/);
  });

  it("exit 1 without any reason, or output with exit 0, are not healthy", () => {
    expect(parseHealth(1, "", "", ROOT)).toMatchObject({ ok: true, data: { state: "unknown" } });
    expect(parseHealth(0, "something is wrong\n", "", ROOT)).toMatchObject({ ok: true, data: { state: "unhealthy" } });
  });

  it("redacts host paths, strips escapes, caps lines", () => {
    const raw = `${"problem at /home/op/secret/path \u001b[31mred\u001b[0m\n".repeat(80)}`;
    const result = parseHealth(1, raw, "", ROOT);
    expect(result.ok && result.data.problems.length).toBe(50);
    expect(JSON.stringify(result)).not.toContain("/home/op");
    expect(JSON.stringify(result)).not.toContain("[31m");
  });
});

describe("run status parsers", () => {
  it("parses the real lock-info format", () => {
    const lock = parseLockInfo(fixture("meute-root/state/lock-info"));
    expect(lock).toMatchObject({ ok: true, data: { state: "info", pid: 4242, slot: "daily", key: "sample/audit" } });
  });

  it("reports liveness for this process and a dead pid", () => {
    const alive = parseLockInfo(`pid=${process.pid} started=x slot=daily key=-`);
    expect(alive.ok && alive.data.state === "info" && alive.data.alive).toBe(true);
    const dead = parseLockInfo("pid=2147483646 started=x slot=daily key=-");
    expect(dead.ok && dead.data.state === "info" && dead.data.alive).toBe(false);
  });

  it.each([
    "fake_pid=4242 started=x slot=daily key=-", "started=x pid=4242 slot=daily key=-",
    " pid=4242 started=x slot=daily key=-", "note\npid=4242 started=x slot=daily key=-",
    "pid=4242 xstarted=x slot=daily key=-", "pid=4242 started=x xslot=daily key=-", "pid=4242 started=x slot=daily xkey=-",
  ])("reads lock-info only as meute writes it: %j", (raw) => {
    expect(parseLockInfo(raw)).toMatchObject({ ok: false, error: { code: "malformed" } });
  });

  it("a key= or pid= inside another value is not read as that field", () => {
    const lock = parseLockInfo("pid=4242 started=pid=7 slot=key=no key=repo/task pid=9\n");
    expect(lock).toMatchObject({ ok: true, data: { pid: 4242, startedAt: "pid=7", slot: "key=no", key: "repo/task" } });
  });

  it("a line break inside a log field stays on one line", () => {
    const entry = parseLogLine("2026-11-24T03:17:01\r+00:00\tstatus=ok\rfake\trepo=a\r\nb\u2028c\u2029d\tdur=9s\r");
    expect(entry).toEqual({ time: "2026-11-24T03:17:01 +00:00", fields: { status: "ok fake", repo: "a b c d", dur: "9s" } });
  });

  it("reads the plan queue entry by entry and counts what it cannot read", () => {
    const raw = JSON.stringify({ entries: [1, null, { task: "x" }, { name: 5 }, { name: "a", task: 2 }, { name: "ok", task: "audit" }] });
    expect(parsePlanQueue(raw, NONE)).toEqual({ ok: true, data: { present: true, size: 6, names: ["ok/audit"], unreadable: 5, attempted: 0 } });
    const odd = JSON.stringify({ entries: [[], ["a"], "name", true, {}, { name: null }, { name: "a", task: null }, { name: "bare", extra: 1 }] });
    expect(parsePlanQueue(odd, NONE)).toEqual({ ok: true, data: { present: true, size: 8, names: ["bare"], unreadable: 7, attempted: 0 } });
  });

  it("keeps a queue name on one line, without escape sequences or host paths, and spaces as they are", () => {
    const names = ["a\nNo run holds\u2028the lock", "a\r\nb", "a\u001b[31mb\u202e", "/home/op/secret", "x\u000b/home/op/secret", "a  b", "x".repeat(500)];
    const queue = parsePlanQueue(JSON.stringify({ entries: names.map((name) => ({ name, task: "audit" })) }), NONE);
    expect(queue.ok && queue.data.names).toEqual([
      "a No run holds the lock/audit", "a b/audit", "ab/audit", "<path>", "x <path>", "a  b/audit", `${"x".repeat(120)}…`,
    ]);
  });

  it("does not name a queue entry whose name is blank, or blank once it is cleaned", () => {
    const blank = ["", " ", "\n", "\u200b", "\u001b[31m\u001b[0m", " \u2060\u000b"].map((name) => ({ name, task: "audit" }));
    expect(parsePlanQueue(JSON.stringify({ entries: [...blank, { name: "ok", task: "" }, { name: "\u200b.x" }] }), NONE))
      .toEqual({ ok: true, data: { present: true, size: 8, names: ["ok", ".x"], unreadable: 6, attempted: 0 } });
  });

  it("hides a configured path in a queue name whole, spaces included", () => {
    const queue = parsePlanQueue(JSON.stringify({ entries: [{ name: `x${ROOT}/repos`, task: "audit" }] }), NONE, [ROOT]);
    expect(queue.ok && queue.data.names).toEqual(["x<path>"]);
  });

  it("counts and names only the queue entries Meute has not attempted, by its own key", () => {
    const entries = [["a", "audit"], ["a", "docs"], ["b", "audit"], ["c", "audit"], ["d", undefined]].map(([name, task]) => ({ name, task }));
    const marks = parsePlanMarks("plan/a/audit\t2026-12-24T08:00:00+00:00\nplan/b/audit\tmissing\nplan/c/audit\t\nplan/c/audit\tlater\nplan/gone/x\t1\nplan/A/docs\t1\n");
    expect(parsePlanQueue(JSON.stringify({ entries: [...entries, 7] }), marks)).toEqual({
      ok: true, data: { present: true, size: 6, names: ["a/docs", "c/audit", "d"], unreadable: 1, attempted: 2 },
    });
    expect(parsePlanQueue(JSON.stringify({ entries }), null)).toMatchObject({ ok: true, data: { size: 5, attempted: null, names: ["a/audit", "a/docs", "b/audit", "c/audit", "d"] } });
  });

  it.each(["garbage", "plan/a/audit", "plan/a/audit 1", "daily\tx", "plan/a/b\t1\nhalf a li", "\tx"])("does not read plan marks of another shape: %j", (raw) => {
    expect(parsePlanMarks(raw)).toBeNull();
  });
  it("an empty plan marks file marks nothing", () => expect(parsePlanMarks("")).toEqual(NONE));

  it("shows the size and a bounded number of names of a very long queue", () => {
    const entries = [...Array.from({ length: 10_001 }, (_, n) => ({ name: `r${n}` })), 7];
    const queue = parsePlanQueue(JSON.stringify({ entries }), NONE);
    expect(queue).toMatchObject({ ok: true, data: { size: 10_002, unreadable: 1 } });
    expect(queue.ok && queue.data.names).toEqual(Array.from({ length: 20 }, (_, n) => `r${n}`));
  });

  it.each(["", "garbage", "pid=abc started=x", "pid=-5"])("does not read a lock-info of another shape: %j", (raw) => {
    expect(parseLockInfo(raw)).toMatchObject({ ok: false, error: { code: "malformed" } });
  });

  // The whole line shape, so that the pid guards are what refuses each value.
  it.each(["", "abc", "-5", "1.5e3", "0x10", "0", "1", "9".repeat(40)])("never probes a hostile pid: %j", (pid) => {
    const kill = vi.spyOn(process, "kill").mockImplementation(() => true);
    try {
      const lock = parseLockInfo(`pid=${pid} started=x slot=daily key=-\n`);
      expect(lock).toMatchObject({ ok: true, data: { state: "info", pid: null, alive: null } });
      expect(kill).not.toHaveBeenCalled();
    } finally {
      kill.mockRestore();
    }
  });

  it("parses real log lines into whitelisted fields", () => {
    const lines = fixture("meute-root/state/log").split("\n").filter(Boolean);
    const entry = parseLogLine(lines[1] ?? "");
    expect(entry).toMatchObject({ time: "2026-11-24T03:17:01+00:00", fields: { status: "error", repo: "other", code: "failed", dur: "9s" } });
    expect(entry?.fields).not.toHaveProperty("image");
    expect(parseLogLine("")).toBeNull();
    expect(parseLogLine("\tstatus=ok")).toBeNull();
  });

  it("parses the plan queue and tolerates unknown fields; hides host paths", () => {
    const queue = parsePlanQueue(fixture("meute-root/state/plan-queue.json"), NONE);
    expect(queue).toMatchObject({ ok: true, data: { present: true, size: 2, names: ["sample/audit", "other/docs"] } });
    expect(JSON.stringify(queue)).not.toContain("/home/op");
    for (const raw of ["", "nope", "[]", "null", "5", "{}", '{"entries":5}', '{"entries":{"length":1}}']) {
      expect(parsePlanQueue(raw, NONE)).toMatchObject({ ok: false, error: { code: "malformed" } });
    }
  });
});

describe("extractFindingExcerpt (mirrors lib/inbox.py finding_body)", () => {
  const report = fixture("meute-root/reports/sample/audit-2026-11-20.md");

  it("slices the n-th finding from its heading to the next", () => {
    const first = extractFindingExcerpt(report, 1);
    expect(first).toMatchObject({ ok: true, data: { severity: "HIGH", title: "SQL built by string concatenation" } });
    expect(first.ok && first.data.excerpt).toContain("src/db.py:42");
    expect(first.ok && first.data.excerpt).not.toContain("Unused import");
  });

  it("the last finding stops at the next top-level section", () => {
    const last = extractFindingExcerpt(report, 2);
    expect(last.ok && last.data.excerpt).toContain("Unused import");
    expect(last.ok && last.data.excerpt).not.toContain("Two findings");
  });

  it("keeps markup as inert text", () => {
    const first = extractFindingExcerpt(report, 1);
    expect(first.ok && first.data.excerpt).toContain("<script>alert(1)</script>");
  });

  it("rejects an out-of-range n", () => {
    for (const n of [0, 3, -1, 1.5, Number.NaN]) {
      expect(extractFindingExcerpt(report, n)).toMatchObject({ ok: false });
    }
  });

  it("handles CRLF, front matter and caps the excerpt", () => {
    const big = `---\r\nrepo: x\r\n---\r\n## Findings\r\n\r\n### [LOW] t\r\n${"y".repeat(50_000)}\r\n`;
    const result = extractFindingExcerpt(big, 1);
    expect(result.ok && result.data.truncated).toBe(true);
    expect(result.ok && result.data.excerpt.length).toBeLessThanOrEqual(16_001);
    expect(result.ok && result.data.excerpt).not.toContain("\r");
  });
});

describe("pyStrip", () => {
  it("strips what Python's str.strip() does, at both ends only", () => {
    const spaces = "\t\n\v\f\r\u001c\u001f \u0085\u00a0\u1680\u2000\u200a\u2028\u2029\u202f\u205f\u3000";
    expect(pyStrip(`${spaces}a${spaces}b${spaces}`)).toBe(`a${spaces}b`);
    expect([pyStrip(""), pyStrip(spaces), pyStrip("a")]).toEqual(["", "", "a"]);
    expect(pyStrip("\u200b\ufeffa\u200b")).toBe("\u200b\ufeffa\u200b"); // not spaces for Python; JavaScript's trim takes \ufeff
  });

  it("takes no longer than the text is long for a run of spaces inside a title", () => {
    const start = performance.now();
    const found = extractFindingExcerpt(`### [LOW] a${" ".repeat(100_000)}b\n`, 1);
    expect(performance.now() - start).toBeLessThan(1_000); // several seconds when every space starts a new try
    expect(found).toMatchObject({ ok: true, data: { title: `a${" ".repeat(299)}…` } });
  });
});
