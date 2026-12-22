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

describe("the manifest range is backed by a recorded load", () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const doc = (name: string) => readFileSync(join(root, name), "utf8").replace(/\s+/g, " ");
  const range: string = read("paseo-plugin.json").requirements.paseo;
  const match = /^>=(\d+)\.(\d+)\.0 <(\d+)\.(\d+)\.0$/.exec(range);
  const [lowMajor, lowMinor, highMajor, highMinor] = (match ?? []).slice(1).map(Number) as number[];
  const top = `${highMajor}.${(highMinor ?? 1) - 1}`;
  const bottom = `${lowMajor}.${lowMinor}`;

  it("has the shape >=X.Y.0 <X.Z.0 with a minor below the upper bound", () => {
    expect(match, `unexpected range: ${range}`).not.toBeNull();
    expect(highMajor).toBe(lowMajor);
    expect(highMinor).toBeGreaterThan(0);
  });

  it(`README's load-test record names a LOADED Paseo ${top}.x (the highest minor below the upper bound)`, () => {
    const readme = readFileSync(join(root, "README.md"), "utf8");
    const bullets = readme.split(/\n(?=- )/).map((bullet) => bullet.replace(/\s+/g, " "));
    const loaded = bullets.filter((bullet) =>
      new RegExp(`^- ${top.replace(".", "\\.")}\\.\\d+ \\(\\d{4}-\\d{2}-\\d{2}, `).test(bullet) && bullet.includes("`Plugin ready`"),
    );
    expect(
      loaded.length,
      `requirements.paseo is "${range}" but README.md has no load-test record "- ${top}.N (YYYY-MM-DD, ...)" that says the plugin ` +
        `loaded (\`Plugin ready\`) on a Paseo ${top}.x daemon. Load the plugin on a ${top}.x daemon with scripts/load-test.sh and ` +
        `record it in the README's load-test list, or lower the upper bound.`,
    ).toBeGreaterThan(0);
    // Every loaded patch, in record order, named the way the docs list them ("A", "A and B", "A, B and C").
    const versions = loaded.map((bullet) => /^- (\d+\.\d+\.\d+) /.exec(bullet)![1]!);
    const named = versions.length === 1 ? versions[0]! : `${versions.slice(0, -1).join(", ")} and ${versions.at(-1)!}`;
    const [has, was] = versions.length === 1 ? ["has", "was"] : ["have", "were"];
    expect(doc("README.md")).toContain(`of ${top}.x only ${named} ${has} been loaded`);
    expect(doc("OVERVIEW.md")).toContain(`of ${top}.x only ${named} ${was} loaded`);
    expect(doc("docs/ROADMAP.md")).toContain(`of ${top}.x only ${named} ${was} loaded`);
  });

  it("README, OVERVIEW and the roadmap state the same supported span and bound", () => {
    const span = `${bottom}.x to ${top}.x`;
    expect(doc("README.md")).toContain(`${span} (\`requirements.paseo: "${range}"\``);
    expect(doc("OVERVIEW.md")).toContain(`Requires Paseo ${span}`);
    expect(doc("docs/ROADMAP.md")).toContain(`It supports Paseo \`${range}\` (${span};`);
  });

  it("the lower bound's status in the README stays what the manifest implies", () => {
    // The README says the lowest minor was never loaded; if the bound moves, this needs a load record or the statement.
    const readme = doc("README.md");
    const loadedOnLowest = new RegExp(`\\n- (?:\\d+\\.\\d+\\.\\d+ and )*${bottom.replace(".", "\\.")}\\.\\d+ \\(\\d{4}-\\d{2}-\\d{2}`).test(readFileSync(join(root, "README.md"), "utf8"));
    expect(
      loadedOnLowest || readme.includes(`never loaded on ${bottom}.x`),
      `requirements.paseo lower bound is ${bottom}.0: README must either record a load on ${bottom}.x or say "never loaded on ${bottom}.x"`,
    ).toBe(true);
  });
});
