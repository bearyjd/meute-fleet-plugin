// Health may be "healthy" only with a positive signal that systemd was visible (review 06 runner F1):
// meute prints nothing when `systemctl --user` cannot reach the user bus, which looks identical
// to a healthy fleet.
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { health } from "../server/fleet";
import { parseHealth } from "../server/parsers";
import { copyRealMeute, makeFixtureRoot, makeSandbox, guardedRealMeute, type FixtureRoot } from "./helpers";

let box: FixtureRoot | undefined;
let server: Server | undefined;
afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = undefined;
  box?.cleanup();
  box = undefined;
});

/** A runtime dir (0700) holding a listening `bus` socket. */
async function fakeSession(dir: string): Promise<{ xdgRuntimeDir: string }> {
  const xdgRuntimeDir = join(dir, "run");
  mkdirSync(xdgRuntimeDir, { mode: 0o700 });
  const listening = createServer();
  server = listening;
  await new Promise<void>((resolve) => listening.listen(join(xdgRuntimeDir, "bus"), resolve));
  return { xdgRuntimeDir };
}

describe("M3: health trusts only what the runner passed to the child", () => {
  /** A 0700 runtime dir whose bus accepts `accepts` connections, then stops listening. Counts connections. */
  async function countingBus(dir: string, accepts: number) {
    const xdgRuntimeDir = join(dir, "run");
    mkdirSync(xdgRuntimeDir, { mode: 0o700 });
    const state = { connections: 0 };
    const listening = createServer((socket) => {
      state.connections += 1;
      socket.destroy();
      if (state.connections >= accepts) listening.close();
    });
    server = listening;
    await new Promise<void>((resolve) => listening.listen(join(xdgRuntimeDir, "bus"), resolve));
    return { xdgRuntimeDir, state };
  }
  // A stub that prints nothing (meute's reading of a healthy fleet) and records its environment.
  const recordingStub = 'env > "$(dirname "$MEUTE_ROOT")/env.out"';
  const childHadRuntimeDir = (dir: string) => /^XDG_RUNTIME_DIR=/m.test(readFileSync(join(dir, "env.out"), "utf8"));

  it("a bus that accepts once, then closes: healthy only if the child really got XDG_RUNTIME_DIR", async () => {
    const sandbox = makeSandbox(recordingStub);
    try {
      const bus = await countingBus(sandbox.dir, 1);
      const result = await health({ ...sandbox.config, xdgRuntimeDir: bus.xdgRuntimeDir });
      expect(result.ok).toBe(true);
      const state = result.ok ? result.data.state : "";
      expect(state === "healthy").toBe(childHadRuntimeDir(sandbox.dir));
      expect(state).toBe("healthy"); // the one probe (the runner's, right before the spawn) got the accept
    } finally {
      sandbox.cleanup();
    }
  });

  it("a bus that is gone before the spawn: unknown, and the child got no XDG_RUNTIME_DIR", async () => {
    const sandbox = makeSandbox(recordingStub);
    try {
      const bus = await countingBus(sandbox.dir, 1);
      await new Promise<void>((resolve, reject) => {
        const probe = connect(join(bus.xdgRuntimeDir, "bus"), () => resolve());
        probe.on("error", reject);
      }); // something else used the bus's last accept
      await new Promise((resolve) => setTimeout(resolve, 50));
      const result = await health({ ...sandbox.config, xdgRuntimeDir: bus.xdgRuntimeDir });
      expect(result).toMatchObject({ ok: true, data: { state: "unknown" } });
      expect(childHadRuntimeDir(sandbox.dir)).toBe(false);
    } finally {
      sandbox.cleanup();
    }
  });

  it("a live bus behind a path the child may not get (`/./`) is unknown: the report is what was passed", async () => {
    const sandbox = makeSandbox(recordingStub);
    try {
      const bus = await countingBus(sandbox.dir, 1_000);
      const dotted = bus.xdgRuntimeDir.replace(/\/run$/, "/./run");
      expect(await health({ ...sandbox.config, xdgRuntimeDir: dotted })).toMatchObject({ ok: true, data: { state: "unknown" } });
      expect(childHadRuntimeDir(sandbox.dir)).toBe(false);
    } finally {
      sandbox.cleanup();
    }
  });

  it("health makes no probe of its own: one bus connection per call", async () => {
    const sandbox = makeSandbox(recordingStub);
    try {
      const bus = await countingBus(sandbox.dir, 1_000);
      for (let call = 1; call <= 3; call++) {
        expect(await health({ ...sandbox.config, xdgRuntimeDir: bus.xdgRuntimeDir })).toMatchObject({ ok: true, data: { state: "healthy" } });
        expect(bus.state.connections).toBe(call);
      }
    } finally {
      sandbox.cleanup();
    }
  });
});

