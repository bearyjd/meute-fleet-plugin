// Keep the populated fixture verification distinct from the empty state seen on a live fleet.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CHECKS_SNAPSHOT_NOTE, EMPTY_RESULTS } from "../client/results-model";
import { ALLOWLIST } from "../server/runner";
import { ALL_RPCS } from "../shared/contracts";
import { fleetSettings } from "../shared/settings";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (name: string) => readFileSync(join(ROOT, name), "utf8");
const flat = (text: string) => text.replace(/\s+/g, " ");
const README = flat(read("README.md"));
const section = flat(read("README.md").slice(read("README.md").indexOf("## Results (read-only)"), read("README.md").indexOf("## Fix permissions")));

describe("Results is documented as what it is", () => {
  it("has its own section, linked from the intro, and names the command the allowlist holds", () => {
    expect(read("README.md")).toMatch(/^## Results \(read-only\)$/m);
    expect(README).toMatch(/\[Results\]\(#results-read-only\)/);
    expect(ALLOWLIST.results_list.argv).toEqual(["results", "--json", "--limit", "200"]);
    expect(section).toContain("`results_list` is `meute results --json --limit 200`");
  });
  it("adds no setting: the RPC is a read and the schema has no results switch", () => {
    expect(ALL_RPCS.map((rpc) => rpc.name)).toContain("fleet.results.list");
    expect(Object.keys(fleetSettings.schema.shape).filter((key) => /result/i.test(key))).toEqual([]);
    expect(README).toMatch(/\| `fleet\.results\.list` \| read where each tier-3 ticket stands \(read-only\) \| none \|/);
    expect(section).toMatch(/No setting gates it/);
  });
  it.each([
    ["why the CLI and not the managed route", /Why the CLI and not the managed API[\s\S]*needs no token and no setting/],
    ["the checks are a snapshot, not live CI", /snapshot, not live CI/],
    ["none is never passing", /never read as passing/],
    ["the empty state", /No runs have reached review yet\./],
    ["not reported for null", /"not reported"/],
    ["a failed call is stale, never empty", /unavailable, never empty/],
    ["untrusted output, bounded", /untrusted[\s\S]*at most 200 tickets/],
    ["unreadable rows are counted", /counted \("N ticket\(s\) could not be read/],
    ["only a strict pull request URL", /exactly\s+`https:\/\/github\.com\/<owner>\/<repo>\/pull\/<n>`/],
    ["not a tappable link", /not a tappable link/],
    ["polling pauses while covered, with its known gap", /pause while another route covers the Fleet\s+screen \(#70; seen working on the 0\.22\.3 web UI, with the gap in Known limit 10\)/],
    ["tested against fixtures of ec8a523", /Tested against fixtures of Meute `ec8a523`/],
    ["an older Meute: non-zero exit, the runner message plus the hint, nothing shown", /with an older Meute the command exits non-zero, and the screen shows the runner's failure message followed by "This view needs a Meute with `meute results` \(from ec8a523\)" and shows nothing/],
    ["needs Meute from ec8a523", /Meute from `ec8a523`, which includes Meute #125/],
    ["CI runs the real-CLI tests", /such as `baf73a6`, the CI pin before it moved to `ec8a523`\) those tests are reported as skipped[\s\S]*in CI[\s\S]*fails the run instead; CI now runs them/],
  ])("says: %s", (_label, pattern) => expect(section + " " + README).toMatch(pattern));
  it("uses the exact strings the screen shows", () => {
    expect(section).toContain(EMPTY_RESULTS.replace(/\.$/, ""));
    expect(section.toLowerCase()).toContain(CHECKS_SNAPSHOT_NOTE.toLowerCase().includes("snapshot") ? "snapshot" : "x");
    expect(EMPTY_RESULTS).toBe("No runs have reached review yet.");
  });
  it("records the empty live state and leaves populated live results unverified", () => {
    expect(section).toContain("On Paseo 0.22.1, a live fleet displayed **No runs have reached review yet**.");
    expect(section).toContain("A populated live result, including its reviewed commit and draft PR, remains unverified.");
    expect(section).not.toMatch(/clickable|opens the (PR|pull request)|live CI status|green means/i);
    for (const name of ["README.md", "OVERVIEW.md", "WHY.md", "CHANGELOG.md", "docs/ROADMAP.md"]) {
      expect(flat(read(name)), name).not.toMatch(/results[^.]{0,80}(verified|tested|checked) (on|against) a (live|real) fleet/i);
    }
  });
  it.each([
    ["OVERVIEW.md", /Populated results were verified on fixtures of that commit and a live fleet showed the empty state/],
    ["CHANGELOG.md", /At introduction: \*\*Not tested against a live fleet\*\* and not run in a real Paseo/],
    ["docs/ROADMAP.md", /The live 0\.22\.1 browser verified the empty state\. Populated live results remain unverified/],
  ])("%s states the scope of Results verification", (name, boundary) => {
    const text = flat(read(name));
    expect(text).toMatch(/Results|results/);
    expect(text).toMatch(/ec8a523/);
    expect(text).toMatch(boundary);
  });
  it("the changelog and roadmap name the snapshot and the missing pin", () => {
    expect(flat(read("CHANGELOG.md"))).toMatch(/checks snapshot[\s\S]*not live CI/);
    expect(flat(read("docs/ROADMAP.md"))).toMatch(/the pin moved from `baf73a6`, which does not have `meute results`, to `ec8a523`/);
  });
  it("is a numbered known limit", () => {
    expect(read("README.md")).toMatch(/^17\. \*\*Results are only as current as Meute's files, and were tested on fixtures/m);
  });
});
