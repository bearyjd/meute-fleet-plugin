// The Results view's server half: the command is read-only with fixed argv, Meute's output is untrusted and read
// row by row, nothing reads as green without a PR, and (with MEUTE_SOURCE_DIR) the real `meute results --json`
// is run against the fixture files Meute's own tests use. Fixtures: tests/fixtures/meute-results/ are copies of
// Meute ec8a523 tests/fixtures/results/; tests/fixtures/captured/results*.json were captured from that Meute's CLI.
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import contribute from "../index.server";
import { ResultsDataSchema, resultsRpc } from "../shared/contracts";
import { isGithubPullUrl, isHeadSha, MAX_RESULTS } from "../shared/results";
import { listResults } from "../server/fleet";
import { parseResults } from "../server/parsers";
import { ALLOWLIST, runAllowlisted } from "../server/runner";
import { copyRealMeute, FIXTURES, hashTree, makeFixtureRoot, makeSandbox, realMeuteSource, RECORD_ARGS, type FixtureRoot, type Sandbox } from "./helpers";

const captured = (name: string) => readFileSync(join(FIXTURES, "captured", name), "utf8");
const EXPECTED = JSON.parse(readFileSync(join(FIXTURES, "meute-results", "expected.json"), "utf8")) as { results: Array<Record<string, unknown>> };
const H = "a".repeat(40);
const row = (over: Record<string, unknown> = {}) => ({
  key: "alpha/t-1", repo: "alpha", ticket: "t-1", phase: "published", stage: "done", outcome: "published", verdict: "approve",
  reviewed_head: H, branch: "meute/t-1", pr_url: "https://github.com/alpha/repo/pull/12", checks: "pass", updated: "2026-12-14T03:00:00+00:00", ...over,
});
const doc = (rows: unknown[], over: Record<string, unknown> = {}) => JSON.stringify({ schema: 1, truncated: false, results: rows, ...over });
const parse = (text: string) => parseResults(text, ["/meute root"]);
const rowsOf = (text: string) => {
  const result = parse(text);
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
};

let box: Sandbox | FixtureRoot | undefined;
afterEach(() => {
  box?.cleanup();
  box = undefined;
});

describe("the command", () => {
  it("is one fixed read-only argv with no parameters", () => {
    expect(ALLOWLIST.results_list.argv).toEqual(["results", "--json", "--limit", "200"]);
    expect(ALLOWLIST.results_list.slots).toEqual({});
    expect(ALLOWLIST.results_list.okExitCodes).toEqual([0]);
    expect(MAX_RESULTS).toBe(200);
  });

  it("refuses any parameter", async () => {
    box = makeSandbox("true");
    expect(await runAllowlisted(box.config, "results_list", { limit: "1" })).toMatchObject({ ok: false, code: "invalid_input" });
    expect(await runAllowlisted(box.config, "results_list", { "--root": "/x" })).toMatchObject({ ok: false, code: "invalid_input" });
  });

  it("spawns exactly `meute results --json --limit 200` and nothing else", async () => {
    box = makeSandbox(`${RECORD_ARGS}\necho '{"schema":1,"results":[],"truncated":false}'`);
    expect(await listResults(box.config)).toMatchObject({ ok: true, data: { results: [], truncated: false, unreadable: 0 } });
    const args = readFileSync(box.argsFile, "utf8").split("\0\n").filter(Boolean).map((line) => line.split("\0"));
    expect(args).toEqual([["results", "--json", "--limit", "200"]]);
  });
});