describe("health needs a visible user bus before it can be healthy", () => {
  it("default config (no XDG_RUNTIME_DIR) is unknown with a clear message, never healthy", async () => {
    box = makeFixtureRoot();
    const result = await health(box.config);
    expect(result).toMatchObject({ ok: true, data: { state: "unknown" } });
    expect(result.ok && result.data.problems.join(" ")).toMatch(/set XDG_RUNTIME_DIR/);
  });

  it("a configured runtime dir without a bus socket is unknown", async () => {
    box = makeFixtureRoot();
    const runtime = join(box.dir, "run");
    mkdirSync(runtime, { mode: 0o700 });
    const result = await health({ ...box.config, xdgRuntimeDir: runtime });
    expect(result).toMatchObject({ ok: true, data: { state: "unknown" } });
  });

  it("a bus socket in a runtime dir others can enter is unknown", async () => {
    box = makeFixtureRoot();
    const session = await fakeSession(box.dir);
    chmodSync(session.xdgRuntimeDir, 0o755);
    expect(await health({ ...box.config, ...session })).toMatchObject({ ok: true, data: { state: "unknown" } });
  });

  it("a regular file named bus is unknown", async () => {
    box = makeFixtureRoot();
    const runtime = join(box.dir, "run");
    mkdirSync(runtime, { mode: 0o700 });
    writeFileSync(join(runtime, "bus"), "");
    expect(await health({ ...box.config, xdgRuntimeDir: runtime }))
      .toMatchObject({ ok: true, data: { state: "unknown" } });
  });

  it("is healthy with a live bus and empty output", async () => {
    box = makeFixtureRoot();
    const session = await fakeSession(box.dir);
    expect(await health({ ...box.config, ...session })).toMatchObject({ ok: true, data: { state: "healthy", problems: [] } });
  });

  it("N3: a leftover bus socket with no listener (dead user manager) is unknown, not healthy", async () => {
    box = makeFixtureRoot();
    const runtime = join(box.dir, "run");
    mkdirSync(runtime, { mode: 0o700 });
    execFileSync("python3", ["-I", "-c", "import socket, sys; socket.socket(socket.AF_UNIX).bind(sys.argv[1])", join(runtime, "bus")]);
    const result = await health({ ...box.config, xdgRuntimeDir: runtime });
    expect(result).toMatchObject({ ok: true, data: { state: "unknown" } });
    expect(result.ok && result.data.problems.join(" ")).toMatch(/no user bus is listening/);
  });

  it("problem lines stay unhealthy without a bus (only healthy is downgraded)", async () => {
    box = makeFixtureRoot();
    box.setMode("unhealthy");
    expect(await health(box.config)).toMatchObject({ ok: true, data: { state: "unhealthy" } });
  });
});

describe("healthy needs raw-empty stdout and stderr (review 06 runner F5)", () => {
  it.each([
    ["   \n\t\n", ""], ["\u001b[0m\n", ""], ["", "  \n"], ["\n", ""],
  ])("exit 0 with stdout %j stderr %j is not healthy", (stdout, stderr) => {
    expect(parseHealth(0, stdout, stderr, "/r")).toMatchObject({ ok: true, data: { state: "unknown" } });
  });
  it("exit 0 with nothing at all is healthy (before the bus check)", () => {
    expect(parseHealth(0, "", "", "/r")).toMatchObject({ ok: true, data: { state: "healthy" } });
  });
});

