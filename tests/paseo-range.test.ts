import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const read = (name: string) =>
  JSON.parse(readFileSync(join(fileURLToPath(new URL("..", import.meta.url)), name), "utf8"));

/** [major, minor, patch] of a plain x.y.z; anything else fails the test rather than being guessed. */
const parse = (version: string) => {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!match) throw new Error(`not a plain x.y.z version: ${version}`);
  return match.slice(1).map(Number);
};
const compare = (a: string, b: string) => {
  const [left, right] = [parse(a), parse(b)];
  return left.map((part, i) => part - right[i]!).find((diff) => diff !== 0) ?? 0;
};

describe("the Paseo SDK under test is one the manifest supports", () => {
  it("devDependencies @getpaseo/plugin is inside requirements.paseo", () => {
    const sdk: string = read("package.json").devDependencies["@getpaseo/plugin"];
    const range: string = read("paseo-plugin.json").requirements.paseo;
    const match = /^>=(\S+) <(\S+)$/.exec(range);
    expect(match, `unexpected range: ${range}`).not.toBeNull();
    expect(compare(sdk, match![1]!)).toBeGreaterThanOrEqual(0);
    expect(compare(sdk, match![2]!)).toBeLessThan(0);
  });
});
