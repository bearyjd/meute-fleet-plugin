# Roadmap

Where the plugin stands, honestly. No dates are promised and nothing here is a commitment. Each item names its source.
There are no tagged releases and versions are not assigned (see [CHANGELOG.md](../CHANGELOG.md)).

## Done

Everything merged to `main` is listed in [CHANGELOG.md](../CHANGELOG.md). In short, the plugin offers: a findings inbox
with state, severity and repo filters; a finding view; readiness; health and run status; and optional, off-by-default
dismiss and resolve. It supports Paseo `>=0.17.0 <0.20.0` and is tested against Meute `bda9141`.

## In progress / in review (not released)

- **Optional managed run controls (Start, Stop, Reconcile)** behind an off-by-default `allowManagedRuns` setting.
  Pull request #42 in this repository (`managed/plugin-controls`), merged once its CI is green and the owner agrees. It
  needs Meute's managed API, which Meute pull request #94 put in Meute `main` from `1efd82c` (private Unix-socket
  managed API, failed-unit retirement, bounded run list, token tool). The plugin's CI pin stays `bda9141`. Checked with
  tests, mutation checks, an independent review and a real-systemd container run of the Meute side. Known limit: after a user-manager restart a dead
  run can read `running` for up to 30 seconds, until Meute's recovery loop runs.
- Other open pull requests: none (checked on 2026-12-08). The Renovate dependency dashboard, issue #6, is open.

## Planned / open

Known limits to fix or accept (source: README, Known limits):

- **Scan health can read healthy** when Meute's `scan:` section is configured but has never succeeded, because the
  plugin's private HOME has no timer unit. Tracked in
  [bearyjd/meute#92](https://github.com/bearyjd/meute/issues/92) (open); the fix belongs in Meute. Source: README
  known limit 6, meute#92.
- Client rough edges: polling continues while the screen is covered; some errors read as "the daemon did not answer";
  Save stays enabled during a settings conflict and Reset has no confirmation; iOS `inactive` keeps polling; monospace
  font on iOS needs a real-device check. Source: README known limits 10, 12, 13.
- The plugin shows one Meute checkout per configured host, and decides one finding at a time. Promote, claim and run
  control are not in the plugin (a later decision, none made). Source: WHY.md "What it does not do yet",
  docs/proposals/dismiss-resolve.md.
- Meute commits other than `bda9141` are untested; moving the pin has been its own pull request each time (#32).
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
- The mutation check is not run in CI (README, Develop and test).