const real = guardedRealMeute("health-signal");
describe.skipIf("skip" in real)(`real meute health without systemd ${"skip" in real ? `[SKIPPED: ${real.skip}]` : ""}`, () => {
  const setup = (systemctl: string) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "fleet-health-")));
    const stubs = join(dir, "stubs");
    mkdirSync(stubs, { mode: 0o755 });
    chmodSync(stubs, 0o755);
    writeFileSync(join(stubs, "systemctl"), `#!/bin/sh\n${systemctl}\n`, { mode: 0o755 });
    const config = copyRealMeute((real as { source: string }).source, join(dir, "root"));
    // The fixture log has fixed dates, which real meute reports as a stopped fleet once they age.
    writeFileSync(join(config.meuteRoot, "state/log"), "");
    // The fixture lock names pid 4242 and an old start. Meute reports a hung run if that pid is live: its own pid, or a
    // command line with run.sh in it. Which process gets 4242 is chance, so these tests hold no lock.
    rmSync(join(config.meuteRoot, "state/lock-info"));
    // Since Meute #108 the install time comes from state/timers-armed (written by install-timers) when the private HOME has no unit file.
    writeFileSync(join(config.meuteRoot, "state/timers-armed"), `${Math.floor(Date.now() / 1000)}\n`);
    return { dir, config: { ...config, runnerPath: `${stubs}:/usr/bin` } };
  };

  // Meute #92 (fixed by #108): under the plugin's private HOME there is no timer unit file, so a scan that never
  // succeeded was not reported, and a saved scan hid a daily timer that never fired.
  describe("with scan: configured, and everything else healthy", () => {
    const HOUR = 3600;
    const at = (hoursAgo: number) => Math.floor(Date.now() / 1000) - hoursAgo * HOUR;
    const iso = (epoch: number) => new Date(epoch * 1000).toISOString().replace(".000Z", "+00:00");
    /** `lastOk`: hours since the last good scan, null for a saved scan that never succeeded, undefined for no scan.json. */
    async function scanHealth(given: { armed?: number; lastOk?: number | null; emptyLog?: boolean }) {
      const { dir, config } = setup("printf 'LoadState=loaded\\nNextElapseUSecRealtime=tomorrow\\n'");
      try {
        writeFileSync(join(dir, "stubs/loginctl"), "#!/bin/sh\necho yes\n", { mode: 0o755 });
        const state = join(config.meuteRoot, "state");
        writeFileSync(join(config.meuteRoot, "repos.yaml"), "\nscan: {}\n", { flag: "a" });
        if (given.emptyLog !== true) writeFileSync(join(state, "log"), `${iso(at(1))}\tstatus=ok\trepo=sample\n`);
        if (given.armed === undefined) rmSync(join(state, "timers-armed"));
        else writeFileSync(join(state, "timers-armed"), `${at(given.armed)}\n`);
        if (given.lastOk !== undefined) {
          const last = given.lastOk === null ? null : iso(at(given.lastOk));
          writeFileSync(join(state, "scan.json"), JSON.stringify({
            version: 1, account: "someone", baseline_at: iso(at(500)), sources: {}, last_ok: last, last_scan: {}, repos: {}, queued: [], seq: 0,
          }));
        }
        const result = await health({ ...config, ...(await fakeSession(dir)), timeoutMs: 20_000 });
        if (!result.ok) throw new Error(result.error.message);
        return result.data;
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }

    it.each([
      ["no scan state, install time unknown", {}, /repository scan has never succeeded/],
      ["a saved scan without a success, install time unknown", { lastOk: null }, /repository scan has never succeeded/],
      ["no scan state, timers armed 100 h ago", { armed: 100 }, /repository scan has not succeeded for 100h/],
      ["a saved scan without a success, timers armed 100 h ago", { armed: 100, lastOk: null }, /repository scan has not succeeded for 100h/],
      ["last success 100 h ago", { armed: 1, lastOk: 100 }, /repository scan has not succeeded for 100h/],
    ])("never healthy: %s", async (_name, given, line) => {
      const data = await scanHealth(given);
      expect(data.state).toBe("unhealthy");
      expect(data.problems).toHaveLength(1);
      expect(data.problems[0]).toMatch(line);
    }, 60_000);

    it.each([
      ["timers armed 100 h ago", { armed: 100, lastOk: 1 }], ["install time unknown", { lastOk: 1 }],
    ])("a recent success is healthy: %s", async (_name, given) => {
      expect(await scanHealth(given)).toEqual({ state: "healthy", problems: [] });
    }, 60_000);

    it("a scan that never succeeded is healthy only in Meute's first day after install-timers (README, Known limits)", async () => {
      expect(await scanHealth({ armed: 1 })).toEqual({ state: "healthy", problems: [] });
    }, 60_000);

    it("a freshly saved scan does not hide a daily timer that never fired", async () => {
      const data = await scanHealth({ armed: 100, lastOk: 1, emptyLog: true });
      expect(data.state).toBe("unhealthy");
      expect(data.problems.join("\n")).toMatch(/no run has been logged yet/);
    }, 60_000);
  });

  it("systemctl exits 1 (no bus): unknown, not healthy", async () => {
    const { dir, config } = setup("exit 1");
    try {
      const result = await health({ ...config, timeoutMs: 20_000 });
      expect(result).toMatchObject({ ok: true });
      expect(result.ok && result.data.state).not.toBe("healthy");
      expect(result.ok && result.data.state).toBe("unknown");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("systemctl reports the timers not-found: unhealthy with 'not armed' lines", async () => {
    const { dir, config } = setup("echo LoadState=not-found");
    try {
      const result = await health({ ...config, timeoutMs: 20_000 });
      expect(result).toMatchObject({ ok: true, data: { state: "unhealthy" } });
      expect(result.ok && result.data.problems.join("\n")).toMatch(/not armed/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