describe("real Meute output (captured at ec8a523)", () => {
  it("reads every row of the documented fixture, in Meute's order", () => {
    const data = rowsOf(captured("results.json"));
    expect(ResultsDataSchema.safeParse(data).success).toBe(true);
    expect(data.unreadable).toBe(0);
    expect(data.truncated).toBe(false);
    expect(data.results).toHaveLength(EXPECTED.results.length);
    expect(data.results.map((r) => r.key)).toEqual(EXPECTED.results.map((r) => r["key"]));
    const by = Object.fromEntries(data.results.map((r) => [r.ticket, r]));
    expect(by["t-published"]).toMatchObject({
      phase: "published", stage: "done", outcome: "published", verdict: "approve", checks: "pass",
      reviewedHead: "1".repeat(40), prUrl: "https://github.com/alpha/repo/pull/12", branch: "meute/t-published", updated: "2026-12-14T03:00:00+00:00",
    });
    // Awaiting the review of its head: no verdict. A legacy row: no head. A checks value is never kept without a PR.
    expect(by["t-legacy"]).toMatchObject({ stage: "review", verdict: null, reviewedHead: null, updated: null, prUrl: null, checks: "none" });
    expect(by["t-moved"]).toMatchObject({ stage: "publish", prUrl: null, checks: "none" });
    expect(by["t-odd"]).toMatchObject({ prUrl: null, checks: "none" });
    expect(by["t-blocked"]).toMatchObject({ outcome: "blocked", verdict: null });
    expect(by["t-approved"]).toMatchObject({ outcome: "approved", prUrl: null });
    expect(by["t-inflight"]).toMatchObject({ stage: "resolve", verdict: "changes", outcome: null });
  });

  it("the odd ticket's branch had an escape byte in Meute's state file: none reaches the answer", () => {
    expect(captured("results.json")).not.toContain("\\u001b");
    const odd = rowsOf(captured("results.json")).results.find((r) => r.ticket === "t-odd")!;
    // eslint-disable-next-line no-control-regex
    expect(JSON.stringify(odd)).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
    expect(odd.branch).toBe("meute/t-odd [31m");
  });

  it("an empty document is no tickets, not an error", () => {
    expect(rowsOf(captured("results-empty.json"))).toEqual({ results: [], truncated: false, unreadable: 0 });
  });
});

