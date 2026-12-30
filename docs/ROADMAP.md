# Roadmap

Where the plugin stands, honestly. No dates are promised and nothing here is a commitment. Each item names its source.
There are no tagged releases and versions are not assigned (see [CHANGELOG.md](../CHANGELOG.md)).

## Done

Everything merged to `main` is listed in [CHANGELOG.md](../CHANGELOG.md). In short, the plugin offers: a "Needs you" section that
the screen opens on; a findings inbox with state, severity and repo filters, a search box, report ages and an "Oldest first" order; a finding
view with "Previous" and "Next" and the whole report; readiness; health and run status; a Settings chip on the Fleet screen (the same form as Settings > Plugins > Meute Fleet) and the Command Center items "Meute Fleet: open" and "Meute Fleet: open settings"; and optional, off-by-default
dismiss and resolve and optional, off-by-default managed run controls (start, stop, reconcile; merged in #42 on
2026-12-08, needs Meute from `1efd82c`). It supports Paseo `>=0.17.0 <0.23.0` (0.17.x to 0.22.x; of 0.22.x only 0.22.1 and 0.22.3 were loaded; loaded and screen-checked on 0.20.2 on 2026-12-10 and on 0.21.1 on 2026-12-12; loaded and RPC-checked on 0.22.1 on 2026-12-20 and browser-checked on 2026-12-21; loaded, RPC-checked and browser-checked on 0.22.3, the SDK dependency's version, on 2026-12-22; 0.17.6 and 0.18.2 loaded and RPC-checked only on 2026-12-22; no phone) and is tested against Meute `ec8a523` (the pin moved from `baf73a6`). INSTALL.md says what of it was run at `ec8a523`; historical restart tests name their Meute revisions in the README.

## Merged, and how far each was checked

- The plugin's own items on Meute's roadmap, R-1 to R-11. Meute built each on a branch; what was merged is that work after review and
  changes here. Tests with mutants; in a real Paseo only what is named here:
  - R-1, the file reader refuses a `MEUTE_ROOT` that goes through a symbolic link (#103).
  - R-3, the inbox keeps its filters when you come back from a finding (#105).
  - R-4, "Previous" and "Next" on a finding; R-5, the inbox search; R-6, location, verdict and pull request in an inbox row (#106).
  - R-9, only the runs that were not ok, from the last 100 log lines (#107).
  - R-2, the "Needs you" section; R-7, report age and "Oldest first"; R-8, the whole report behind a finding (#108; follow-ups in #109).
  - R-10, the names in the staged plan queue, without what Meute has already attempted; R-11, the Command Center item "Meute Fleet: open",
    checked in a browser on Paseo 0.22.1 (README, below the section table; both #112).
- A Repos section (which repos are in scope, review one now; #95) and a Roadmap section that shows and controls Meute's roadmap,
  off by default (#96), with their Meute pull requests [#141](https://github.com/bearyjd/meute/pull/141) and
  [#142](https://github.com/bearyjd/meute/pull/142). Tests against stand-ins, with mutants; the real `meute roadmap` (at `8f561e4`, with `deliver` and a stand-in `gh`)
  is also tested in CI. The scope code read one live fleet's list of 55 repos on 2026-12-23. Neither was opened in a real Paseo.
- Managed run controls (#42). On 2026-12-22 start, stop and reconcile were driven by the plugin's RPCs through a real
  Paseo 0.21.1 daemon on systemd 255 in a throwaway rootless-podman container (plugin `8547f57`, Meute `ec8a523`, stub
  `claude`), with `kill -9` of the user manager, `stop` and `read,stop` tokens and `meute-managed-recover.timer`; details
  and limits in the README, Managed run controls. An earlier run on 2026-12-16 covered a graceful restart. Not run: the
  screens for these actions, a live fleet, a real `claude` or `codex`, a phone, a real systemd host.
- A "Fix permissions" button (`fleet.permissions.fix`, #73): tested on real files and in screen tests; root-owned entries
  cannot be created by the tests. The owner reported that the button worked in their own Paseo; the version, the entry and
  whether the banner cleared were not recorded. On 2026-12-22 only the preview RPC was called, on fixtures.
- Promote a finding to a ticket (`fleet.finding.promote`, behind `allowPromote`, #75): tested against a real copy of Meute
  `ec8a523` and in screen tests, with mutants; not run in a real Paseo. What happens to a ticket afterwards is only what
  the Results view shows. Meute's review and publish stages (#123 to #125) push a draft pull request only for a repo set
  up for it, after its own review, and never merge; nothing recorded here has run them against a live fleet.
- A read-only Results view (`fleet.results.list`, #78): tested against fixtures of Meute `ec8a523` and in screen tests, with
  mutants. The live 0.22.1 browser verified the empty state. Populated live results remain unverified. It needs Meute from
  `ec8a523`; the pin moved from `baf73a6`, which does not have `meute results`, to `ec8a523` so the real-Meute tests of this
  view run in CI. The PR is shown as text, not a link. Source: README, Results.
- Private HOME use count and dedup key (#92), and client rough edges from Known limits 10, 12 and 13 (#93): unit, screen
  and real-Meute tests only; neither was run in a real Paseo.
- Tighter server reading and logging limits (#91, README Known limit 9 and the log part of limit 12; the refusal of a
  symlinked `MEUTE_ROOT` in limit 9 came after #91): tests only, not run in a real Paseo.
- No stacked Fleet screens, no polling from covered ones, and a corrected refused-reconcile message (#94): tests, and the
  pull request's browser check of the screens on a throwaway Paseo 0.22.3 daemon (README, 0.22.3 entries). No phone, no
  other Paseo version. The reworded message was not re-run against a stopping run.

## Planned / open

Known limits to fix or accept (source: README, Known limits, unless named):

- Fleet screens opened by direct links cannot be told apart, so two stacked ones both poll; on a phone, pressing the
  sidebar row while on Fleet leaves the drawer open (limit 10, as #94 left it).
- A scan that has not succeeded yet reads healthy for a grace period after `install-timers`; the grace is Meute's
  (limit 6).
- The server log never carries an error's message, so there is little to debug with (limit 12).
- A weekly ceiling wider than 15 integer digits is refused as malformed; fix it on the Meute host (limit 15).
- The plugin shows one Meute checkout per configured host, and decides one finding at a time. Claim is not in the plugin
  (a later decision, none made). Source: WHY.md "What it does not do yet", docs/proposals/dismiss-resolve.md.
- Meute's `docs/managed-api.md` says `meute-managed-recover.timer` runs every 15 minutes; the installed unit runs every
  15 seconds. Which is intended is Meute's call.

## What is left, and what it needs

Owner's decision:

- Versioning and releases: none exists (`package.json` is `0.0.0`, no tags). Open.
- Turning on Meute's `state/fleet-writes.enabled`, without which managed start answers `writes_disabled`. No command that
  writes it was found in Meute `ec8a523` (INSTALL step 6).
- Whether to add claim or other actions.
- Meute's recovery timer interval (15 seconds installed, 15 minutes documented).

A phone or the native Paseo app:

- Every screen on a phone, the iOS monospace font, pause behaviour with a closed sidebar and on iOS `inactive`.
- The app part of INSTALL step 6 (add host, Allow prompt, settings) at the current Meute pin, and the managed run,
  promote and Fix permissions screens in a real Paseo. Dismiss was used once through its form, on Paseo 0.19.3 with
  fixture data (README, 0.19.3 entry), and no later use is recorded, nor any of resolve.

A live fleet, or a real host:

- A real `claude` or `codex` (managed runs, a cap blocking a start), `gh`, the VPN restrictions and the check from
  outside, a real systemd host, a timer firing on its calendar.
- Real fleet data on a dedicated-user deployment, a populated Results view, promote through to a draft pull request, a
  configured scan, weekly market-comparison workloads.
- Whether it actually helps: the measures in WHY.md ("How we would know it works").

Housekeeping:

- The mutation check runs in its own sharded workflow (`mutation.yml`, 10 shards), not in `ci.yml` (#65; README, Develop and test).
