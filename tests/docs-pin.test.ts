// The Meute pin: CI, the mutation workflow and the load test must name the same full commit, and the
// README's "tested against" commit is its first 7 characters. Reverting one pin fails here.
// Also: under CI=true a skipped real-Meute suite fails (ciSkipProblem), anywhere else it stays a named skip.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { readdirSync } from "node:fs";
import { ciSkipProblem, guardedRealMeute } from "./helpers";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const pinOf = (path: string, pattern: RegExp) => {
  const match = pattern.exec(read(path));
  expect(match, `${path} names a pinned Meute commit`).not.toBeNull();
  return match![1]!;
};

describe("the pinned Meute commit", () => {
  const pins = {
    ".github/workflows/ci.yml": pinOf(".github/workflows/ci.yml", /MEUTE_SHA: ([0-9a-f]{40})\b/),
    ".github/workflows/mutation.yml": pinOf(".github/workflows/mutation.yml", /MEUTE_SHA: ([0-9a-f]{40})\b/),
    "scripts/load-test.sh": pinOf("scripts/load-test.sh", /^MEUTE_SHA=([0-9a-f]{40})$/m),
  };
  it("is one full 40-hex sha in ci.yml, mutation.yml and load-test.sh", () => {
    expect(new Set(Object.values(pins)).size, JSON.stringify(pins)).toBe(1);
  });
  it("CI also runs the real roadmap test, on the commit the README names", () => {
    const sha = pinOf(".github/workflows/ci.yml", /MEUTE_ROADMAP_SHA: ([0-9a-f]{40})\b/);
    expect(read(".github/workflows/ci.yml")).toMatch(/^ +MEUTE_ROADMAP_DIR: \$\{\{ runner\.temp \}\}\/meute-roadmap$/m);
    expect(read("README.md")).toContain(`the real roadmap test against meute ${sha.slice(0, 7)} (\`MEUTE_ROADMAP_DIR\`)`);
  });
  it("is the commit the README says it was tested against, by its first 7 characters", () => {
    const sha = Object.values(pins)[0]!;
    expect(read("README.md")).toContain(`Tested against Meute commit \`${sha.slice(0, 7)}\``);
    expect(read("README.md")).toContain(`CI (\`.github/workflows/ci.yml\`) runs typecheck, lint and tests, with the real-meute tests against meute ${sha.slice(0, 7)}`);
  });
});

describe("the other documents name the same pin", () => {
  const sha = pinOf("scripts/load-test.sh", /^MEUTE_SHA=([0-9a-f]{40})$/m);
  const flat = (text: string) => text.replace(/\s+/g, " ");
  it("INSTALL.md checks out the full pinned sha", () => {
    expect(read("INSTALL.md")).toContain(`git checkout ${sha}`);
  });
  it("OVERVIEW.md says it was tested against Meute by the 7-character sha", () => {
    expect(flat(read("OVERVIEW.md"))).toContain(`tested against Meute \`${sha.slice(0, 7)}\``);
  });
  it("docs/ROADMAP.md says it is tested against Meute by the 7-character sha", () => {
    expect(flat(read("docs/ROADMAP.md"))).toContain(`is tested against Meute \`${sha.slice(0, 7)}\``);
  });
});

describe("a skipped real-Meute suite", () => {
  const unset = { skip: "MEUTE_SOURCE_DIR is unset" };
  it("fails in CI, whether the directory is unset or lacks a command", () => {
    expect(ciSkipProblem({ CI: "true" }, unset)).toMatch(/CI must run the real-Meute tests/);
    expect(ciSkipProblem({ CI: "true" }, { skip: "MEUTE_SOURCE_DIR has no lib/results.py" })).toMatch(/lib\/results\.py/);
  });
  it("stays a named skip outside CI, and is not a problem when the suite runs", () => {
    expect(ciSkipProblem({}, unset)).toBeUndefined();
    expect(ciSkipProblem({ CI: "false" }, unset)).toBeUndefined();
    expect(ciSkipProblem({ CI: "true" }, { source: "/x" })).toBeUndefined();
  });
});