describe("Meute's output is untrusted", () => {
  it.each([
    ["not JSON", "no tickets here"],
    ["a list", "[]"],
    ["no results", JSON.stringify({ schema: 1, truncated: false })],
    ["results that is not a list", JSON.stringify({ schema: 1, truncated: false, results: {} })],
    ["truncated that is not a boolean", JSON.stringify({ schema: 1, truncated: "no", results: [] })],
    ["more tickets than Meute's maximum", doc(Array.from({ length: MAX_RESULTS + 1 }, () => row()))],
  ])("%s is malformed", (_name, text) => {
    expect(parse(text)).toMatchObject({ ok: false, error: { code: "malformed" } });
  });

  it("another schema is unsupported, never guessed at", () => {
    expect(parse(doc([row()], { schema: 2 }))).toMatchObject({ ok: false, error: { code: "unsupported_version" } });
    expect(parse(doc([row()], { schema: "1" }))).toMatchObject({ ok: false, error: { code: "malformed" } });
  });

  it("accepts exactly the maximum and ignores unknown fields", () => {
    const data = rowsOf(doc(Array.from({ length: MAX_RESULTS }, (_, i) => row({ key: `a/${i}`, extra: "ignored" })), { future: true }));
    expect(data.results).toHaveLength(MAX_RESULTS);
    expect(Object.keys(data.results[0]!).sort()).toEqual([
      "branch", "checks", "key", "outcome", "phase", "prUrl", "repo", "reviewedHead", "stage", "ticket", "updated", "verdict",
    ]);
  });

  it.each([
    ["an unknown stage", { stage: "merge" }],
    ["an unknown phase", { phase: "stuck" }],
    ["an unknown outcome", { outcome: "shipped" }],
    ["an unknown verdict", { verdict: "lgtm" }],
    ["a verdict in the wrong case", { verdict: "APPROVE" }],
    ["an unknown checks value", { checks: "passed" }],
    ["a checks value in the wrong case", { checks: "PASS" }],
    ["a checks value that is not text", { checks: true }],
    ["a short head", { reviewed_head: "abc123" }],
    ["an upper-case head", { reviewed_head: "A".repeat(40) }],
    ["a head with a newline", { reviewed_head: `${H}\n` }],
    ["a head that is a number", { reviewed_head: 5 }],
    ["a stage that is null", { stage: null }],
    ["text that is a number", { branch: 5 }],
    ["a PR that is not a string", { pr_url: 12 }],
    ["a checks value of pass with no PR (never green for nothing)", { pr_url: null, checks: "pass" }],
    ["a checks value of fail with no PR", { pr_url: null, checks: "fail" }],
    ["a checks value of pending with no PR", { pr_url: null, checks: "pending" }],
  ])("a row with %s is counted, not shown", (_name, over) => {
    expect(rowsOf(doc([row(), row(over), row({ key: "b/ok" })]))).toMatchObject({ unreadable: 1, results: [{ key: "alpha/t-1" }, { key: "b/ok" }] });
  });

  it.each([
    ["a missing field", (r: Record<string, unknown>) => { delete r["verdict"]; }],
    ["a missing PR field", (r: Record<string, unknown>) => { delete r["pr_url"]; }],
    ["a missing checks field", (r: Record<string, unknown>) => { delete r["checks"]; }],
  ])("a row with %s is counted, not defaulted", (_name, strip) => {
    const bad = row();
    strip(bad);
    expect(rowsOf(doc([bad]))).toMatchObject({ unreadable: 1, results: [] });
  });

  it.each([null, 5, "x", []])("a row that is %j is counted", (value) => {
    expect(rowsOf(doc([value, row()]))).toMatchObject({ unreadable: 1, results: [{ key: "alpha/t-1" }] });
  });

  it.each([
    "http://github.com/o/r/pull/1",
    "https://github.com/o/r/pull/1?x=1",
    "https://github.com/o/r/pull/1#c",
    "https://github.com/o/r/pull/1/files",
    "https://github.com/o/r/pull/0",
    "https://github.com/o/r/pull/01",
    "https://github.com/o/r/pull/12345678901",
    "https://github.com/o/r/issues/1",
    "https://github.com/o/pull/1",
    "https://github.com:443/o/r/pull/1",
    "https://user@github.com/o/r/pull/1",
    "https://user:pw@github.com/o/r/pull/1",
    "https://github.com.evil.example/o/r/pull/1",
    "https://evilgithub.com/o/r/pull/1",
    "https://www.github.com/o/r/pull/1",
    "https://GITHUB.com/o/r/pull/1",
    "https://github.com/o/r/pull/1\n",
    "https://github.com/o/r/pull/1 ",
    " https://github.com/o/r/pull/1",
    "https://github.com/o/r/pull/1\u0000",
    "https://github.com/o/r/pull/1\u001b[31m",
    "https://github.com/../r/pull/1",
    "https://github.com//r/pull/1",
    "javascript:alert(1)",
    "https://evil.example/pull/1",
    "ftp://github.com/o/r/pull/1",
    "",
    `https://github.com/${"o".repeat(300)}/r/pull/1`,
  ])("a PR URL of %j is refused, and its row is counted, never shown", (url) => {
    expect(isGithubPullUrl(url)).toBe(false);
    expect(rowsOf(doc([row({ pr_url: url })]))).toMatchObject({ unreadable: 1, results: [] });
  });

  it.each(["https://github.com/o/r/pull/1", "https://github.com/a-b/c.d_e/pull/9999999999", "https://github.com/9/9/pull/7"])(
    "a PR URL of %s is accepted", (url) => {
      expect(isGithubPullUrl(url)).toBe(true);
      expect(rowsOf(doc([row({ pr_url: url })])).results[0]!.prUrl).toBe(url);
    });

  it("a head is 40 or 64 lower-case hex characters", () => {
    expect([isHeadSha("a".repeat(40)), isHeadSha("0".repeat(64)), isHeadSha("a".repeat(41)), isHeadSha("g".repeat(40))]).toEqual([true, true, false, false]);
  });

  it("text is stripped of controls and escape sequences, cut to the bound, and has host paths redacted", () => {
    const data = rowsOf(doc([row({
      key: "a/\u001b[31mred\u001b[0m\u202eevil\u0007", repo: "r".repeat(5000), ticket: "t\u0000x",
      branch: "meute/x /meute root/state/stages /etc/passwd", updated: "2026-12-14\u0085T03:00",
    })]));
    const only = data.results[0]!;
    // eslint-disable-next-line no-control-regex
    expect(JSON.stringify(only)).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202e]|\\u001b/);
    expect(only.key).toBe("a/redevil");
    expect(only.repo!.length).toBeLessThanOrEqual(200);
    expect(only.branch).not.toContain("/etc/passwd");
    expect(only.branch).not.toContain("meute root");
    expect(only.branch).toContain("<path>");
    expect(ResultsDataSchema.safeParse(data).success).toBe(true);
  });

  it("nulls stay null: nothing is invented for a field Meute did not report", () => {
    const only = rowsOf(doc([row({
      key: null, repo: null, ticket: null, outcome: null, verdict: null, reviewed_head: null, branch: null, pr_url: null, checks: "none", updated: null,
      phase: "in-flight", stage: "review",
    })])).results[0]!;
    expect(only).toEqual({
      key: null, repo: null, ticket: null, phase: "in-flight", stage: "review", outcome: null, verdict: null, reviewedHead: null,
      branch: null, prUrl: null, checks: "none", updated: null,
    });
  });

  it("the contract refuses what the parser would never produce", () => {
    const good = rowsOf(doc([row()]));
    expect(ResultsDataSchema.safeParse(good).success).toBe(true);
    const wide = { ...good, results: [{ ...good.results[0]!, prUrl: "https://evil.example/x" }] };
    expect(ResultsDataSchema.safeParse(wide).success).toBe(false);
    expect(ResultsDataSchema.safeParse({ ...good, results: Array.from({ length: MAX_RESULTS + 1 }, () => good.results[0]) }).success).toBe(false);
    expect(resultsRpc.name).toBe("fleet.results.list");
    expect(resultsRpc.input.safeParse({}).success).toBe(true);
  });
});

