# Roadmap

Where the plugin stands, honestly. No dates are promised and nothing here is a commitment. Each item names its source.
There are no tagged releases and versions are not assigned (see [CHANGELOG.md](../CHANGELOG.md)).

## Done

Everything merged to `main` is listed in [CHANGELOG.md](../CHANGELOG.md). In short, the plugin offers: a findings inbox
with state, severity and repo filters; a finding view; readiness; health and run status; a Settings chip on the Fleet screen (the same form as Settings > Plugins > Meute Fleet) and a "Meute Fleet: open settings" Command Center item; and optional, off-by-default
dismiss and resolve and optional, off-by-default managed run controls (start, stop, reconcile; merged in #42 on
2026-12-08, needs Meute from `1efd82c`). It supports Paseo `>=0.17.0 <0.22.0` (loaded and screen-checked on 0.20.2 on 2026-12-10 and on 0.21.1 on 2026-12-12) and is tested against Meute `baf73a6`.

## In progress / in review (not released)

- Managed run controls are merged (#42) but have not been run against a live fleet: the plugin side has tests and a
  mutation check, and Meute's side a real-systemd container run. Not yet exercised: the Meute listener dying together
  with the user manager and restarting, and a stop issued during the up-to-30-second window after a user-manager restart
  in which a dead run still reads `running`.
- Open pull requests (checked with `gh` on 2026-12-14), none merged; #63 to #65 are drafts:
  - #66, this move of the tested Meute commit to `baf73a6`: ready for review.
  - #63, client known limits (error causes, conflict Save, Reset confirm, iOS `inactive`): parked after three review
    rounds; the last review still found two Medium misclassifications of host lifecycle and unrecognised errors.
  - #64, the weekly budget card with a very large effective ceiling: parked after three review rounds; the last
    review found a set receipt that could read as success after an explicit refusal, and a read bound tied to
    Python's default digit limit. Its latest comment suggests a smaller redesign from a fresh branch.
  - #65, run the mutation check in a sharded workflow: one mutant (`H1`, the test HOME) was inconclusive; the owner
    approved counting its `globalSetup` HOME refusal, for that mutant only, as killed.
  Closed or merged since the 2026-12-12 check: #48 (the Renovate `@getpaseo/plugin` update, last titled v0.21.3) was closed, superseded by
  #62 (SDK 0.21.3, merged); #50 (`eslint` 10.17.0) was merged; #61 (the 592efcf pin move) was merged. The Renovate
  dependency dashboard, issue #6, is open.

## Planned / open

Known limits to fix or accept (source: README, Known limits):

- **Scan health could read healthy** when Meute's `scan:` section is configured but has never succeeded, because the
  plugin's private HOME has no timer unit. [bearyjd/meute#92](https://github.com/bearyjd/meute/issues/92) is closed
  (Meute #108, in the pinned `baf73a6`); not exercised through the plugin against a configured scan, and an older
  Meute still behaves the old way. Source: README known limit 6, meute#92.
- Client rough edges: polling still continues while the screen is covered when the sidebar item is not mounted; some errors read as "the daemon did not answer";
  Save stays enabled during a settings conflict and Reset has no confirmation; iOS `inactive` keeps polling; monospace
  font on iOS needs a real-device check. Source: README known limits 10, 12, 13.
- The plugin shows one Meute checkout per configured host, and decides one finding at a time. Promote, claim and run
  control are not in the plugin (a later decision, none made). Source: WHY.md "What it does not do yet",
  docs/proposals/dismiss-resolve.md.
- Meute commits other than `baf73a6` are untested; moving the pin has been its own pull request each time (#32). The install steps were last run at `bda9141` and not at `baf73a6`.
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
- The mutation check runs in its own workflow (`mutation.yml`), not in `ci.yml` (README, Develop and test).
