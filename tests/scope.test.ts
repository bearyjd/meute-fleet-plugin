// The repo picker over a stand-in managed API, and its shared rules. The rules must match Meute's
// tui/web/repos.js, whose own tests use the same cases.
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer, type RequestListener } from "node:http";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readScope, reviewRepo, setScope } from "../server/scope";
import { repoReviewRpc, scopeSetRpc } from "../shared/contracts";
import { everyText, filterRepos, fitScope, githubName, projectScope, runsNeeded, type ScopeCapacity, scopeRequest, type ScopeRow } from "../shared/scope";
import { makeSandbox } from "./helpers";

const TOKEN = "A".repeat(43);
const REV = "0123456789abcdef";
const repo = {
  id: "repo:one", name: "one", state: "on", source: "local", github: "octo/one", private: true, description: "", ready: true,
  reviews: ["audit-security"], avg_cost: 1.5, last_run: "", activity: "2026-12-01T00:00:00Z", rank: 1, section: "repos", spec: "First",
};
const raw = {
  revision: REV, writable: true, running: null, repos: [repo, { ...repo, id: "/etc/passwd" }],
  capacity: {
    runs_per_week: 8, limited_by: "timers", affordable_per_week: 38.1, avg_cost: 1.05, spent: "0.00", held_until: null,
    ceiling: { kind: "cost", value: "40.00" }, host: { ok: true, free_mb: 1 },
  },
  github: { account: "octo", loading: false, error: "gh said /home/x is bad", partial: 0 },
};

describe("repo picker over the managed API", () => {
  const cleanups: Array<() => void | Promise<void>> = [];
  afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

  async function fixture(handler: RequestListener, session: object = { scopes: ["read", "repos", "start"], capabilities: ["repos"] }) {
    const box = makeSandbox("true");
    cleanups.push(box.cleanup);
    const server = createServer((req, res) => req.url?.endsWith("/session") ? void res.end(JSON.stringify(session)) : handler(req, res));
    const directory = join(box.root, "state", "managed-api");
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const socket = join(directory, "meute.sock");
    await new Promise<void>((resolve) => server.listen(socket, resolve));
    chmodSync(socket, 0o600);
    cleanups.push(() => new Promise<void>((resolve) => { server.close(() => resolve()); }));
    writeFileSync(join(box.root, "state", "paseo-managed.json"), JSON.stringify({ token: TOKEN }), { mode: 0o600 });
    return { meuteRoot: box.root, allowManagedRuns: true };
  }
  const refuse = (status: number, error: string): RequestListener => (_req, res) => {
    res.statusCode = status;
    res.end(JSON.stringify({ ok: false, error, message: "/home/secret said no" }));
  };
  const change = { expect: REV, enable: [], disable: ["one"], add: [] };

  it("reads the scope, counts rows it cannot read, and passes on no host text", async () => {
    const result = await readScope(await fixture((_req, res) => void res.end(JSON.stringify(raw))));
    expect(result).toMatchObject({ ok: true, data: {
      canSet: true, canReview: true, unreadable: 1, repos: [{ id: "repo:one", avgCost: 1.5 }],
      github: { failed: true }, capacity: { runsPerWeek: 8, hostOk: true },
    } });
    expect(JSON.stringify(result)).not.toContain("/home");
  });

  it("says a Meute without the picker must be updated", async () => {
    const config = await fixture(refuse(404, "not-found"), { scopes: ["read"] });
    expect(await readScope(config)).toMatchObject({ ok: false, error: { code: "unsupported_version" } });
  });

  it("is off with the managed-runs setting", async () => {
    const off = { meuteRoot: "/nowhere", allowManagedRuns: false };
    for (const result of [await readScope(off), await setScope(off, change), await reviewRepo(off, { name: "one", task: "t", requestKey: "k".repeat(16) })]) {
      expect(result).toMatchObject({ ok: false, error: { code: "disabled" } });
    }
  });

  it("sends the change as typed", async () => {
    let seen = "";
    const config = await fixture((req, res) => {
      req.on("data", (chunk: Buffer) => { seen += chunk.toString(); });
      req.on("end", () => res.end(JSON.stringify({ ok: true, changed: true, enabled: [], disabled: ["one"], added: [], revision: REV })));
    });
    expect(await setScope(config, change)).toMatchObject({ ok: true, data: { disabled: ["one"] } });
    expect(JSON.parse(seen)).toEqual(change);
  });

  it("gives each refusal its own words, never Meute's", async () => {
    for (const [status, error, code] of [
      [409, "scope-changed", "scope_changed"], [409, "scope-unwritable", "scope_unwritable"], [400, "scope-refused", "scope_refused"],
      [404, "repo-not-found", "not_found"], [503, "scope-unreadable", "scope_refused"], [409, "github-off", "scope_refused"],
    ] as const) {
      const result = await setScope(await fixture(refuse(status, error)), change);
      expect(result, error).toMatchObject({ ok: false, error: { code } });
      expect(JSON.stringify(result), error).not.toContain("secret");
    }
    const review = await reviewRepo(await fixture(refuse(403, "writes-disabled")), { name: "one", task: "audit-security", requestKey: "k".repeat(16) });
    expect(review).toMatchObject({ ok: false, error: { code: "writes_disabled" } });
  });

  it("never calls a review that was not confirmed safe to repeat", async () => {
    const ask = { name: "one", task: "audit-security", requestKey: "k".repeat(16) };
    const lost: RequestListener[] = [refuse(503, "controller-failed"), (req) => void req.socket.destroy(), (_req, res) => void res.end("{}"),
      (_req, res) => void res.end(" ".repeat(600 * 1024))];
    for (const handler of lost) {
      const result = await reviewRepo(await fixture(handler), ask);
      expect(result).toMatchObject({ ok: false, error: { message: expect.stringContaining("may have started") } });
      expect(JSON.stringify(result)).not.toContain("safe");
    }
    // A refusal that is known keeps its own words: nothing started.
    expect(await reviewRepo(await fixture(refuse(409, "run-active")), ask)).toMatchObject({ ok: false, error: { code: "run_active" } });
  });

  it("offers only what the token's scopes allow", async () => {
    const list: RequestListener = (_req, res) => void res.end(JSON.stringify(raw));
    for (const [scopes, canSet, canReview] of [[["read"], false, false], [["read", "repos"], true, false], [["read", "start"], false, true]] as const) {
      expect(await readScope(await fixture(list, { scopes, capabilities: ["repos"] }))).toMatchObject({ ok: true, data: { canSet, canReview } });
    }
  });

  it("sends you to the list after a change with no clear reply", async () => {
    const unclear: RequestListener[] = [refuse(503, "controller-failed"), (req) => void req.socket.destroy(), (_req, res) => void res.end("{}"),
      (_req, res) => void res.end(" ".repeat(600 * 1024))];
    for (const handler of unclear) {
      expect(await setScope(await fixture(handler), change))
        .toMatchObject({ ok: false, error: { message: "Meute did not confirm the change. Check the list before trying again." } });
    }
  });

  it("reads the longest list Meute sends", async () => {
    const repos = Array.from({ length: 1000 }, (_, n) => ({ ...repo, id: `gh:octo/r${n}`, name: `r${n}`, state: "new", description: "😀".repeat(200) }));
    const result = await readScope(await fixture((_req, res) => void res.end(JSON.stringify({ ...raw, repos }).replaceAll("😀", "\\ud83d\\ude00"))));
    expect(result).toMatchObject({ ok: true, data: { unreadable: 0 } });
    expect(result.ok && result.data.repos.length).toBe(1000);
  });

  it("takes no path and no account from a client", () => {
    const input = (add: object) => scopeSetRpc.input.safeParse({ ...change, add: [add] }).success;
    expect(input({ id: "gh:octo/far", spec: "s" })).toBe(true);
    expect(input({ github: "octo/far", spec: "s" })).toBe(true);
    expect(input({ path: "/etc", spec: "s" })).toBe(false);
    expect(input({ github: "octo/far", spec: "s", account: "x" })).toBe(false);
    expect(input({ github: "octo/far", spec: " " })).toBe(false);
    expect(repoReviewRpc.input.safeParse({ name: "../x", task: "t", requestKey: "k".repeat(16) }).success).toBe(false);
  });
});

