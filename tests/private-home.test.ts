// The child's private HOME (re-review 08 M1, S1, S2): a temp dir that fails verification is
// removed again and the error names the cause; replaced HOMEs are removed, so polling does not
// pile up directories; ancestors and owner are checked. A HOME a child still uses is not removed.
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSandbox, type Sandbox } from "./helpers";

// S2 needs a HOME owned by another uid while its ancestors pass: lstat reports a foreign owner
// for meute-fleet-home-* entries while `foreignHomes.on` is set (no privileges needed).
const foreignHomes = vi.hoisted(() => ({ on: false }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  const lstat = (async (path: string, options?: { bigint?: boolean }) => {
    const info = await real.lstat(path, options as never);
    if (!foreignHomes.on || !String(path).split("/").pop()!.startsWith("meute-fleet-home-")) return info;
    return new Proxy(info, { get: (target, key) => (key === "uid" ? Number(target.uid) + 4242 : Reflect.get(target, key) as unknown) });
  }) as typeof real.lstat;
  return { ...real, lstat, default: { ...real, lstat } };
});

type Session = typeof import("../server/session");
type Runner = typeof import("../server/runner");
const uid = process.getuid?.() ?? 0;
const savedTmp = process.env["TMPDIR"];
let box: Sandbox | undefined;
let session: Session;

beforeEach(async () => {
  vi.resetModules(); // a fresh module: no HOME carried over from another test
  session = await import("../server/session");
});
afterEach(() => {
  process.removeListener("exit", session.removePrivateHomes); // each test has its own module
  process.env["TMPDIR"] = savedTmp;
  foreignHomes.on = false;
  box?.cleanup();
  box = undefined;
});

const homes = (dir: string) => readdirSync(dir).filter((name) => name.startsWith("meute-fleet-home-"));

/** TMPDIR = <box>/<parentMode dir>/tmp (0700). */
function tempUnder(parentMode: number): string {
  box = makeSandbox("true");
  const parent = join(box.dir, "parent");
  mkdirSync(join(parent, "tmp"), { recursive: true, mode: 0o700 });
  chmodSync(parent, parentMode);
  process.env["TMPDIR"] = join(parent, "tmp");
  return join(parent, "tmp");
}

describe("a temp dir that fails verification", () => {
  it("S1: TMPDIR under a 0777 parent gives no HOME, and M1: three calls leave no directory", async () => {
    const temp = tempUnder(0o777);
    for (let call = 0; call < 3; call++) expect(await session.privateHome()).toBeNull();
    expect(homes(temp)).toEqual([]);
  });

  it("S2: a HOME not owned by the daemon user is refused and removed", async () => {
    const temp = tempUnder(0o700);
    for (let call = 0; call < 3; call++) expect(await session.privateHome(uid + 1)).toBeNull();
    expect(homes(temp)).toEqual([]);
    expect(await session.privateHome(uid)).not.toBeNull(); // the same TMPDIR works for the real owner
  });

  it("S2: a HOME owned by another user is refused even when every directory above it passes", async () => {
    const temp = tempUnder(0o700);
    foreignHomes.on = true;
    expect(await session.privateHome()).toBeNull();
    foreignHomes.on = false;
    expect(homes(temp)).toEqual([]);
  });

  it("the runner's error names the cause and what to set", async () => {
    tempUnder(0o777);
    const runner: Runner = await import("../server/runner");
    const result = await runner.runAllowlisted(box!.config, "health");
    expect(result).toMatchObject({ ok: false, code: "unavailable" });
    expect(!result.ok && result.message).toMatch(/temp dir \(TMPDIR, default \/tmp\).*owned by another user or open to others.*set TMPDIR/);
  });
});

describe("HOMEs do not pile up", () => {
  it("one HOME is shared while intact; a replaced one is removed", async () => {
    const temp = tempUnder(0o700);
    const first = (await session.privateHome())!;
    expect(await session.privateHome()).toBe(first);
    writeFileSync(join(first, ".gitconfig"), ""); // the child wrote into it
    const second = (await session.privateHome())!;
    expect(second).not.toBe(first);
    expect(existsSync(first)).toBe(false);
    chmodSync(second, 0o755); // changed mode, still empty
    const third = (await session.privateHome())!;
    expect(existsSync(second)).toBe(false);
    expect(homes(temp)).toEqual([third.split("/").pop()]);
  });

  it("a replaced HOME that is neither private nor empty is left alone (it may hold another user's files)", async () => {
    const temp = tempUnder(0o700);
    const first = (await session.privateHome())!;
    writeFileSync(join(first, "planted"), "");
    chmodSync(first, 0o777);
    await session.privateHome();
    expect(existsSync(join(first, "planted"))).toBe(true);
    expect(homes(temp).length).toBe(2);
  });

  it("the HOME is removed when the process exits", async () => {
    const temp = tempUnder(0o700);
    const home = (await session.privateHome())!;
    writeFileSync(join(home, "x"), "");
    expect(process.listeners("exit")).toContain(session.removePrivateHomes);
    session.removePrivateHomes();
    expect(homes(temp)).toEqual([]);
    expect(lstatSync(temp).isDirectory()).toBe(true);
    process.removeListener("exit", session.removePrivateHomes);
  });
});

