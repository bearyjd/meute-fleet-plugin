# Roadmap

Where the plugin stands, honestly. No dates are promised and nothing here is a commitment. Each item names its source.
There are no tagged releases and versions are not assigned (see [CHANGELOG.md](../CHANGELOG.md)).

## Done

Everything merged to `main` is listed in [CHANGELOG.md](../CHANGELOG.md). In short, the plugin offers: a findings inbox
with state, severity and repo filters; a finding view; readiness; health and run status; a Settings chip on the Fleet screen (the same form as Settings > Plugins > Meute Fleet) and a "Meute Fleet: open settings" Command Center item; and optional, off-by-default
dismiss and resolve and optional, off-by-default managed run controls (start, stop, reconcile; merged in #42 on
2026-12-08, needs Meute from `1efd82c`). It supports Paseo `>=0.17.0 <0.23.0` (0.17.x to 0.22.x; of 0.22.x only 0.22.1 and 0.22.3 were loaded; loaded and screen-checked on 0.20.2 on 2026-12-10 and on 0.21.1 on 2026-12-12; loaded and RPC-checked on 0.22.1 on 2026-12-20 and browser-checked on 2026-12-21; the SDK dependency is 0.22.3, loaded only on a throwaway 0.22.3 daemon on 2026-12-22, with no RPC, screen, browser or phone check) and is tested against Meute `ec8a523` (the pin moved from `baf73a6`). Historical install and restart tests name their Meute revisions in the README.

## In progress / in review (not released)

- Managed run controls are merged (#42) but have not been run against a live fleet: the plugin side has tests and a
  mutation check, and Meute's side a real-systemd container run. Verified on 2026-12-16 in a throwaway rootless-podman
  container (Ubuntu 24.04, systemd 255, Meute `baf73a6`, plugin `d9ba834` called directly, stub workload, graceful
  `systemctl restart user@UID.service` only): with the listener as a user unit it came back in 0.35 s and the dead run was
  `unconfirmed` with the fleet held in under 1 s (a stop then returns 200); with the listener outside the manager (a system
  service with `User=`) the dead run read `running` until the listener's next 30 s recovery tick (8.5 s and 21 s seen), a stop in it returned 202 `stopping` and became
  `unconfirmed` about 21 s after the restart (reason "manager evidence unavailable (DBusException)"). With the listener as a user unit, a new start
  was refused (409 `fleet-held`), reconcile (200, `cgroup-drained`) reopened admission, and an earlier verified stop
  receipt replayed byte for byte (raw HTTP results); with the listener outside the manager only the plugin's own view of
  those steps was recorded, and the hold was watched for seconds only. Not tested: `kill -9` of the manager, a stop-only token (Meute's claim that it cannot
  reconcile), `meute-managed-recover.timer`, the Paseo daemon and UI layers, a real `claude` or `codex`, a live fleet,
  phones, a real systemd host.
- Open pull requests in this repository (checked with `gh` on 2026-12-19): none other than the pull request that records this.
  Merged since the 2026-12-14 check: #63 (client known limits: errors read by cause, Save disabled during a settings
  conflict, Reset asks first, polling pauses on iOS while `inactive`), #64 (the weekly budget card reads a ceiling of up
  to 15 integer digits), #65 (the mutation check runs in its own sharded workflow), #66 (the tested Meute commit moved
  to `baf73a6`), #67 (`typescript-eslint` 8.76.0), #68 (`@getpaseo/plugin` 0.21.4), #69 (`@getpaseo/plugin` 0.21.5, no load test in a real Paseo), #76 (`@getpaseo/plugin` 0.21.6, merged 2026-12-18 UTC without a load test in a real Paseo; a comparison of the published 0.21.5 and 0.21.6 packages found one new exported function in `@getpaseo/protocol` and no other change beyond the version bump), #77 (`@tanstack/react-query` 5.108.8) and #79 (5.108.9), both dev-dependency updates, #70 (polling pauses while another route covers the Fleet screen; unverified in a real Paseo) and #71 (this roadmap and the changelog refreshed). Earlier: #48 (the Renovate
  `@getpaseo/plugin` update) was closed, superseded by #62 (SDK 0.21.3, merged). The Renovate dependency dashboard,
  issue #6, is open. #70 to #80 have merged since, among them #73 (Fix permissions), #75 (Promote), #78 (Results) and the
  dependency updates #76, #77 and #79.