describe("the server function", () => {
  it("answers from the replayed real output through the runner", async () => {
    const fixture = makeFixtureRoot();
    box = fixture;
    const answer = await listResults(fixture.config);
    expect(answer).toMatchObject({ ok: true, data: { truncated: false, unreadable: 0 } });
    expect(answer.ok && answer.data.results).toHaveLength(7);
    expect(fixture.calls()).toEqual(["results --json --limit 200"]);
    fixture.setMode("results-empty");
    expect(await listResults(fixture.config)).toMatchObject({ ok: true, data: { results: [], truncated: false, unreadable: 0 } });
  });

  it("a Meute without `results` fails closed with a plain message and no path", async () => {
    const fixture = makeFixtureRoot();
    box = fixture;
    fixture.setMode("results-old");
    const answer = await listResults(fixture.config);
    expect(answer).toMatchObject({ ok: false, error: { code: "exit_nonzero" } });
    const message = answer.ok ? "" : answer.error.message;
    expect(message).toContain("ec8a523");
    expect(message).not.toContain(fixture.root);
    expect(message).not.toContain("unknown command");
  });

  it.each([
    ["not JSON", "echo nothing"],
    ["a schema it does not know", `echo '{"schema":2,"results":[],"truncated":false}'`],
    ["a nonzero exit with a valid document", `echo '{"schema":1,"results":[],"truncated":false}'; exit 1`],
  ])("%s is an error, never an empty list", async (_name, body) => {
    box = makeSandbox(body);
    expect(await listResults(box.config)).toMatchObject({ ok: false });
  });

  it("output beyond the size cap is refused, not read", async () => {
    box = makeSandbox(`head -c 5000 /dev/zero | tr '\\0' 'x'`, { maxOutputBytes: 1024 });
    expect(await listResults(box.config)).toMatchObject({ ok: false, error: { code: "truncated" } });
  });
});

describe("the RPC is read-only and gated by no write switch", () => {
  it("answers with every action setting off, and does not read the managed settings", async () => {
    const fixture = makeFixtureRoot();
    box = fixture;
    const map = new Map<string, (input: unknown) => Promise<unknown>>();
    const values = {
      meutePath: fixture.config.meutePath, meuteRoot: fixture.config.meuteRoot, readinessRecordPath: "", readinessPolicyPath: "",
      runnerPath: "", xdgRuntimeDir: "", allowDecisions: false, allowManagedRuns: false, allowPromote: false,
    };
    contribute({
      registerSettings: () => ({ read: async () => ({ status: "ready", revision: "1", values }), subscribe: () => () => {} }),
      handle: (contract: { name: string }, handler: (input: unknown) => Promise<unknown>) => map.set(contract.name, handler),
    } as never);
    expect(await map.get("fleet.results.list")!({})).toMatchObject({ ok: true, data: { results: expect.any(Array) } });
    expect(fixture.calls()).toEqual(["results --json --limit 200"]);
  });

  it("refuses an unsafe configuration like every other handler, and an invalid one", async () => {
    const fixture = makeFixtureRoot();
    box = fixture;
    chmodSync(fixture.meute, 0o775);
    const map = new Map<string, (input: unknown) => Promise<unknown>>();
    contribute({
      registerSettings: () => ({
        read: async () => ({ status: "ready", revision: "1", values: { meutePath: fixture.config.meutePath, meuteRoot: fixture.config.meuteRoot, readinessRecordPath: "", readinessPolicyPath: "", runnerPath: "", xdgRuntimeDir: "" } }),
        subscribe: () => () => {},
      }),
      handle: (contract: { name: string }, handler: (input: unknown) => Promise<unknown>) => map.set(contract.name, handler),
    } as never);
    expect(await map.get("fleet.results.list")!({})).toMatchObject({ ok: false, error: { code: "invalid_config" } });
    expect(fixture.calls()).toEqual([]);
  });
});