describe("scope rules", () => {
  const row = (over: Partial<ScopeRow>): ScopeRow => ({ id: "", name: "", state: "on", github: null, description: "", ready: true, rank: 0, ...over });
  const rows = [
    row({ id: "repo:a", name: "a", rank: 1 }), row({ id: "repo:b", name: "b", state: "off", rank: 2 }),
    row({ id: "repo:c", name: "c", rank: 3 }), row({ id: "gh:x/d", name: "d", state: "new" }),
  ];
  const cap: ScopeCapacity = { runsPerWeek: 1, limitedBy: "timers", avgCost: 2, affordablePerWeek: 5 };

  it("fits by rank, leaving unadded repos alone", () => {
    expect([...fitScope(rows, cap, 2)]).toEqual([["repo:b", true], ["repo:c", false]]);
    expect(fitScope(rows, { ...cap, runsPerWeek: null }, 2).size).toBe(0);
  });

  it("more repos wait longer and cost the same", () => {
    expect([projectScope(cap, 2), projectScope(cap, 4)]).toEqual([{ on: 2, weeks: 2, cost: 2 }, { on: 4, weeks: 4, cost: 2 }]);
    expect(runsNeeded(cap, 4, 1)).toEqual({ runs: 4, cost: 8, affordable: true });
    expect([0.1, 1, 2.5, 9].map(everyText)).toEqual(["every day", "every 7 days", "every 2.5 weeks", "every 2 months"]);
  });

  it("builds one request and names the repo that still needs a description", () => {
    const picks = new Map([["repo:a", false], ["repo:b", true], ["repo:c", true], ["gh:x/d", true]]);
    expect(scopeRequest(rows, picks, new Map()).missing?.name).toBe("d");
    expect(scopeRequest(rows, picks, new Map([["gh:x/d", " hi "]]))).toEqual({
      enable: ["b"], disable: ["a"], add: [{ id: "gh:x/d", spec: "hi" }], missing: null, count: 3,
    });
  });

  it("finds a repo by words, or by its GitHub name or URL in any case", () => {
    const listed = [row({ id: "1", name: "one", github: "Octo/One" }), row({ id: "2", name: "one-more", github: "octo/one-more", state: "off", description: "Second thing" }),
      row({ id: "3", name: "local" })];
    const found = (query: string, filter: "all" | "off" = "all") => filterRepos(listed, filter, query).map((r) => r.id);
    expect(["https://github.com/octo/one", " https://github.com/OCTO/ONE.git ", "https://github.com/Octo/One/"].map((query) => found(query)))
      .toEqual([["1"], ["1"], ["1"]]);
    expect(found("https://github.com/octo/on")).toEqual([]);
    expect(found("https://github.com/octo/one", "off")).toEqual([]);
    expect([found("octo/one"), found("octo/on"), found("thing one"), found("one"), found("")]).toEqual([["1", "2"], ["1", "2"], ["2"], ["1", "2"], ["3", "1", "2"]]);
  });

  it("reads a GitHub name or URL only", () => {
    expect(["https://github.com/a/b.git", "a/b", "a", "https://evil.io/a/b"].map(githubName)).toEqual(["a/b", "a/b", null, null]);
  });
});
