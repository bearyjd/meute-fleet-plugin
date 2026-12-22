// The third write: promoting a finding to a ticket. Gated by its own setting, never sent on a stale or
// changed finding, never reported as recorded without Meute's ticket line AND a re-read, never offered
// again after an answer that may have written, and (with MEUTE_SOURCE_DIR) exercised against the real CLI.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import contribute from "../index.server";
import { promoteRpc } from "../shared/contracts";
import { isTicketId, promoteProblem } from "../shared/promote";
import { fleetSettings } from "../shared/settings";
import { listFindings } from "../server/fleet";
import { promote } from "../server/promote";
import { ALLOWLIST, runAllowlisted } from "../server/runner";
import { checkExecutable, type FleetConfig } from "../server/config";
import { copyRealMeute, makeSandbox, guardedRealMeute, RECORD_ARGS, type Sandbox } from "./helpers";

const ID = "sample/audit-2026-11-20#2";
const REV = "r1:absent";
const AFTER = `r1:${"a".repeat(64)}`;
const request = (over: Partial<{ id: string; expectedRevision: string }> = {}) => ({ id: ID, expectedRevision: REV, ...over });
const enabled = (config: object): FleetConfig => ({ ...(config as FleetConfig), allowPromote: true });

let box: Sandbox | undefined;
afterEach(() => {
  box?.cleanup();
  box = undefined;
});
const calls = (b: Sandbox): string[][] =>
  existsSync(b.argsFile) ? readFileSync(b.argsFile, "utf8").split("\0\n").filter((line) => line !== "").map((line) => line.split("\0")) : [];
const promoteCalls = (b: Sandbox) => calls(b).filter((argv) => argv[0] === "promote");

/**
 * A stub meute whose findings list reads `new` until a promote that "wrote" (touch state/promoted),
 * then `actioned` with another revision. `body` is what `meute promote` does.
 */
const stub = (body: string, { writes = true, sameRevision = false }: { writes?: boolean; sameRevision?: boolean } = {}): string => `${RECORD_ARGS}
if [[ $1 == findings ]]; then
  if [[ -f "$MEUTE_ROOT/state/promoted" ]]; then s=actioned; r=${sameRevision ? REV : AFTER}; else s=new; r=${REV}; fi
  printf '[{"id":"sample/audit-2026-11-20#2","report":"sample/audit-2026-11-20","n":2,"repo":"sample","severity":"LOW","title":"Unused import","location":"src/a.py:1","state":"%s","revision":"%s"}]\\n' "$s" "$r"
  exit 0
fi
${writes ? 'touch "$MEUTE_ROOT/state/promoted"' : ""}
${body}`;
const TICKET = "echo 'meute: ticket SA-1 written to state/tickets.yaml (specced: true)' >&2";
const WIRED = "echo \"meute: tier-3 will pick it up next weekly slot (2 of 3 slots left)\" >&2";
const UNWIRED = "echo 'meute: WARNING: sample has no task wired to draft specced tickets -- SA-1 will sit unpicked' >&2";