// Never a silent skip: a Meute older than ec8a523 (CI pinned baf73a6 until the pin moved to ec8a523) has no `meute results`, and the title says so.
const found = realMeuteSource();
const real = "skip" in found || existsSync(join(found.source, "lib", "results.py")) ? found
  : { skip: "MEUTE_SOURCE_DIR has no lib/results.py (a Meute older than ec8a523)" };

// In CI the pin has `meute results`, so a MEUTE_SOURCE_DIR without it is a broken pin and must fail, not skip.
if (process.env["CI"] === "true" && "skip" in real && !real.skip.includes("is unset")) {
  it("CI's pinned Meute has `meute results`", () => { throw new Error(`CI must run the real results tests: ${real.skip}`); });
}

describe.skipIf("skip" in real)(`results against the real meute CLI ${"skip" in real ? `[SKIPPED: ${real.skip}]` : ""}`, () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));
  const setup = (withInput: boolean) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "fleet-results-")));
    dirs.push(dir);
    const root = join(dir, "root");
    const config = { ...copyRealMeute((real as { source: string }).source, root), timeoutMs: 20_000 };
    chmodSync(root, 0o755);
    mkdirSync(join(root, "state"), { recursive: true });
    for (const name of ["stages", "prs", "log"]) rmSync(join(root, "state", name), { force: true });
    if (withInput) cpSync(join(FIXTURES, "meute-results", "input"), join(root, "state"), { recursive: true });
    return { root, config };
  };

  it("reads Meute's own fixture files and agrees with its documented output, writing nothing", async () => {
    const { root, config } = setup(true);
    const before = hashTree(root);
    const answer = await listResults(config);
    expect(answer).toMatchObject({ ok: true, data: { truncated: false, unreadable: 0 } });
    if (!answer.ok) return;
    expect(answer.data.results.map((r) => [r.key, r.stage, r.verdict, r.reviewedHead, r.branch, r.prUrl, r.checks, r.updated])).toEqual(
      EXPECTED.results.map((r) => [r["key"], r["stage"], r["verdict"], r["reviewed_head"], (r["branch"] as string), r["pr_url"], r["checks"], r["updated"]]));
    expect(hashTree(root)).toBe(before);
  });

  it("with no state files it is an empty list", async () => {
    const { config } = setup(false);
    expect(await listResults(config)).toMatchObject({ ok: true, data: { results: [], truncated: false, unreadable: 0 } });
  });

  it("a PR for another head, two PRs for one head and a checks value outside the four never read as green", async () => {
    const { root, config } = setup(false);
    const h = "7".repeat(40);
    writeFileSync(join(root, "state", "stages"), `r/t\tdone\tmeute/t\tb\tx\tclaude\t${h}\n`);
    const pr = (n: number, snap: string, head = h) => `r:meute/t\thttps://github.com/o/r/pull/${n}\t${snap}\t${head}\n`;
    for (const [rows, want] of [
      [pr(1, "pass", "8".repeat(40)), { prUrl: null, checks: "none" }],
      [pr(1, "pass") + pr(2, "pass"), { prUrl: null, checks: "none" }],
      [pr(1, "PASS"), { prUrl: "https://github.com/o/r/pull/1", checks: "none" }],
      [pr(1, "pass"), { prUrl: "https://github.com/o/r/pull/1", checks: "pass" }],
    ] as const) {
      writeFileSync(join(root, "state", "prs"), rows);
      const answer = await listResults(config);
      expect(answer.ok && answer.data.results[0]).toMatchObject(want);
    }
  });
});