describe("a HOME in use is not removed", () => {
  const beside = '"$(dirname "$MEUTE_ROOT")"';
  const until = async (ready: () => boolean) => vi.waitFor(() => expect(ready()).toBe(true), { timeout: 10_000, interval: 10 });
  /** A stub in a sandbox under its own private TMPDIR, and a fresh runner that shares `session`. */
  async function runnerWith(stub: string) {
    const temp = tempUnder(0o700);
    writeFileSync(box!.meute, `#!/bin/bash\n${stub}\n`);
    const runner: Runner = await import("../server/runner");
    return { temp, dir: box!.dir, config: box!.config, run: runner.runAllowlisted };
  }

  it("a concurrent call replaces a HOME another child wrote into, and removes it only after that child ended", async () => {
    // `findings` writes into its HOME, waits for go, and says whether the file is still there; `health` ends at once.
    const { temp, dir, config, run } = await runnerWith(
      `[ "$1" = findings ] || exit 0\ntouch "$HOME/mine"; touch ${beside}/ready\nwhile [ ! -e ${beside}/go ]; do sleep 0.02; done\n[ -e "$HOME/mine" ] && echo kept || echo lost`);
    const slow = run(config, "findings_list");
    let first: string | undefined;
    try {
      await until(() => existsSync(join(dir, "ready")));
      [first] = homes(temp);
      expect(await run(config, "health")).toMatchObject({ ok: true });
      expect(homes(temp)).toHaveLength(2); // the second child got a HOME of its own
    } finally {
      writeFileSync(join(dir, "go"), ""); // also after a failure: the stub waits for it without a bound
      await slow;
    }
    expect(await slow).toMatchObject({ ok: true, stdout: "kept\n" });
    await until(() => !existsSync(join(temp, first!)));
    expect(homes(temp)).toHaveLength(1);
  });

  it("a HOME with two users outlives the first release, and an unreplaced one outlives both", async () => {
    tempUnder(0o700);
    const shared = (await session.takeHome())!;
    expect(await session.takeHome()).toBe(shared);
    writeFileSync(join(shared, "x"), "");
    const next = (await session.takeHome())!;
    expect(next).not.toBe(shared);
    await session.releaseHome(shared);
    expect(existsSync(shared)).toBe(true);
    await session.releaseHome(shared);
    expect(existsSync(shared)).toBe(false);
    await session.releaseHome(next);
    expect(await session.privateHome()).toBe(next);
  });

  it("the verification of the next call waits for the count of the one before it", async () => {
    tempUnder(0o700);
    const [first, second] = await Promise.all([session.takeHome(), session.takeHome()]);
    expect(second).toBe(first);
    await session.releaseHome(first!);
    writeFileSync(join(first!, "x"), "");
    await session.privateHome();
    expect(existsSync(first!)).toBe(true); // the second use still counts
  });

  it("a replaced HOME still in use is removed at process exit", async () => {
    const temp = tempUnder(0o700);
    const first = (await session.takeHome())!;
    writeFileSync(join(first, "x"), "");
    await session.privateHome();
    expect(homes(temp)).toHaveLength(2);
    session.removePrivateHomes();
    expect(homes(temp)).toEqual([]);
  });

  // However a call ends, its use ends: the HOME it had is removed once the next call replaces it.
  it.each([
    ["success", "exit 0", {}, { ok: true }],
    ["a failing exit code", "exit 9", {}, { code: "exit_nonzero" }],
    ["timeout, killed", "trap '' TERM; while :; do sleep 0.05; done", { timeoutMs: 300, graceMs: 100 }, { code: "timeout" }],
    ["output overflow", "head -c 100000 /dev/zero; sleep 5", { maxOutputBytes: 1000, graceMs: 100 }, { code: "truncated" }],
  ])("the use ends after %s", async (_name, stub, limits, expected) => {
    const { temp, config, run } = await runnerWith(stub);
    expect(await run({ ...config, ...limits }, "health")).toMatchObject(expected);
    await expectNoUseLeft(temp);
  });

  it("the use ends after a spawn failure", async () => {
    const { temp, config, run } = await runnerWith("true");
    writeFileSync(box!.meute, "#!/no/such/interpreter\n");
    expect(await run(config, "health")).toMatchObject({ ok: false, code: "unavailable", message: "Meute could not be started" });
    await expectNoUseLeft(temp);
  });

  it("the use ends when the call is refused because too many run", async () => {
    const { temp, config, run } = await runnerWith("sleep 0.5");
    const results = await Promise.all(Array.from({ length: 6 }, (_, i) =>
      run(config, "readiness_validate", { record: `/r/${i}.json`, policy: "/p.json" })));
    expect(results.filter((r) => !r.ok)).toHaveLength(2);
    await expectNoUseLeft(temp);
  });

  async function expectNoUseLeft(temp: string) {
    const [only, ...others] = homes(temp);
    expect(others).toEqual([]);
    writeFileSync(join(temp, only!, "x"), "");
    await session.privateHome();
    await until(() => !existsSync(join(temp, only!)));
  }

  it("a call that settles before its child is gone keeps the HOME until the child is gone", async () => {
    const { temp, dir, config, run } = await runnerWith(`echo $$ > ${beside}/pid; exec sleep 30`);
    const real = process.kill.bind(process);
    // No signal gets through, as with a child stuck in the kernel: only the hard deadline settles the call.
    const kill = vi.spyOn(process, "kill").mockReturnValue(true);
    let pid = 0;
    try {
      expect(await run({ ...config, timeoutMs: 3000, graceMs: 100 }, "health")).toMatchObject({ ok: false, code: "timeout" });
      pid = Number(readFileSync(join(dir, "pid"), "utf8"));
      const [held] = homes(temp);
      writeFileSync(join(temp, held!, "x"), "");
      await session.privateHome();
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(existsSync(join(temp, held!))).toBe(true);
      real(pid, "SIGKILL");
      pid = 0;
      await until(() => !existsSync(join(temp, held!)));
    } finally {
      kill.mockRestore();
      if (pid > 0) real(pid, "SIGKILL");
    }
  });
});