describe("validation, before any spawn", () => {
  const bad: Array<[string, Partial<{ id: string; expectedRevision: string }>]> = [
    ["an id that is a flag", { id: "--all/x#1" }],
    ["a path in the id", { id: "../x/y#1" }],
    ["finding zero", { id: "sample/audit-2026-11-20#0" }],
    ["a revision of another shape", { expectedRevision: "latest" }],
    ["no revision (a Meute that cannot record safely)", { expectedRevision: "" }],
  ];
  it.each(bad)("refuses %s without spawning", async (_name, over) => {
    box = makeSandbox(RECORD_ARGS);
    expect(promoteProblem(request(over))).not.toBeNull();
    expect(await promote(enabled(box.config), request(over))).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(existsSync(box.argsFile)).toBe(false);
  });

  it("does nothing at all while the setting is off, even with decisions on", async () => {
    box = makeSandbox(RECORD_ARGS);
    expect(await promote({ ...box.config, allowDecisions: true, allowManagedRuns: true }, request())).toMatchObject({ ok: false, error: { code: "disabled" } });
    expect(existsSync(box.argsFile)).toBe(false);
  });

  it("the RPC input takes exactly an id and a revision", () => {
    expect(promoteRpc.input.safeParse(request()).success).toBe(true);
    expect(promoteRpc.input.safeParse({ ...request(), title: "x" }).success).toBe(false);
    expect(promoteRpc.input.safeParse({ ...request(), requestKey: "fleet-key-0001" }).success).toBe(false);
  });

  it("the runner refuses a bad slot value, a title and any extra parameter, even when called directly", async () => {
    box = makeSandbox(RECORD_ARGS);
    const ok = { id: "sample/audit", finding: "2" };
    const bad: Array<Record<string, string>> = [{ id: "-x" }, { id: "a/b/c" }, { finding: "2;x" }, { finding: "0" }, { finding: "-f" },
      { title: "x" }, { t: "x" }, { key: "fleet-key-0001" }];
    for (const over of bad) expect(await runAllowlisted(box.config, "promote_ticket", { ...ok, ...over })).toMatchObject({ ok: false, code: "invalid_input" });
    expect(existsSync(box.argsFile)).toBe(false);
    expect(ALLOWLIST.promote_ticket.argv).toEqual(["promote", "{id}", "-f", "{finding}"]);
    expect(ALLOWLIST.promote_ticket.okExitCodes).toEqual([0, 1]);
  });

  it.each([["SA-1", true], ["BB-12", true], ["sa-1", false], ["SA-", false], ["SA-1\n", false], ["-1", false], ["SA-1234567", false], ["A".repeat(17) + "-1", false]])(
    "ticket id %j is %s", (value, valid) => expect(isTicketId(value)).toBe(valid));
});

describe("the setting reaches the list and the RPC through the plugin entry", () => {
  it.each([[false], [true]])("allowPromote %s", async (allowed) => {
    box = makeSandbox(stub(`${TICKET}; ${UNWIRED}`));
    const values = fleetSettings.schema.parse({ meuteRoot: box.root, meutePath: box.meute, allowPromote: allowed });
    const handlers = new Map<string, (input: unknown) => Promise<unknown>>();
    contribute({
      registerSettings: () => ({ read: async () => ({ status: "ready", values, revision: "1" }), subscribe: () => () => {} }),
      handle: (contract: { name: string }, handler: (input: unknown) => Promise<unknown>) => handlers.set(contract.name, handler),
    } as never);
    expect(await handlers.get("fleet.findings.list")!({})).toMatchObject({ ok: true, data: { promote: allowed, decisions: false } });
    expect(await handlers.get("fleet.finding.promote")!(request())).toMatchObject(
      allowed ? { ok: true, data: { outcome: "recorded" } } : { ok: false, error: { code: "disabled" } });
    expect(promoteCalls(box)).toHaveLength(allowed ? 1 : 0);
  });

  it("allowDecisions alone neither offers nor allows it", async () => {
    box = makeSandbox(stub(TICKET));
    const list = await listFindings({ ...box.config, allowDecisions: true });
    expect(list).toMatchObject({ ok: true, data: { decisions: true, promote: false } });
  });
});