describe("every real-Meute suite goes through the CI guard", () => {
  const saved = process.env["MEUTE_SOURCE_DIR"];
  const registered: string[] = [];
  const guard = (env: Record<string, string | undefined>, feature?: Parameters<typeof guardedRealMeute>[1]) => {
    registered.length = 0;
    return guardedRealMeute("probe", feature, env, (name) => registered.push(name));
  };
  afterEach(() => {
    if (saved === undefined) delete process.env["MEUTE_SOURCE_DIR"]; else process.env["MEUTE_SOURCE_DIR"] = saved;
  });
  it("registers a failing test under CI=true when MEUTE_SOURCE_DIR is unset, and none elsewhere", () => {
    delete process.env["MEUTE_SOURCE_DIR"];
    expect(guard({ CI: "true" })).toEqual({ skip: "MEUTE_SOURCE_DIR is unset" });
    expect(registered).toEqual(["CI runs the real-Meute tests: probe"]);
    expect(guard({})).toEqual({ skip: "MEUTE_SOURCE_DIR is unset" });
    expect(registered).toEqual([]);
  });
  it("refuses a directory that is not a Meute checkout, even in CI", () => {
    process.env["MEUTE_SOURCE_DIR"] = ROOT;
    // ROOT has no bin/meute, so realMeuteSource refuses it loudly.
    expect(() => guard({ CI: "true" })).toThrow(/is missing/);
  });
  it("with a source directory, a checkout lacking the feature is a skip and one with it is the source", () => {
    // A tiny fake Meute, so this runs without a real one (bin/meute is all realMeuteSource needs besides jq and python3).
    const source = mkdtempSync(join(tmpdir(), "fleet-pin-"));
    try {
      mkdirSync(join(source, "bin"));
      writeFileSync(join(source, "bin/meute"), "cmd_promote() { :; }\n");
      process.env["MEUTE_SOURCE_DIR"] = source;
      const feature = { file: "bin/meute", text: "no such text in any Meute \u0001", skip: "lacks the feature" };
      expect(guard({}, feature)).toEqual({ skip: "lacks the feature" });
      expect(registered).toEqual([]);
      expect(guard({ CI: "true" }, feature)).toEqual({ skip: "lacks the feature" });
      expect(registered).toEqual(["CI runs the real-Meute tests: probe"]);
      expect(guard({ CI: "true" }, { ...feature, file: "bin/absent" })).toEqual({ skip: "lacks the feature" });
      expect(registered).toEqual(["CI runs the real-Meute tests: probe"]);
      expect(guard({ CI: "true" }, { ...feature, text: "cmd_promote" })).toEqual({ source });
      expect(registered).toEqual([]);
      expect(guard({ CI: "true" })).toEqual({ source });
      expect(registered).toEqual([]);
    } finally {
      rmSync(source, { recursive: true, force: true });
    }
  });
  it.each(["code-tree", "decide", "docs", "health-signal", "numbering-diff", "promote", "readonly-proof", "results"])("tests/%s.test.ts goes through guardedRealMeute", (name) => {
    const text = read(`tests/${name}.test.ts`);
    expect(text).toMatch(/^\s*(const real = )?guardedRealMeute\(/m);
    // numbering-diff reads the source inside its oracle, after the guard at the top of the file.
    if (name !== "numbering-diff") expect(text).not.toMatch(/=\s*realMeuteSource\(\)/);
  });
  it("no other test file calls realMeuteSource", () => {
    const others = readdirSync(join(ROOT, "tests")).filter((name) => name.endsWith(".test.ts") && !name.startsWith("docs-")
      && /\brealMeuteSource\(/.test(read(`tests/${name}`)));
    expect(others).toEqual(["numbering-diff.test.ts"]);
  });
});