- A "Fix permissions" button for the writable-by-group-or-others refusal (`fleet.permissions.fix`, merged in #73 on 2026-12-16 UTC; hard-linked files, root daemons,
  missing `/proc`, queue depth and a time budget are handled): tested on real
  files and in screen tests; root-owned entries cannot be created by the tests. The owner reported afterwards that the button
  worked when they used it in their own Paseo; the Paseo version, which entry it fixed and whether the banner cleared were not
  recorded, so there is no recorded load test.

- Promote a finding to a ticket (`fleet.finding.promote`, behind `allowPromote`, merged in #75 on 2026-12-17 UTC): tested against a real copy of Meute `baf73a6` (and again at `ec8a523` when the pin moved)
  and in screen tests, with mutants; not run in a real Paseo. Meute's promote has no request key or expected revision;
  at `baf73a6` a second writer could create a duplicate ticket, and from Meute #120 (in `ec8a523`) a repeat promote of a marked finding writes nothing
  (README, Known limits; docs/proposals/promote.md describes `baf73a6`). What happens to a ticket afterwards
  is only what the Results view below shows: Meute's review and publish stages (#123 to #125) are in the pinned commit `ec8a523`: it pushes a branch as a draft pull request
  only for a repo set up for it in its manifest (`push`, `review`, a publish token), after its own review approves, and never merges. Nothing
  recorded here has run them against a live fleet. (At the earlier pin `baf73a6` they did not exist.)

- A read-only Results view (`fleet.results.list`, a "Results" chip, merged in #78 on 2026-12-18 UTC; `meute results --json --limit 200` through the
  allowlist, no new setting): tested against fixtures of Meute `ec8a523` (Meute's own results fixtures, the real CLI on them) and in screen tests, with
  mutants. The live 0.22.1 browser verified the empty state. Populated live results remain unverified. It needs Meute from `ec8a523`; the pin moved from `baf73a6`, which does not have `meute results`, to `ec8a523` so
  the real-Meute tests of this view now run in CI (they were skipped there until then). The PR is shown as text, not a link. Source: README, Results.

## Planned / open

Known limits to fix or accept (source: README, Known limits):

- **Scan health could read healthy** when Meute's `scan:` section is configured but has never succeeded, because the
  plugin's private HOME has no timer unit. [bearyjd/meute#92](https://github.com/bearyjd/meute/issues/92) is closed
  (Meute #108, in `baf73a6` and so in the pinned `ec8a523`); not exercised through the plugin against a configured scan, and an older
  Meute still behaves the old way. Source: README known limit 6, meute#92.
- Client rough edges: polling pauses while another route covers the screen only when the sidebar item reports it, and that is unverified in a real Paseo (#70, merged); the
  managed run and budget actions show one message for every thrown error; a stale Health headline keeps its text;
  monospace font on iOS needs a real-device check. The error causes, conflict Save, Reset confirmation and iOS
  `inactive` items were merged in #63 and tested in unit tests only, not on a phone. Source: README known limits 10, 12, 13.
- A weekly ceiling wider than 15 integer digits is refused as malformed; fix it on the Meute host (README known limit 15).
- The plugin shows one Meute checkout per configured host, and decides one finding at a time. Claim and run
  control are not in the plugin (a later decision, none made); promote is, behind its own setting (see below). Source: WHY.md "What it does not do yet",
  docs/proposals/dismiss-resolve.md.
- CI pins Meute at `ec8a523`. Pin changes have been tracked in their own pull requests (#32). The install steps were last run at `bda9141` and not at `baf73a6` or `ec8a523`.
  Source: INSTALL.md, README.

Not yet verified anywhere (source: owner's status; README and INSTALL say the same where noted):

- Real fleet data on a dedicated-user deployment (README "Not checked"; INSTALL status).
- Phones (README, WHY.md).
- Real run controls on systemd driven by the plugin.
- Weekly market-comparison workloads.
- INSTALL.md beyond steps 1 to 7 of its one run: real `claude`/`codex` runs, `gh`, the VPN restrictions, the update and
  remove sections (INSTALL status, #38).
- Paseo 0.17.x has never been loaded, and 0.18.1 was only loaded, not used (README, #3).
- Whether it actually helps: the measures in WHY.md ("How we would know it works") need a real fleet.

Housekeeping:

- Versioning and release process: none exists (`package.json` is `0.0.0`, no tags). Not decided in any source read.
- The mutation check runs in its own sharded workflow (`mutation.yml`, 10 shards), not in `ci.yml` (#65; README, Develop and test).
