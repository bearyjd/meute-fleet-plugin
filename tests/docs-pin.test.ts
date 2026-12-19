// The Meute pin: CI, the mutation workflow and the load test must name the same full commit, and the
// README's "tested against" commit is its first 7 characters. Reverting one pin fails here.
// Also: under CI=true a skipped real-Meute suite fails (ciSkipProblem), anywhere else it stays a named skip.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ciSkipProblem } from "./helpers";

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
  it("is the commit the README says it was tested against, by its first 7 characters", () => {
    const sha = Object.values(pins)[0]!;
    expect(read("README.md")).toContain(`Tested against Meute commit \`${sha.slice(0, 7)}\``);
    expect(read("README.md")).toContain(`CI (\`.github/workflows/ci.yml\`) runs typecheck, lint and tests, with the real-meute tests against meute ${sha.slice(0, 7)}`);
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