describe("what is sent, and what is checked first", () => {
  it("sends exactly promote <report> -f <n>, hostile-looking values impossible, and no title", async () => {
    box = makeSandbox(stub(`${TICKET}; ${WIRED}`));
    expect(await promote(enabled(box.config), request())).toMatchObject({ ok: true, data: { outcome: "recorded", ticketId: "SA-1", unpicked: false, message: expect.stringContaining("only for a repo set up for that in its manifest, after its review approves, and never merges") } });
    expect(promoteCalls(box)).toEqual([["promote", "sample/audit-2026-11-20", "-f", "2"]]);
  });

  it("reports an unwired repo as recorded, with the hint", async () => {
    box = makeSandbox(stub(`${TICKET}; ${UNWIRED}`));
    const result = await promote(enabled(box.config), request());
    expect(result).toMatchObject({ ok: true, data: { outcome: "recorded", ticketId: "SA-1", unpicked: true } });
    expect(JSON.stringify(result)).toMatch(/sit unpicked/);
  });

  it("a revision that is not the finding's current one spawns no promote", async () => {
    box = makeSandbox(stub(TICKET));
    expect(await promote(enabled(box.config), request({ expectedRevision: AFTER }))).toMatchObject({ ok: true, data: { outcome: "stale" } });
    expect(promoteCalls(box)).toEqual([]);
  });

  it("a finding that is not new, or is gone, spawns no promote", async () => {
    box = makeSandbox(stub(TICKET));
    writeFileSync(join(box.root, "state/promoted"), "");
    expect(await promote(enabled(box.config), request({ expectedRevision: AFTER }))).toMatchObject({ ok: true, data: { outcome: "stale" } });
    expect(await promote(enabled(box.config), request({ id: "sample/audit-2026-11-20#9" }))).toMatchObject({ ok: true, data: { outcome: "stale" } });
    expect(promoteCalls(box)).toEqual([]);
  });

  it("sending the same request twice writes once: the second reads as stale", async () => {
    box = makeSandbox(stub(TICKET));
    expect(await promote(enabled(box.config), request())).toMatchObject({ ok: true, data: { outcome: "recorded" } });
    expect(await promote(enabled(box.config), request())).toMatchObject({ ok: true, data: { outcome: "stale" } });
    expect(promoteCalls(box)).toHaveLength(1);
  });

  it("two presses at once send one promote; the other is refused as running", async () => {
    box = makeSandbox(stub(`sleep 1; ${TICKET}`));
    const config = enabled(box.config);
    const [a, b] = await Promise.all([promote(config, request()), promote(config, request())]);
    const outcomes = [a, b].map((answer) => (answer.ok ? answer.data.outcome : "failed")).sort();
    expect(outcomes).toEqual(["recorded", "refused"]);
    expect(promoteCalls(box)).toHaveLength(1);
  });

  it("the mutex is released after an answer, even a failed one", async () => {
    box = makeSandbox(stub("exit 1", { writes: false }));
    for (let i = 0; i < 2; i++) expect(await promote(enabled(box.config), request())).toMatchObject({ ok: true, data: { outcome: "indeterminate" } });
    expect(promoteCalls(box)).toHaveLength(2);
  });
});

