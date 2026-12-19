// The one write: gated by the setting, validated before any spawn, never reported as recorded
// without Meute's receipt, and (with MEUTE_SOURCE_DIR) exercised against the real CLI.
import { chmodSync, lstatSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import contribute from "../index.server";
import { fleetSettings } from "../shared/settings";
import { decide, listFindings } from "../server/fleet";
import { runAllowlisted } from "../server/runner";
import type { FleetConfig } from "../server/config";
import { decisionProblem, type DecisionRequest } from "../shared/decisions";
import { copyRealMeute, makeSandbox, guardedRealMeute, RECORD_ARGS, type Sandbox } from "./helpers";

const ID = "sample/audit-2026-11-20#1";
const REV = "r1:absent";
const request = (over: Partial<DecisionRequest> = {}): DecisionRequest => ({
  id: ID, action: "dismiss", reason: "wont-fix", note: "", pr: "", expectedRevision: REV, requestKey: "fleet-key-0001",
  ...over,
});
const enabled = (config: object): FleetConfig => ({ ...(config as FleetConfig), allowDecisions: true });

let box: Sandbox | undefined;
afterEach(() => {
  box?.cleanup();
  box = undefined;
});
const argv = (b: Sandbox) => readFileSync(b.argsFile, "utf8").split("\0\n")[0]?.split("\0");
const receipt = (key: string, id: string) =>
  `echo '{"receipt":{"phase":"complete","request_key":"${key}","finding_key":"${id}"},"replayed":false}'`;

describe("decision validation", () => {
  const bad: Array<[string, Partial<DecisionRequest>]> = [
    ["an id that is a flag", { id: "--all/x#1" }],
    ["a path in the id", { id: "../x/y#1" }],
    ["finding zero", { id: "sample/audit-2026-11-20#0" }],
    ["an unknown reason", { reason: "because" }],
    ["no reason", { reason: "" }],
    ["a newline in the note", { note: "a\nb" }],
    ["a tab in the note", { note: "a\tb" }],
    ["a NUL in the note", { note: "a\u0000b" }],
    ["a bidi override in the note", { note: "a‮b" }],
    ["a lone surrogate in the note", { note: "a\ud800b" }],
    ["a long note", { note: "x".repeat(501) }],
    ["a PR URL on a dismissal", { pr: "https://example.test/1" }],
    ["a revision of another shape", { expectedRevision: "latest" }],
    ["a short key", { requestKey: "abc" }],
    ["a resolve with nothing said", { action: "resolve", reason: "" }],
    ["a resolve with a reason", { action: "resolve", note: "done" }],
    ["a javascript URL", { action: "resolve", reason: "", pr: "javascript:alert(1)" }],
    ["a file URL", { action: "resolve", reason: "", pr: "file:///etc/passwd" }],
    ["a URL with a space", { action: "resolve", reason: "", pr: "https://example.test/a b" }],
  ];

  it.each(bad)("refuses %s without spawning", async (_name, over) => {
    box = makeSandbox(RECORD_ARGS);
    expect(decisionProblem(request(over))).not.toBeNull();
    const result = await decide(enabled(box.config), request(over));
    expect(result).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(() => readFileSync(box!.argsFile)).toThrow();
  });

  it("does nothing at all while actions are off", async () => {
    box = makeSandbox(RECORD_ARGS);
    expect(await decide(box.config, request())).toMatchObject({ ok: false, error: { code: "disabled" } });
    expect(() => readFileSync(box!.argsFile)).toThrow();
  });

  it("the runner refuses a bad slot value even when called directly", async () => {
    box = makeSandbox(RECORD_ARGS);
    const params = { id: "sample/audit", finding: "1", key: "fleet-key-0001", revision: REV, reason: "other" };
    const bad: Array<Record<string, string>> = [{ id: "-x" }, { finding: "1;x" }, { reason: "--pr" }, { note: "a\nb" }, { extra: "1" }];
    for (const over of bad) {
      expect(await runAllowlisted(box.config, "decide_dismiss", { ...params, ...over })).toMatchObject({ ok: false, code: "invalid_input" });
    }
  });
});

describe("the setting is what turns the write on", () => {
  it.each([[false], [true]])("allowDecisions %s reaches the list and the RPC through the plugin entry", async (allowed) => {
    box = makeSandbox(`if [[ $1 == findings ]]; then echo '[]'; else ${receipt("fleet-key-0001", ID)}; fi`);
    const values = fleetSettings.schema.parse({ meuteRoot: box.root, meutePath: box.meute, allowDecisions: allowed });
    const handlers = new Map<string, (input: unknown) => Promise<unknown>>();
    contribute({
      registerSettings: () => ({ read: async () => ({ status: "ready", values, revision: "1" }), subscribe: () => () => {} }),
      handle: (contract: { name: string }, handler: (input: unknown) => Promise<unknown>) => handlers.set(contract.name, handler),
    } as never);
    expect(await handlers.get("fleet.findings.list")!({})).toMatchObject({ ok: true, data: { decisions: allowed } });
    expect(await handlers.get("fleet.finding.decide")!(request())).toMatchObject(
      allowed ? { ok: true, data: { outcome: "recorded" } } : { ok: false, error: { code: "disabled" } });
  });

  it("an answer lost to a lingering child says the decision may be recorded", async () => {
    box = makeSandbox("sleep 6 & exit 0");
    expect(await decide(enabled(box.config), request())).toMatchObject({ ok: true, data: { outcome: "retry" } });
  });

  it.each(["\ufff9", "\u{e0041}", "\u206e", "\u3164"])("refuses the invisible character %j", (char) => {
    expect(decisionProblem(request({ note: `a${char}b` }))).not.toBeNull();
    expect(decisionProblem(request({ note: "emoji \u{1f600} is fine" }))).toBeNull();
  });
});

describe("argv and outcomes", () => {
  it("passes each value as its own argument, hostile text intact", async () => {
    box = makeSandbox(`${RECORD_ARGS}; ${receipt("fleet-key-0001", ID)}`);
    const note = "--pr $(touch pwned); `x` 'y' \"z\"";
    const result = await decide(enabled(box.config), request({ note }));
    expect(result).toMatchObject({ ok: true, data: { outcome: "recorded" } });
    expect(argv(box)).toEqual(["dismiss", "sample/audit-2026-11-20", "-f", "1", "-r", "wont-fix",
      "--request-key", "fleet-key-0001", "--expected-revision", REV, "--operator", "paseo-plugin", "-m", note]);
    expect(readdirSync(box.root)).not.toContain("pwned");
  });

  it.each([
    ["exit 0 with no receipt", "echo done", "retry"],
    ["a receipt for another key", receipt("someone-else-1", ID), "retry"],
    ["a receipt for another finding", receipt("fleet-key-0001", "other/x#1"), "retry"],
    ["an unfinished receipt", receipt("fleet-key-0001", ID).replace("complete", "pending"), "retry"],
    ["stale", `echo '{"error":"stale_revision"}'; exit 3`, "stale"],
    ["key conflict", `echo '{"error":"key_conflict"}'; exit 4`, "conflict"],
    ["indeterminate", `echo '{"error":"indeterminate"}'; exit 5`, "indeterminate"],
    ["busy", `echo '{"error":"busy"}'; exit 75`, "retry"],
    ["internal", `echo '{"error":"internal"}'; exit 70`, "retry"],
    ["invalid", `echo '{"error":"invalid","detail":"no finding 1"}'; exit 2`, "invalid"],
    ["a usage error with no JSON", "exit 2", "retry"],
    ["an older meute refusing the flag", "exit 1", "retry"],
    ["a signal", "kill -KILL $$", "retry"],
  ])("%s reads as %s", async (_name, body, outcome) => {
    box = makeSandbox(body);
    expect(await decide(enabled(box.config), request())).toMatchObject({ ok: true, data: { outcome } });
  });

  it("a timeout is a retry, and paths in a refusal are redacted", async () => {
    box = makeSandbox("sleep 5", { timeoutMs: 100, graceMs: 100 });
    expect(await decide(enabled(box.config), request())).toMatchObject({ ok: true, data: { outcome: "retry" } });
    box.cleanup();
    box = makeSandbox(`echo "{\\"error\\":\\"invalid\\",\\"detail\\":\\"unreadable $MEUTE_ROOT/reports/x.md\\"}"; exit 2`);
    const result = await decide(enabled(box.config), request());
    expect(JSON.stringify(result)).not.toContain(box.root);
  });
});

/** path -> content hash (or "dir"), to name exactly what a decision changed. */
function contents(root: string, rel = "", out = new Map<string, string>()): Map<string, string> {
  for (const name of readdirSync(join(root, rel)).sort()) {
    const path = rel ? `${rel}/${name}` : name;
    const info = lstatSync(join(root, path));
    if (info.isDirectory()) {
      out.set(path, "dir");
      contents(root, path, out);
    } else out.set(path, createHash("sha256").update(readFileSync(join(root, path))).digest("hex"));
  }
  return out;
}
const changed = (before: Map<string, string>, after: Map<string, string>) =>
  [...new Set([...before.keys(), ...after.keys()])].filter((path) => before.get(path) !== after.get(path)).sort();

const real = guardedRealMeute("decide");

describe.skipIf("skip" in real)(`decisions against the real meute CLI ${"skip" in real ? `[SKIPPED: ${real.skip}]` : ""}`, () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));
  const setup = () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "fleet-decide-")));
    dirs.push(dir);
    const root = join(dir, "root");
    const config = enabled({ ...copyRealMeute((real as { source: string }).source, root), timeoutMs: 20_000 });
    chmodSync(root, 0o755);
    return { root, config };
  };
  const find = async (config: FleetConfig, id: string) => {
    const list = await listFindings(config);
    if (!list.ok) throw new Error(list.error.message);
    expect(list.data.decisions).toBe(true);
    return list.data.findings.find((entry) => entry.id === id)!;
  };
  const row = (root: string, key: string) =>
    readFileSync(join(root, "state/reports"), "utf8").split("\n").filter((line) => line.startsWith(`${key}\t`));
  const ALLOWED = /^state\/(reports|reports\.lock|receipts|receipts\/decisions|receipts\/decisions\/[0-9a-f]{64}\.json)$/;

  it.each([
    ["dismiss", { reason: "wont-fix", note: "--pr not a flag" }, "dismissed", "wont-fix: --pr not a flag"],
    ["resolve", { reason: "", note: "fixed", pr: "https://example.test/pr/1" }, "actioned", "resolved: fixed pr: https://example.test/pr/1"],
  ] as const)("%s writes the row and nothing outside state, and a repeat is a replay", async (action, over, state, note) => {
    const { root, config } = setup();
    const { revision } = await find(config, ID);
    expect(revision).toBe(REV);
    const before = contents(root);
    const input = request({ action, ...over, expectedRevision: revision });
    expect(await decide(config, input)).toMatchObject({ ok: true, data: { outcome: "recorded", replayed: false } });
    const paths = changed(before, contents(root));
    expect(paths.filter((path) => !ALLOWED.test(path))).toEqual([]);
    expect(row(root, ID)).toHaveLength(1);
    expect(row(root, ID)[0]!.split("\t")).toEqual([ID, state, expect.any(String), note]);
    const written = contents(root);
    expect(await decide(config, input)).toMatchObject({ ok: true, data: { outcome: "recorded", replayed: true } });
    expect(changed(written, contents(root))).toEqual([]);
    // The tree still passes the guards after a write.
    expect((await find(config, ID)).state).toBe(state);
  });

  it("refuses a stale revision, a reused key and a missing finding, writing no row", async () => {
    const { root, config } = setup();
    await decide(config, request());
    const rows = readFileSync(join(root, "state/reports"), "utf8");
    expect(await decide(config, request({ requestKey: "fleet-key-0002", reason: "other" }))).toMatchObject({ data: { outcome: "stale" } });
    expect(await decide(config, request({ reason: "other" }))).toMatchObject({ data: { outcome: "conflict" } });
    expect(await decide(config, request({ id: "sample/audit-2026-11-20#99", requestKey: "fleet-key-0003" })))
      .toMatchObject({ data: { outcome: "invalid" } });
    expect(readFileSync(join(root, "state/reports"), "utf8")).toBe(rows);
  });

  // MEUTE_DECISIONS_FAIL_AFTER needs MEUTE_TEST in the child, which the runner never passes; so the
  // interruption is made from outside: a wrapper that lets meute finish and then loses the answer.
  it("an answer lost after the write is settled by sending the same request again", async () => {
    const { root, config } = setup();
    const real_ = join(root, "bin/meute");
    const original = readFileSync(real_, "utf8");
    const line = '(( rx_key )) && exec python3 "$DECISIONS_PY" decide dismiss "--id=${id}" "${rx[@]}"';
    expect(original).toContain(line);
    writeFileSync(real_, original.replace(line, () => '(( rx_key )) && { python3 "$DECISIONS_PY" decide dismiss "--id=${id}" "${rx[@]}" >/dev/null; exit 70; }'));
    expect(await decide(config, request())).toMatchObject({ data: { outcome: "retry" } });
    expect(row(root, ID)).toHaveLength(1);
    writeFileSync(real_, original);
    expect(await decide(config, request())).toMatchObject({ data: { outcome: "recorded", replayed: true } });
    expect(row(root, ID)).toHaveLength(1);
  });
});
