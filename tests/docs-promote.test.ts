// The promote documentation says what the code does, and nothing the tests did not exercise.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ALLOWLIST } from "../server/runner";
import { fleetSettings } from "../shared/settings";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (name: string) => readFileSync(join(ROOT, name), "utf8");
const flat = (text: string) => text.replace(/\s+/g, " ");
const README = flat(read("README.md"));
const section = flat(read("README.md").slice(read("README.md").indexOf("## Promote a finding to a ticket (off by default)"),
  read("README.md").indexOf("## Allowlisted meute commands")));

describe("promote is documented as what it is", () => {
  it("is off by default in the schema, and the README says so", () => {
    expect(fleetSettings.schema.parse({}).allowPromote).toBe(false);
    expect(read("README.md")).toMatch(/^## Promote a finding to a ticket \(off by default\)$/m);
    expect(read("README.md")).toMatch(/\[below\]\(#promote-a-finding-to-a-ticket-off-by-default\)/);
  });
  it("names the command, with no title option, and the setting is separate from allowDecisions", () => {
    expect(ALLOWLIST.promote_ticket.argv).toEqual(["promote", "{id}", "-f", "{finding}"]);
    expect(README).toContain("`meute promote <report> -f <n>` (never `-t`)");
    expect(README).toMatch(/It is separate from dismiss and resolve on purpose/);
  });
  it.each([
    ["no request key, no expected revision, no JSON, and not idempotent", /has no `--request-key`, no `--expected-revision` and no `--json`[\s\S]*not\s+idempotent/],
    ["a second send of the same request is stale", /a second send of the same\s+request reads as stale/],
    ["recorded needs the ticket line and a re-read", /needs Meute's ticket line and a re-read/],
    ["exit 1 is ambiguous and only a lock answer offers a retry", /exit 1 is ambiguous[\s\S]*the only one that offers it/],
    ["indeterminate has no retry button", /"Indeterminate" has no retry button/],
    ["a second writer can duplicate", /Known limit: a second writer/],
    ["the second-writer limit is narrower since Meute #120", /Known limit: a second writer, narrower since Meute #120\.[\s\S]*a failure after the ticket is written and before the finding is marked/],
    ["a repeat promote writes nothing at ec8a523, two tickets at baf73a6", /At `baf73a6`\s+it was not idempotent: running it twice made two tickets[\s\S]*so a repeat writes nothing/],
    ["not run in a real Paseo", /Not run in a real Paseo/],
    ["pushes only for push: true, after review, never merges", /pushes only for a repo set up for it in its manifest: `push: true` and `review: true`[\s\S]*a publish token file[\s\S]*only\s+after its own review approves the reviewed commit[\s\S]*never merges[\s\S]*The plugin itself never pushes; Meute can, per repo/],
    ["pushing also needs a usable default_branch, a tiers.tier3-review section and a token of 20 to 255 characters", /`runtime: host`, a `repo:` of the form owner\/name, a usable `default_branch`[\s\S]*a `tiers\.tier3-review` section in the manifest[\s\S]*one line holding 20 to 255 characters of letters, digits, `_` or `-`/],
    ["the plugin does not run or start the draft; the Results view only reads what Meute records, fixtures only", /does not run that draft or start it; the \[Results\]\(#results-read-only\) view only reads what Meute records about it \(fixtures only, not a live fleet\)/],
    ["the concurrent second writer was not exercised", /from reading the code[\s\S]*a concurrent second writer was not exercised/],
  ])("says: %s", (_label, pattern) => expect(section).toMatch(pattern));
  it("does not claim a result view, a verdict or a pull request", () => {
    expect(section).not.toMatch(/verified in a real Paseo|shows the (draft|result|verdict)|pull request URL is shown/i);
    expect(README).toMatch(/The Promote screen shows nothing about what happens to a ticket later/);
    expect(section).not.toMatch(/or show its result/);
  });
  it.each(["OVERVIEW.md", "CHANGELOG.md", "docs/ROADMAP.md", "WHY.md", "INSTALL.md", "docs/proposals/promote.md"])("%s mentions it", (name) => {
    expect(read(name)).toMatch(/promot/i);
  });
  it("WHY.md does not say the plugin shows nothing of a promoted ticket, and names the Results view with its limits", () => {
    const why = flat(read("WHY.md"));
    expect(why).not.toMatch(/Scratch branches and drafts are not shown/);
    expect(why).toMatch(/The Promote screen does not show what becomes of the ticket afterwards[\s\S]*the Results view shows what Meute records about it, tested against fixtures only/);
    expect(why).toMatch(/A read-only Results view shows[\s\S]*draft pull request \(as text to copy\)[\s\S]*tested against fixtures only, not a live fleet/);
  });
  it("the changelog and roadmap do not say it ran in a real Paseo", () => {
    expect(flat(read("CHANGELOG.md"))).toMatch(/Not run in a real Paseo\. Design: docs\/proposals\/promote\.md/);
    expect(flat(read("docs/ROADMAP.md"))).toMatch(/not run in a real Paseo/);
  });
});