describe("answers", () => {
  const err = (text: string) => `echo ${JSON.stringify(text)} >&2`;
  it.each([
    ["exit 0 without a ticket line", "echo done", "indeterminate"],
    ["exit 0 with a ticket line that is not Meute's", err("meute: ticket sa-1 written to state/tickets.yaml (specced: true)"), "indeterminate"],
    ["exit 0 with a ticket line for nothing written", err("ticket SA-1 written to state/tickets.yaml (specced: true)"), "indeterminate"],
    ["a lock held (nothing written)", err("meute: promote: a run holds the lock; try again shortly"), "retry"],
    ["a triage report", err("meute: promote: sample/gh-triage-1 is a GitHub triage report - its findings name issues"), "refused"],
    ["the in-flight cap", err("meute: promote: 3 tier-3 drafts already in flight (cap 3); merge or drop one first"), "refused"],
    ["a missing finding", err("meute: promote: no finding 2 in sample/audit-2026-11-20"), "stale"],
    ["a missing report", err("meute: no such report: sample/audit-2026-11-20"), "stale"],
    ["a ticket that could not be written", err("meute: promote: could not write the ticket"), "refused"],
    ["a queue that could not be verified after the write", `${TICKET}; ${err("meute: promote: could not verify the daily queue: boom")}`, "indeterminate"],
    ["an unknown refusal", err("meute: promote: something new"), "indeterminate"],
    ["no message at all", "true", "indeterminate"],
    ["a refusal phrase buried in other text", err("x meute: promote: a run holds the lock; try again shortly"), "indeterminate"],
  ])("exit 1: %s reads as %s", async (name, body, outcome) => {
    box = makeSandbox(stub(`${body}; exit ${name.startsWith("exit 0") ? 0 : 1}`, { writes: false }));
    expect(await promote(enabled(box.config), request())).toMatchObject({ ok: true, data: { outcome } });
  });

  it("exit 1 with a ticket line is indeterminate even when the message reads like a refusal", async () => {
    box = makeSandbox(stub(`${TICKET}; echo 'meute: promote: a run holds the lock; try again shortly' >&2; exit 1`));
    const result = await promote(enabled(box.config), request());
    expect(result).toMatchObject({ ok: true, data: { outcome: "indeterminate", ticketId: "SA-1" } });
  });

  it("exit 0 without Meute's ticket line is not recorded even if the finding did change", async () => {
    box = makeSandbox(stub("echo done"));
    expect(await promote(enabled(box.config), request())).toMatchObject({ ok: true, data: { outcome: "indeterminate" } });
    box.cleanup();
    box = makeSandbox(stub("echo 'meute: ticket sa-1 written to state/tickets.yaml (specced: true)' >&2"));
    expect(await promote(enabled(box.config), request())).toMatchObject({ ok: true, data: { outcome: "indeterminate" } });
  });

  it("exit 0 with the ticket line but a finding that did not change is never recorded", async () => {
    box = makeSandbox(stub(TICKET, { writes: false }));
    expect(await promote(enabled(box.config), request())).toMatchObject({ ok: true, data: { outcome: "indeterminate" } });
  });

  it("exit 0 with the ticket line and an actioned finding whose revision did not change is never recorded", async () => {
    box = makeSandbox(stub(TICKET, { sameRevision: true }));
    expect(await promote(enabled(box.config), request())).toMatchObject({ ok: true, data: { outcome: "indeterminate" } });
  });

  it("exit 0 with the ticket line when the re-read fails is never recorded", async () => {
    box = makeSandbox(`${RECORD_ARGS}
if [[ $1 == findings ]]; then
  if [[ -f "$MEUTE_ROOT/state/promoted" ]]; then exit 1; fi
  printf '[{"id":"sample/audit-2026-11-20#2","report":"sample/audit-2026-11-20","n":2,"repo":"sample","severity":"LOW","title":"t","location":"","state":"new","revision":"${REV}"}]\\n'; exit 0
fi
touch "$MEUTE_ROOT/state/promoted"; ${TICKET}`);
    expect(await promote(enabled(box.config), request())).toMatchObject({ ok: true, data: { outcome: "indeterminate" } });
  });

  it("a timeout, a signal and an answer lost to a lingering child are indeterminate, never a retry", async () => {
    box = makeSandbox(stub("sleep 5"), { timeoutMs: 300, graceMs: 100 });
    expect(await promote(enabled(box.config), request())).toMatchObject({ ok: true, data: { outcome: "indeterminate" } });
    box.cleanup();
    box = makeSandbox(stub("kill -KILL $$"));
    expect(await promote(enabled(box.config), request())).toMatchObject({ ok: true, data: { outcome: "indeterminate" } });
    box.cleanup();
    box = makeSandbox(stub("sleep 6 & exit 0"));
    expect(await promote(enabled(box.config), request())).toMatchObject({ ok: true, data: { outcome: "indeterminate" } });
  });

  it("failing before any spawn (an unreadable list) writes nothing and says why", async () => {
    box = makeSandbox("exit 1");
    expect(await promote(enabled(box.config), request())).toMatchObject({ ok: false });
  });

  it("never echoes Meute's text: paths, report text and escapes stay out of every answer", async () => {
    const hostile = "<script>alert(1)</script> \\u001b[31mred /home/user/secret/path SA-1";
    for (const [body, writes] of [
      [`echo "meute: promote: could not write the ticket" >&2; echo "meute/manifest: ${hostile}" >&2; exit 1`, false],
      [`${TICKET}; echo "${hostile}" >&2; echo "${hostile}"; ${UNWIRED}`, true],
      [`echo "meute: promote: could not verify the daily queue: ${hostile}" >&2; exit 1`, false],
      [`echo "${hostile}" >&2; exit 1`, false],
    ] as const) {
      box = makeSandbox(stub(body, { writes }));
      const text = JSON.stringify(await promote(enabled(box.config), request()));
      expect(text).not.toMatch(/script|home\/user|secret|u001b|meute\/manifest|alert/);
      box.cleanup();
    }
    box = undefined;
  });
});

