import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type RequestListener, type Server, type ServerResponse } from "node:http";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { listManaged, readBudget, writeManaged } from "../server/managed";
import { readScope } from "../server/scope";
import contribute from "../index.server";
import { fleetSettings } from "../shared/settings";
import { makeSandbox } from "./helpers";

const TOKEN = "A".repeat(43);
const RUN = "b".repeat(32);
const active = {
  id: RUN, origin: "scheduled", slot: "daily", phase: "running",
  can_stop: true, exit_code: null, reason: null, scratch_cleanup_pending: false, proof: null,
};

describe("daemon-local managed API", () => {
  const cleanups: Array<() => void | Promise<void>> = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  });

  async function fixture(handler: RequestListener) {
    const box = makeSandbox("true");
    cleanups.push(box.cleanup);
    const server: Server = createServer(handler);
    const directory = join(box.root, "state", "managed-api");
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const socket = join(directory, "meute.sock");
    // A Unix socket path is limited to about 107 bytes. Say so, instead of failing with a bare ENOENT.
    if (Buffer.byteLength(socket) > 100) {
      throw new Error(`socket path is too long (${Buffer.byteLength(socket)} bytes): set FLEET_TEST_TMPDIR to a short directory, e.g. /home/<you>/ft`);
    }
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(socket, resolve);
    });
    chmodSync(socket, 0o600);
    cleanups.push(() => new Promise<void>((resolve, reject) =>
      server.close((error) => error ? reject(error) : resolve())));
    const connection = join(box.root, "state", "paseo-managed.json");
    return {
      root: box.root, cfg: { meuteRoot: box.root, allowManagedRuns: true }, connection, socket,
      configure() { writeFileSync(connection, JSON.stringify({ token: TOKEN }), { mode: 0o600 }); },
    };
  }

  it("requires a private connection file before sending the operator credential", async () => {
    let hits = 0;
    const box = await fixture((_req, res) => { hits++; res.end(); });
    expect(await listManaged(box.cfg)).toMatchObject({ ok: false, error: { code: "not_configured" } });
    box.configure();
    chmodSync(box.connection, 0o644);
    expect(await writeManaged(box.cfg, "stop", RUN)).toMatchObject({ ok: false, error: { code: "unsafe_path" } });
    chmodSync(box.connection, 0o600);
    chmodSync(box.socket, 0o666);
    expect(await writeManaged(box.cfg, "stop", RUN)).toMatchObject({ ok: false, error: { code: "unsafe_path" } });
    chmodSync(box.socket, 0o600);
    writeFileSync(box.connection, JSON.stringify({ port: 8642, token: TOKEN }));
    expect(await writeManaged(box.cfg, "stop", RUN)).toMatchObject({ ok: false, error: { code: "invalid_config" } });
    expect(hits).toBe(0);
  });

  it("uses only a typed target and a stable stop key and never returns the credential", async () => {
    const posts: Array<{ run_id: string; request_key: string }> = [];
    const box = await fixture((req, res) => {
      expect(req.headers.authorization).toBe(`Bearer ${TOKEN}`);
      if (req.url?.endsWith("/session")) return res.end(JSON.stringify({ scopes: ["read", "stop"] }));
      if (req.url?.includes("/runs")) return res.end(JSON.stringify({ runs: [active] }));
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        posts.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        res.statusCode = 202;
        res.end(JSON.stringify({ ...active, phase: "stopping", can_stop: false }));
      });
    });
    box.configure();
    const listing = await listManaged(box.cfg);
    expect(listing).toMatchObject({ ok: true, data: { canStart: false, canStop: true } });
    expect(JSON.stringify(listing)).not.toContain(TOKEN);
    for (let i = 0; i < 2; i++) {
      expect(await writeManaged(box.cfg, "stop", RUN)).toMatchObject({ ok: true, data: { phase: "stopping" } });
    }
    expect(posts).toEqual([posts[0], posts[0]]);
    expect(posts[0]).toEqual({ run_id: RUN, request_key: expect.stringMatching(/^paseo-[a-f0-9]{64}$/) });
  });

  it("refuses a stopped response without proof and a stop for a different identity", async () => {
    let result = { ...active, phase: "stopped" };
    const box = await fixture((_req, res) => { res.end(JSON.stringify(result)); });
    box.configure();
    expect(await writeManaged(box.cfg, "stop", RUN)).toMatchObject({ ok: false, error: { code: "malformed" } });
    result = { ...active, id: "c".repeat(32) };
    expect(await writeManaged(box.cfg, "stop", RUN)).toMatchObject({ ok: false, error: { code: "malformed" } });
  });

  it("shares the reconcile scope and requires an explicit reconciliation receipt", async () => {
    const pending = { ...active, phase: "unconfirmed", can_stop: false, fleet_hold: true };
    let reply: typeof pending & {
      reconciliation?: { operator: string; evidence: string; observed_at: number };
    } = pending;
    const posts: unknown[] = [];
    const box = await fixture((req, res) => {
      if (req.url?.endsWith("/session")) return res.end(JSON.stringify({ scopes: ["read", "reconcile"] }));
      if (req.url?.includes("/runs")) return res.end(JSON.stringify({ runs: [pending] }));
      expect(req.url).toBe("/api/v1/managed/reconcile");
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        posts.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        res.end(JSON.stringify(reply));
      });
    });
    box.configure();
    expect(await listManaged(box.cfg)).toMatchObject({
      ok: true, data: { canReconcile: true, canStop: false, runs: [{ fleet_hold: true }] },
    });
    expect(await writeManaged(box.cfg, "reconcile", RUN)).toMatchObject({ ok: false, error: { code: "malformed" } });
    reply = { ...pending, fleet_hold: false };
    expect(await writeManaged(box.cfg, "reconcile", RUN)).toMatchObject({ ok: false, error: { code: "malformed" } });
    reply = { ...pending, fleet_hold: false,
      reconciliation: { operator: "operator", evidence: "cgroup-drained", observed_at: 10 },
    };
    expect(await writeManaged(box.cfg, "reconcile", RUN)).toMatchObject({
      ok: true, data: { phase: "unconfirmed", proof: null, fleet_hold: false },
    });
    expect(posts[0]).toEqual(posts[1]);
  });

  describe("the setting is what turns it on", () => {
    it("off: no socket access and no token read, on every call", async () => {
      let hits = 0;
      const box = await fixture((_req, res) => { hits++; res.end("{}"); });
      box.configure();
      // A directory in place of the token file would error loudly if anything opened it.
      const off = { meuteRoot: box.root };
      for (const config of [off, { ...off, allowManagedRuns: false }]) {
        expect(await listManaged(config)).toMatchObject({ ok: false, error: { code: "disabled" } });
        for (const op of ["start", "stop", "reconcile"] as const) {
          expect(await writeManaged(config, op, RUN)).toMatchObject({ ok: false, error: { code: "disabled" } });
        }
      }
      expect(hits).toBe(0);
    });

    it("off: not even a missing or unsafe connection file is looked at", async () => {
      const box = await fixture((_req, res) => res.end("{}"));
      box.configure();
      chmodSync(box.connection, 0o644); // would be unsafe_path if read
      expect(await listManaged({ meuteRoot: box.root, allowManagedRuns: false }))
        .toMatchObject({ error: { code: "disabled" } });
      expect(await listManaged(box.cfg)).toMatchObject({ error: { code: "unsafe_path" } });
    });
  });

  describe("through the plugin entry", () => {
    it.each([[false], [true]])("allowManagedRuns %s decides every managed RPC before the socket", async (allowed) => {
      let hits = 0;
      const box = await fixture((req, res) => {
        hits++;
        if (req.url?.endsWith("/session")) return res.end(JSON.stringify({ scopes: ["read", "start", "stop", "reconcile"] }));
        res.end(JSON.stringify({ runs: [active] }));
      });
      box.configure();
      chmodSync(box.connection, 0o644); // an unsafe file: reading it would answer unsafe_path, not disabled
      const values = fleetSettings.schema.parse({ meuteRoot: box.root, meutePath: join(box.root, "bin", "meute"), allowManagedRuns: allowed });
      const handlers = new Map<string, (input: unknown) => Promise<unknown>>();
      contribute({
        registerSettings: () => ({ read: async () => ({ status: "ready", values, revision: "1" }), subscribe: () => () => {} }),
        handle: (contract: { name: string }, handler: (input: unknown) => Promise<unknown>) => handlers.set(contract.name, handler),
      } as never);
      const calls: Array<[string, unknown]> = [["fleet.managed.list", {}], ["fleet.managed.start", { selectionId: RUN }],
        ["fleet.managed.stop", { runId: RUN }], ["fleet.managed.reconcile", { runId: RUN }],
        ["fleet.managed.budget", {}], ["fleet.managed.budget.set", { kind: "cost", amount: "1", expect: "none" }]];
      for (const [name, input] of calls) {
        const answer = await handlers.get(name)!(input);
        expect(answer, name).toMatchObject({ ok: false, error: { code: allowed ? "unsafe_path" : "disabled" } });
      }
      expect(hits).toBe(0);
    });
  });

  describe("Meute's refusals", () => {
    const refuse = (status: number, error: string, extra: object = {}) => (_req: unknown, res: ServerResponse) => {
      res.statusCode = status;
      res.end(JSON.stringify({ ok: false, error, message: "RAW <b>server</b> text", ...extra }));
    };
    const cases: Array<[number, string, string, RegExp]> = [
      [403, "writes-disabled", "writes_disabled", /Starting runs is disabled.*Stop and reconcile may still work/i],
      [409, "fleet-held", "fleet_held", /fleet is held.*reconcile/i],
      [409, "run-active", "run_active", /already starting or running/i],
      [503, "systemd-too-old", "systemd_too_old", /older than managed runs need/i],
      [409, "key-conflict", "key_conflict", /request key/i],
      [409, "selection-consumed", "selection_consumed", /already started/i],
      [409, "selection-changed", "selection_changed", /configuration changed/i],
      [409, "selection-inactive", "selection_inactive", /cancelled or has expired/i],
      [409, "container-run", "container_run", /container/i],
      [409, "run-not-unconfirmed", "run_not_unconfirmed", /not awaiting reconciliation: it may still be running or stopping, or already be settled/i],
      [409, "reconciliation-evidence-unavailable", "evidence_unavailable", /could not verify/i],
      [403, "permission-denied", "credential_refused", /credential/i],
      [500, "internal-error", "unavailable", /try again/i],
      [404, "not-found", "not_found", /does not know/i],
      [403, "forbidden", "credential_refused", /credential/i],
      [401, "unauthorized", "credential_refused", /credential/i],
      [409, "something-new", "invalid_input", /does not recognise/i],
      [400, "bad-request", "invalid_input", /malformed/i],
      [503, "unavailable", "unavailable", /try again/i],
    ];
    it.each(cases)("%i %s maps to %s with its own plain message", async (status, code, mapped, text) => {
      const box = await fixture(refuse(status, code));
      box.configure();
      const result = await writeManaged(box.cfg, "stop", RUN);
      expect(result).toMatchObject({ ok: false, error: { code: mapped } });
      const message = result.ok ? "" : result.error.message;
      expect(message).toMatch(text);
      expect(message).not.toContain("RAW");
      expect(message.length).toBeLessThan(300);
    });

    it("a 403 that is not writes-disabled is the credential, even with a known 409 code in the body", async () => {
      const box = await fixture(refuse(403, "fleet-held"));
      box.configure();
      expect(await writeManaged(box.cfg, "start", RUN)).toMatchObject({ error: { code: "credential_refused" } });
    });

    it.each([["not json at all"], ['{"ok":true,"error":"fleet-held"}'], ['{"ok":false,"error":"Fleet-Held"}'],
      [JSON.stringify({ ok: false, error: "x".repeat(70) })], ["x".repeat(9000)]])("an unusable body (%s) falls back by status", async (body) => {
      const box = await fixture((_req, res) => { res.statusCode = 409; res.end(body); });
      box.configure();
      expect(await writeManaged(box.cfg, "stop", RUN)).toMatchObject({
        ok: false, error: { code: "invalid_input", message: expect.stringMatching(/does not recognise/) },
      });
    });

    it("a refusal body over the cap is never buffered whole", async () => {
      const box = await fixture((_req, res) => {
        res.statusCode = 409;
        res.end(JSON.stringify({ ok: false, error: "fleet-held", message: "m", pad: "x".repeat(100_000) }));
      });
      box.configure();
      expect(await writeManaged(box.cfg, "stop", RUN)).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    });

    it("a dead socket and a 503 are try-again, never a success", async () => {
      const box = await fixture((req, _res) => { req.socket.destroy(); });
      box.configure();
      expect(await writeManaged(box.cfg, "stop", RUN)).toMatchObject({
        ok: false, error: { code: "unavailable", message: expect.stringMatching(/try again/i) },
      });
    });

    it.each<[string, RequestListener]>([
      ["a dropped connection", (req) => { req.socket.destroy(); }],
      ["a 503", (_req, res) => { res.statusCode = 503; res.end("{}"); }],
      ["a 503 with a long body", (_req, res) => { res.statusCode = 503; res.end("x".repeat(9000)); }],
      // A read sends two requests: the second can arrive after a failed check put the real timers back.
      ["no answer in time", () => { if (vi.isFakeTimers()) vi.advanceTimersByTime(22_000); }],
    ])("after %s only a write that carries a key says that repeating it is safe", async (_name, handler) => {
      const box = await fixture(handler);
      box.configure();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        for (const read of [listManaged, readBudget, readScope]) {
          const result = await read(box.cfg);
          expect(result.ok ? "" : result.error.message, read.name).toMatch(/^Meute.*\. Try again\.$/);
        }
        for (const operation of ["start", "stop", "reconcile"] as const) {
          const result = await writeManaged(box.cfg, operation, RUN);
          expect(result.ok ? "" : result.error.message, operation)
            .toMatch(/ Try again\. Repeating the request is safe: it carries the same request key\.$/);
        }
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe("the list", () => {
    const listing = (body: unknown, scopes: unknown = ["read", "stop"], extra: object = {}) =>
      (req: IncomingMessage, res: ServerResponse) => {
        if (req.url?.endsWith("/session")) return res.end(JSON.stringify({ scopes, ...extra }));
        return res.end(JSON.stringify(body));
      };

    it("asks for at most 50 runs", async () => {
      const urls: string[] = [];
      const box = await fixture((req, res) => {
        urls.push(req.url ?? "");
        listing({ runs: [] })(req, res);
      });
      box.configure();
      await listManaged(box.cfg);
      expect(urls.sort()).toEqual(["/api/v1/managed/runs?limit=50", "/api/v1/managed/session"]);
    });

    it("works with an older Meute: no api_version, no truncated", async () => {
      const box = await fixture(listing({ runs: [active] }));
      box.configure();
      expect(await listManaged(box.cfg)).toMatchObject({
        ok: true, data: { truncated: false, unreadable: 0, apiVersion: null, runs: [{ id: RUN }] },
      });
    });

    it("accepts truncated and api_version 1, and ignores unknown fields and scopes", async () => {
      const box = await fixture(listing({ runs: [{ ...active, future: { a: 1 } }], truncated: true, more: 1 },
        ["read", "stop", "teleport"], { api_version: 1, extra: true }));
      box.configure();
      expect(await listManaged(box.cfg)).toMatchObject({
        ok: true, data: { truncated: true, apiVersion: 1, canStop: true, canStart: false, runs: [{ id: RUN }] },
      });
    });

    it("refuses an api_version this plugin does not understand", async () => {
      const box = await fixture(listing({ runs: [] }, ["read"], { api_version: 2 }));
      box.configure();
      expect(await listManaged(box.cfg)).toMatchObject({ ok: false, error: { code: "unsupported_version" } });
    });

    it("shows an unknown phase as a neutral row with no actions, and keeps the others", async () => {
      const odd = { ...active, id: "d".repeat(32), phase: "quarantined", can_stop: true, proof: { weird: 1 } };
      const box = await fixture(listing({ runs: [odd, active] }, ["read", "stop", "reconcile"]));
      box.configure();
      const result = await listManaged(box.cfg);
      expect(result).toMatchObject({ ok: true, data: { unreadable: 0 } });
      const runs = result.ok ? result.data.runs : [];
      expect(runs.map((run) => [run.phase, run.can_stop])).toEqual([["running", true], ["unknown", false]]);
      expect(runs[0]).toMatchObject({ proof: null, reconciliation: null });
    });

    it("one bad row is counted and does not hide the others", async () => {
      const bad = [
        "text", null, { ...active, id: "short" }, { ...active, id: "e".repeat(32), origin: "alien" },
        { ...active, id: "f".repeat(32), phase: "stopped", proof: null },
        { ...active, id: "a".repeat(32), phase: "unconfirmed", reconciliation: { operator: "o", evidence: "vibes", observed_at: 1 } },
      ];
      const box = await fixture(listing({ runs: [bad[0], active, ...bad.slice(1)] }));
      box.configure();
      expect(await listManaged(box.cfg)).toMatchObject({
        ok: true, data: { unreadable: 6, runs: [{ id: RUN }] },
      });
    });

    it("a list that is not a list is malformed", async () => {
      const box = await fixture(listing({ runs: "nope" }));
      box.configure();
      expect(await listManaged(box.cfg)).toMatchObject({ ok: false, error: { code: "malformed" } });
    });

    it("write results keep the strict shapes: an unknown phase is not accepted as a stop result", async () => {
      const box = await fixture((_req, res) => { res.end(JSON.stringify({ ...active, phase: "quarantined" })); });
      box.configure();
      expect(await writeManaged(box.cfg, "stop", RUN)).toMatchObject({ ok: false, error: { code: "malformed" } });
    });
  });

  describe("stopping a run", () => {
    const stopper = (status: number, reply: object) => async () => {
      const box = await fixture((_req, res) => { res.statusCode = status; res.end(JSON.stringify(reply)); });
      box.configure();
      return writeManaged(box.cfg, "stop", RUN);
    };
    it("a 202 stopping reply is a request, not a stop", async () => {
      expect(await stopper(202, { ...active, phase: "stopping", can_stop: false })())
        .toMatchObject({ ok: true, data: { phase: "stopping", proof: null } });
    });
    it("a 200 stopped reply with the unit proof is accepted, and unknown proof fields are ignored", async () => {
      expect(await stopper(200, { ...active, phase: "stopped", can_stop: false,
        proof: { result: "done", cgroup_empty: true, invocation: "abc", job: "/j", boot: "b", observed_at: 3 } })())
        .toMatchObject({ ok: true, data: { phase: "stopped", proof: { result: "done" } } });
    });
    it("a launching run closed directly is stopped with admission-closed evidence and no hold", async () => {
      expect(await stopper(200, { ...active, phase: "stopped", can_stop: false, fleet_hold: false,
        proof: { evidence: "admission-closed", operator: "op", observed_at: 9 }, retire_pending: false })())
        .toMatchObject({ ok: true, data: { phase: "stopped", fleet_hold: false, proof: { evidence: "admission-closed" } } });
    });
    it.each([
      [{ evidence: "cgroup-drained" }], [{ result: "done" }], [{ result: "done", cgroup_empty: false }], [{}], [null],
    ])("a stopped reply whose proof is %j is refused", async (proof) => {
      expect(await stopper(200, { ...active, phase: "stopped", can_stop: false, proof })())
        .toMatchObject({ ok: false, error: { code: "malformed" } });
    });
    it("the list shows such a stopped run and refuses a stopped row with a bad proof", async () => {
      const good = { ...active, phase: "stopped", can_stop: false, proof: { evidence: "admission-closed" } };
      const bad = { ...good, id: "c".repeat(32), proof: { evidence: "vibes" } };
      const box = await fixture((req, res) => {
        res.end(JSON.stringify(req.url?.endsWith("/session") ? { scopes: ["read"] } : { runs: [good, bad] }));
      });
      box.configure();
      expect(await listManaged(box.cfg)).toMatchObject({ ok: true, data: { unreadable: 1, runs: [{ id: RUN, phase: "stopped" }] } });
    });
  });

  describe("live runs are never dropped by the cap", () => {
    const done = (i: number) => ({ ...active, id: i.toString(16).padStart(32, "0"), phase: "finished",
      can_stop: false, exit_code: 0 });
    const serve = (runs: unknown[]) => (req: IncomingMessage, res: ServerResponse) => {
      res.end(JSON.stringify(req.url?.endsWith("/session") ? { scopes: ["read", "stop", "reconcile"] } : { runs }));
    };
    it("an old running row behind 700 newer finished rows still offers Stop", async () => {
      const box = await fixture(serve([...Array.from({ length: 700 }, (_, i) => done(i + 1)), active]));
      box.configure();
      const result = await listManaged(box.cfg);
      const runs = result.ok ? result.data.runs : [];
      expect(runs[0]).toMatchObject({ id: RUN, can_stop: true });
      expect(runs).toHaveLength(201);
      expect(result).toMatchObject({ ok: true, data: { truncated: true, liveOverCap: false } });
    });
    it("a held unconfirmed row and a stopping row survive, an already reconciled one is history", async () => {
      const held = { ...active, id: "d".repeat(32), phase: "unconfirmed", can_stop: false, fleet_hold: true };
      const stopping = { ...active, id: "e".repeat(32), phase: "stopping", can_stop: false };
      const reconciled = { ...held, id: "f".repeat(32), fleet_hold: false,
        reconciliation: { operator: "o", evidence: "cgroup-drained", observed_at: 1 } };
      const box = await fixture(serve([reconciled, ...Array.from({ length: 300 }, (_, i) => done(i + 1)), held, stopping]));
      box.configure();
      const result = await listManaged(box.cfg);
      const runs = result.ok ? result.data.runs : [];
      expect(runs.slice(0, 2).map((run) => run.id).sort()).toEqual(["d".repeat(32), "e".repeat(32)]);
      expect(runs.some((run) => run.id === "f".repeat(32))).toBe(true);
      expect(runs).toHaveLength(202);
    });
    it("a row of an unknown phase that holds the fleet is kept past the cap", async () => {
      const odd = { ...active, id: "9".repeat(32), phase: "quarantined", can_stop: false, fleet_hold: true };
      const box = await fixture(serve([...Array.from({ length: 300 }, (_, i) => done(i + 1)), odd]));
      box.configure();
      const result = await listManaged(box.cfg);
      expect(result.ok && result.data.runs[0]).toMatchObject({ id: "9".repeat(32), phase: "unknown", fleet_hold: true });
    });
    it("more live runs than the cap are all kept and flagged", async () => {
      const live = Array.from({ length: 230 }, (_, i) => ({ ...active, id: (i + 1).toString(16).padStart(32, "0") }));
      const box = await fixture(serve(live));
      box.configure();
      const result = await listManaged(box.cfg);
      expect(result).toMatchObject({ ok: true, data: { liveOverCap: true } });
      expect(result.ok && result.data.runs.length).toBe(230);
    });
    it("can_stop counts only for launching and running rows", async () => {
      const rows = [
        { ...active, id: "1".repeat(32), phase: "finished", exit_code: 0 },
        { ...active, id: "2".repeat(32), phase: "stopped", proof: { result: "done", cgroup_empty: true } },
        { ...active, id: "3".repeat(32), phase: "launching" },
        active,
      ];
      const box = await fixture(serve(rows));
      box.configure();
      const result = await listManaged(box.cfg);
      const flags = new Map((result.ok ? result.data.runs : []).map((run) => [run.phase, run.can_stop]));
      expect(flags).toEqual(new Map([["launching", true], ["running", true], ["finished", false], ["stopped", false]]));
    });
    it("retire_pending is optional and read as a boolean", async () => {
      const stopped = { ...active, phase: "stopped", can_stop: false, proof: { evidence: "admission-closed" } };
      const box = await fixture(serve([{ ...stopped, retire_pending: true }, { ...stopped, id: "c".repeat(32) },
        { ...stopped, id: "d".repeat(32), retire_pending: "yes" }]));
      box.configure();
      const result = await listManaged(box.cfg);
      expect((result.ok ? result.data.runs : []).map((run) => run.retire_pending)).toEqual([true, false, false]);
    });
  });

  describe("the request key", () => {
    it("is stable per operation and target, and distinct across both", async () => {
      const keys: string[] = [];
      const box = await fixture((req, res) => {
        const chunks: Buffer[] = [];
        req.on("data", (chunk: Buffer) => chunks.push(chunk));
        req.on("end", () => {
          keys.push((JSON.parse(Buffer.concat(chunks).toString("utf8")) as { request_key: string }).request_key);
          res.statusCode = 400;
          res.end("{}");
        });
      });
      box.configure();
      const other = "c".repeat(32);
      for (const [op, id] of [["stop", RUN], ["stop", RUN], ["stop", other], ["reconcile", RUN], ["start", RUN]] as const) {
        await writeManaged(box.cfg, op, id);
      }
      expect(keys[0]).toBe(keys[1]);
      expect(new Set(keys).size).toBe(4);
    });

    it("a reconcile Meute refused, then succeeded, is sent with the same key and the success is accepted", async () => {
      // Meute stores a key only when the action took effect: a refusal leaves nothing to replay.
      const pending = { ...active, phase: "unconfirmed", can_stop: false, fleet_hold: true };
      const seen: string[] = [];
      let answer = 0;
      const box = await fixture((req, res) => {
        const chunks: Buffer[] = [];
        req.on("data", (chunk: Buffer) => chunks.push(chunk));
        req.on("end", () => {
          seen.push((JSON.parse(Buffer.concat(chunks).toString("utf8")) as { request_key: string }).request_key);
          if (answer++ === 0) {
            res.statusCode = 409;
            return res.end(JSON.stringify({ ok: false, error: "reconciliation-evidence-unavailable" }));
          }
          res.end(JSON.stringify({ ...pending, fleet_hold: false,
            reconciliation: { operator: "op", evidence: "cgroup-drained", observed_at: 5 } }));
        });
      });
      box.configure();
      expect(await writeManaged(box.cfg, "reconcile", RUN)).toMatchObject({ error: { code: "evidence_unavailable" } });
      expect(await writeManaged(box.cfg, "reconcile", RUN)).toMatchObject({ ok: true });
      expect(seen[0]).toBe(seen[1]);
    });
  });
});
