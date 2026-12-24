// The README, the RPC list and the allowlist must agree, and the managed-run text must stay honest.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ALLOWLIST } from "../server/runner";
import { ALL_RPCS } from "../shared/contracts";
import { fleetSettings } from "../shared/settings";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (name: string) => readFileSync(join(ROOT, name), "utf8");
const README = read("README.md");
const flat = (text: string) => text.replace(/\s+/g, " ");
const tableRows = (heading: RegExp) => {
  const start = README.search(heading);
  expect(start, String(heading)).toBeGreaterThanOrEqual(0);
  const block: string[] = [];
  for (const line of README.slice(start).split("\n")) {
    if (!line.startsWith("|")) break;
    block.push(line);
  }
  return block.slice(2).map((line) => line.split("|").slice(1, -1).map((cell) => cell.trim()));
};
const ticks = (cell: string) => [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1]!);

describe("README RPC table", () => {
  const rows = () => tableRows(/\| RPC \| What it does \| Setting \|/);
  it("lists exactly the RPCs the plugin registers", () => {
    const documented = rows().flatMap((row) => ticks(row[0]!));
    expect(documented.sort()).toEqual(ALL_RPCS.map((rpc) => rpc.name).sort());
  });
  it("names the setting that gates each write RPC, and none for the reads", () => {
    const setting = new Map(rows().flatMap((row) => ticks(row[0]!).map((name) => [name, ticks(row[2]!)[0] ?? "none"] as const)));
    expect(setting.get("fleet.finding.decide")).toBe("allowDecisions");
    for (const name of ["fleet.managed.list", "fleet.managed.start", "fleet.managed.stop", "fleet.managed.reconcile"]) {
      expect(setting.get(name), name).toBe("allowManagedRuns");
    }
    for (const name of ["fleet.findings.list", "fleet.finding.get", "fleet.report.get", "fleet.readiness.get", "fleet.health.get", "fleet.run.status"]) {
      expect(setting.get(name), name).toBe("none");
    }
    const shape = fleetSettings.schema.shape;
    expect(Object.keys(shape)).toEqual(expect.arrayContaining(["allowDecisions", "allowManagedRuns"]));
  });
});

describe("README allowlist table", () => {
  it("lists exactly the command ids in the runner's allowlist", () => {
    const ids = tableRows(/\| id \| argv \(exec'd directly, no shell\)/).map((row) => ticks(row[0]!)[0]);
    expect(ids.sort()).toEqual(Object.keys(ALLOWLIST).sort());
  });
});

describe("managed run controls are documented as what they are", () => {
  const managed = flat(README.slice(README.indexOf("## Managed run controls (off by default)"),
    README.indexOf("## Dismiss and resolve")));
  it("is off by default in the schema, and the README says so", () => {
    expect(fleetSettings.schema.parse({}).allowManagedRuns).toBe(false);
    expect(README).toMatch(/^## Managed run controls \(off by default\)$/m);
    expect(README).toMatch(/\[managed run controls\]\(#managed-run-controls-off-by-default\)/);
  });
  it("uses the label the Settings screen shows", () => {
    expect(managed).toContain('"Allow managed run controls"');
    expect(read("client/settings-screen.tsx")).toContain('label="Allow managed run controls"');
  });
  it.each([
    ["spends the Claude subscription", /spend the Claude subscription/],
    ["scopes of the configured token", /scopes of the configured Meute token/],
    ["every plugin or device sharing the daemon", /every plugin or device sharing it/],
    ["wider than dismiss and resolve", /wider exposure than dismiss and resolve/],
    ["the token file is not read while off", /connection file with the token is not read, the socket is not opened/],
    ["asks for 50 runs", /\?limit=50/],
    ["needs the managed API Meute build", /needs a Meute build that has the managed API/],
    ["in Meute main from the merge commit", /in Meute's main branch from `1efd82c`/],
    ["pinned commit has it", /`ec8a523`, includes it/],
    ["says what was and was not exercised", /read only through its session and run-list calls, with a read-only token, on one real host running Meute `7c49d37`/],
    ["says the budget was exercised in a sandbox and is not gated by fleet-writes", /`readBudget` and `setBudget` were run against a real Meute[\s\S]*does not gate a budget change on `state\/fleet-writes\.enabled`[\s\S]*Not exercised: the plugin's RPC and UI layers against that Meute, a real `claude`, and a cap blocking a start/],
    ["says start, stop and reconcile were run in a sandbox, not on the live fleet", /Start, stop and reconcile were run against a real Meute at `7c49d37` in a throwaway systemd container, by direct calls to its socket with a stub in place of the agent: not through this plugin's code and never on the live fleet/],
    ["says fleet-held was seen only for an unconfirmed stop", /`fleet-held` refusal was seen only for an unconfirmed stop, never for a run that was still running/],
    ["says run-active is Meute #102 behaviour seen by direct calls", /refused with 409 `run-active`; that was seen in a throwaway container on #102's branch commits, by direct calls, not through this plugin and not on the live fleet/],
    ["says the post-restart window needs a listener outside the user manager, and what was not tested", /A dead run can read `running` for a while only when the Meute listener survives the restart[\s\S]*under one second[\s\S]*a stop returns 200 on that already unconfirmed run[\s\S]*2026-12-16[\s\S]*With `kill -9` of the user manager[\s\S]*kept reading `running`[\s\S]*Tokens with scopes `stop` and `read,stop` were refused start and reconcile[\s\S]*Not covered: the screens for these actions, a phone, a real `claude` or `codex`, a live fleet or a real systemd host/],
    ["says a concurrent start is accepted, then ends with exit code 11", /ended `finished` with exit code 11 \(the fleet lock\)/],
  ])("states: %s", (_label, pattern) => expect(managed).toMatch(pattern));
  it("the limit in the README is the one the code sends", () => {
    expect(read("server/managed.ts")).toContain("const LIST_LIMIT = 50;");
    expect(read("server/managed.ts")).toContain("runs?limit=${LIST_LIMIT}");
  });
  it("the threat model names both opt-ins", () => {
    const top = flat(README.split("\n").slice(0, 50).join("\n"));
    expect(top).toMatch(/Three independent opt-ins, all off by default/);
    expect(top).toMatch(/wider exposure than dismiss and\s+resolve/);
  });
  it.each([
    ["OVERVIEW.md", /in Meute main from `1efd82c` \(the pinned commit `ec8a523` has it\)/],
    ["WHY.md", /This describes Meute at commit `ec8a523`[\s\S]*in Meute main from `1efd82c`; the commit above has it\)/],
    ["INSTALL.md", /in Meute main from `1efd82c`; commit `ec8a523` has it\)/],
  ])("%s says the feature needs a Meute build with the managed API, which the pinned commit has", (name, pattern) => {
    const text = flat(read(name));
    expect(text).toMatch(/managed API/);
    expect(text).toMatch(/in Meute main from `1efd82c`/);
    expect(text).toMatch(pattern);
  });
  it("no document still claims the plugin is read-only without both switches", () => {
    for (const name of ["README.md", "OVERVIEW.md", "WHY.md", "INSTALL.md"]) {
      expect(flat(read(name)), name).not.toMatch(/read-only unless you turn on dismiss/i);
    }
    expect(flat(read("OVERVIEW.md"))).toMatch(/all off by default/);
  });
  it("the manifest says managed runs are opt-in", () => {
    const manifest = JSON.parse(read("paseo-plugin.json")) as { description: string };
    expect(manifest.description).toMatch(/opt-in managed run controls/);
    expect(manifest.description).toMatch(/off by default/);
  });
});