// ---------------------------------------------------------------- the real meute
/** path -> content hash (or "dir"), to name exactly what a promotion changed. */
function contents(root: string, rel = "", out = new Map<string, string>()): Map<string, string> {
  for (const name of readdirSync(join(root, rel)).sort()) {
    const path = rel ? `${rel}/${name}` : name;
    if (lstatSync(join(root, path)).isDirectory()) {
      out.set(path, "dir");
      contents(root, path, out);
    } else out.set(path, createHash("sha256").update(readFileSync(join(root, path))).digest("hex"));
  }
  return out;
}
const changed = (before: Map<string, string>, after: Map<string, string>) =>
  [...new Set([...before.keys(), ...after.keys()])].filter((path) => before.get(path) !== after.get(path)).sort();

// A Meute without the idempotence check (baf73a6) cannot pass these tests: a local run skips with that reason, CI fails.
const real = guardedRealMeute("promote", { file: "bin/meute", text: "is already promoted to", skip: "MEUTE_SOURCE_DIR is a Meute without the promote idempotence check (older than ec8a523)" });

describe.skipIf("skip" in real)(`promotion against the real meute CLI ${"skip" in real ? `[SKIPPED: ${real.skip}]` : ""}`, () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));
  /** `repos.local.yaml` enrolls `sample` (not `other`); `policy` replaces the in-flight cap. */
  const setup = (cap = 3) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "fleet-promote-")));
    dirs.push(dir);
    const root = join(dir, "root");
    const config = enabled({ ...copyRealMeute((real as { source: string }).source, root), timeoutMs: 20_000 });
    const manifest = readFileSync(join(root, "repos.yaml"), "utf8")
      .replace("tier3_max_in_flight: 3", `tier3_max_in_flight: ${cap}`)
      .replace(/^repos: \[\]$/m, `repos:\n  - name: sample\n    path: ${join(dir, "sample")}\n    spec: "x"\n    tasks: [audit-security]`);
    writeFileSync(join(root, "repos.local.yaml"), manifest);
    chmodSync(join(root, "repos.local.yaml"), 0o644);
    chmodSync(root, 0o755);
    return { root, dir, config };
  };
  const find = async (config: FleetConfig, id: string) => {
    const list = await listFindings(config);
    if (!list.ok) throw new Error(list.error.message);
    expect(list.data.promote).toBe(true);
    return list.data.findings.find((entry) => entry.id === id)!;
  };
  const ALLOWED = /^state\/(reports|reports\.lock|tickets\.yaml|\.lock)$/;

  it("writes one ticket and marks the finding, changing nothing else; a second send is stale", async () => {
    const { root, config } = setup();
    const { revision, state } = await find(config, ID);
    expect([revision, state]).toEqual([REV, "new"]);
    const before = contents(root);
    const result = await promote(config, request({ expectedRevision: revision }));
    expect(result).toMatchObject({ ok: true, data: { outcome: "recorded", ticketId: "SA-1", unpicked: true } });
    expect(changed(before, contents(root)).filter((path) => !ALLOWED.test(path))).toEqual([]);
    const tickets = readFileSync(join(root, "state/tickets.yaml"), "utf8");
    expect(tickets.match(/id: SA-/g)).toHaveLength(1);
    expect(tickets).toContain("source: sample/audit-2026-11-20");
    const after = await find(config, ID);
    expect(after.state).toBe("actioned");
    expect(after.revision).not.toBe(REV);
    expect(readFileSync(join(root, "state/reports"), "utf8")).toMatch(/sample\/audit-2026-11-20#2\tactioned\t[^\t]*\tpromoted -> SA-1/);
    // The same request again: nothing more is spawned, nothing more is written.
    const written = contents(root);
    expect(await promote(config, request({ expectedRevision: revision }))).toMatchObject({ ok: true, data: { outcome: "stale" } });
    expect(changed(written, contents(root))).toEqual([]);
    // The tree still passes the guards after a write.
    expect(await checkExecutable(config)).toEqual({ ok: true });
  });

  it("Meute's own repeat check (reached directly: the plugin's stale check always answers first): one ticket, the second reply has no ticket line and reads as indeterminate", async () => {
    const { root, config } = setup();
    const { revision } = await find(config, ID);
    expect(await promote(config, request({ expectedRevision: revision }))).toMatchObject({ ok: true, data: { outcome: "recorded", ticketId: "SA-1" } });
    const written = contents(root);
    // The plugin never gets this far on a repeat (the finding is actioned, so it answers "stale"); ask Meute itself.
    const again = await runAllowlisted(config, "promote_ticket", { id: "sample/audit-2026-11-20", finding: "2" });
    expect(again).toMatchObject({ ok: true, exitCode: 0 });
    if (!again.ok) return;
    expect(again.stderr).toMatch(/^meute: finding 2 of sample\/audit-2026-11-20 is already promoted to SA-1; nothing written$/m);
    expect(again.stderr).not.toMatch(/ticket SA-[0-9]+ written/);
    expect(changed(written, contents(root))).toEqual([]);
    expect(readFileSync(join(root, "state/tickets.yaml"), "utf8").match(/id: SA-/g)).toHaveLength(1);
    // What the plugin would make of that reply: no ticket line, so never "recorded" (stub test below pins it too).
    box = makeSandbox(stub('echo "meute: finding 2 of sample/audit-2026-11-20 is already promoted to SA-1; nothing written" >&2', { writes: false }));
    expect(await promote(enabled(box.config), request())).toMatchObject({ ok: true, data: { outcome: "indeterminate" } });
    expect((await promote(enabled(box.config), request()) as { data: { ticketId?: string } }).data.ticketId).toBeUndefined();
  });

  it("a repo that is not enrolled is refused and nothing is written", async () => {
    const { root, config } = setup();
    const before = contents(root);
    expect(await promote(config, request({ id: "other/audit-2026-11-21#1" }))).toMatchObject({ ok: true, data: { outcome: "refused" } });
    expect(existsSync(join(root, "state/tickets.yaml"))).toBe(false);
    expect(changed(before, contents(root)).filter((path) => !ALLOWED.test(path))).toEqual([]);
    expect((await find(config, "other/audit-2026-11-21#1")).state).toBe("new");
  });

  it("a GitHub triage report is refused and nothing is written", async () => {
    const { root, config } = setup();
    mkdirSync(join(root, "reports/sample"), { recursive: true });
    writeFileSync(join(root, "reports/sample/gh-triage-2026-11-22.md"),
      "---\nrepo: sample\ntask: gh-triage\ncollect: github\nstatus: ok\n---\n# Triage\n\n## Findings\n\n### [LOW] Old issue\n- **Location:** `#12`\n");
    const id = "sample/gh-triage-2026-11-22#1";
    const item = await find(config, id);
    expect(item.state).toBe("new");
    expect(await promote(config, request({ id, expectedRevision: item.revision }))).toMatchObject({ ok: true, data: { outcome: "refused" } });
    expect(existsSync(join(root, "state/tickets.yaml"))).toBe(false);
  });

  it("the in-flight cap is refused and nothing is written", async () => {
    const { root, config } = setup(0);
    expect(await promote(config, request())).toMatchObject({ ok: true, data: { outcome: "refused" } });
    expect(existsSync(join(root, "state/tickets.yaml"))).toBe(false);
    expect((await find(config, ID)).state).toBe("new");
  });

  it("a run holding the lock gives a retry, and the same request then goes through", async () => {
    const { root, config } = setup();
    // --no-fork: the holder is one process, so killing it releases the lock. It prints once the lock is held.
    const holder = spawn("flock", ["--no-fork", "-x", join(root, "state/.lock"), "sh", "-c", "echo held; exec sleep 60"], { stdio: ["ignore", "pipe", "ignore"] });
    const gone = once(holder, "close");
    try {
      const [said] = await Promise.race([once(holder.stdout, "data"), gone]) as [unknown];
      expect(String(said)).toBe("held\n");
      expect(await promote(config, request())).toMatchObject({ ok: true, data: { outcome: "retry" } });
      expect(existsSync(join(root, "state/tickets.yaml"))).toBe(false);
    } finally {
      holder.kill("SIGKILL");
      await gone;
    }
    expect(await promote(config, request())).toMatchObject({ ok: true, data: { outcome: "recorded" } });
  }, 60_000);
});
