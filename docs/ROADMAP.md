# Roadmap

Where the plugin stands, honestly. No dates are promised and nothing here is a commitment. Each item names its source.
There are no tagged releases and versions are not assigned (see [CHANGELOG.md](../CHANGELOG.md)).

## Done

Everything merged to `main` is listed in [CHANGELOG.md](../CHANGELOG.md). In short, the plugin offers: a findings inbox
with state, severity and repo filters; a finding view; readiness; health and run status; and optional, off-by-default
dismiss and resolve. It supports Paseo `>=0.17.0 <0.20.0` and is tested against Meute `bda9141`.

## In progress / in review (not released)

- **Optional managed run controls (Start, Stop, Reconcile)** behind an off-by-default `allowManagedRuns` setting.
  Exists as an unmerged local plugin branch (`managed/plugin-controls`, head `0c3b698`). It depends on Meute's
  unmerged `managed/hardening` branch (head `8932353`: private Unix-socket managed API, failed-unit retirement, bounded
  run list, token tool). Neither is merged or released, and Meute `main` does not have the managed API. Not
  documented as a feature anywhere else in this repo, and not available in this plugin today.
  Source: owner's status, not an issue or pull request in this repository.
- No pull requests are open and no held candidates exist (checked on 2026-12-07; only the Renovate dependency
  dashboard, issue #6, is open). Source: this repository's issues and pull requests.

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
