# Changelog

Format after [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

Versions follow [Semantic Versioning](https://semver.org/). While the version is `0.x`, a minor release may change
behaviour. The first release is `0.1.0`; the dated milestones further down came before it and are named after what each
one made possible. Their dates are the merge dates of pull requests (`#n`) on `main`, or commit dates for work that came
before any pull request. Those entries were reconstructed from `git log` and the merged pull requests only.

## [Unreleased]

## [0.1.1] - 2027-01-01

### Fixed

- Paseo 0.23 apps and daemons refused to load the plugin. `requirements.paseo` is now `>=0.17.0 <0.24.0`, with the SDK
  `@getpaseo/plugin` at 0.23.3. Loaded and screen-checked on 0.23.3 with fixture data (see the README). On 0.23.3 the app
  asks "Allow plugin in this app?" before the plugin appears.

## [0.1.0] - 2027-01-01

The first tagged release. Needs Paseo `>=0.17.0 <0.23.0`.

### Fixed

- A finding's location could show all or part of a configured path: the text was cut to 300 characters before the paths were hidden,
  and a configured path followed by `.`, `#`, `?`, `*`, `!`, `=`, `-` or `\`, or written with `//` or `/./`, was not recognised.
- With a configured path of one folder, such as `/app`, a relative path (`src/app/page.tsx`) or a web address in a finding's location is
  no longer hidden. So a one-folder configured path written straight after a letter, digit, `_`, `.` or `-` is now shown there
  (`-I/app/include`), and a web address whose host reads like a configured path is kept (`https://srv/meute/key` with `/srv/meute`).
- A location longer than 4096 characters now reads `…`.
- The pull request of a repository whose name starts with `.`, `_` or `-`, such as `.github`, was not shown: on the roadmap the link
  was mangled and dropped, as was a delivery waiting for Meute, and Results counted the ticket as unreadable.
- A finding's location now hides Meute's own configured paths wherever they are written, also straight after a character that can end a folder
  name such as `]`, `>` or `*`. Another absolute path written there is still shown.
- A button pressed right after a section chip, before the new section was shown, still acted on the section just left (for
  example "Start building" on the roadmap, or Save in Settings). It now does nothing, as a Confirm on a finding already did.
- A finding's location could show an absolute host path written straight after some opening brackets, quotes, separators
  or arrows (for example `〈`, `、`, `⇒` or `=>`). It now reads `<path>`.

### Added

- A **Show the new findings** button on the Needs you Findings card: it opens the inbox with state New, any severity and no search, so the
  list is the findings the card counted (fewer while repos are picked). The inbox now says how many findings in repos that are not picked
  match the other filters. Tested in tests only, not in a real Paseo.
- **Results** has filter chips with counts (all, in progress, blocked, draft PR, approved with no PR) and, with two or more
  repos, a repo row, plus an "N of M tickets" line. It filters the answer the screen already has. Tested in tests only, not in a real Paseo.
- **Health & run** has a "By task" chip next to "Latest" and "Not ok": one line per repo and task among the last 100 log lines,
  with the newest status, the ok count and any row of failures, failing tasks first. Tested in tests only, not in a real Paseo.
- In the Roadmap, "delivered by a PR" on an item Meute lists as deliverable: a pull request number or address, then a confirmation
  that says it cannot be undone, sent as `meute roadmap deliver <item> --pr <pr> --later` behind `allowRoadmap`. Meute's driver
  asks GitHub with its own login, so the plugin needs none; the item shows whether the check is waiting or was refused. Tested with stand-ins and the real `meute roadmap` with a stand-in `gh`, not in a real Paseo.
- A read-only **Needs you** section, first in the row and the one the Fleet screen now opens on (it was the inbox): how many findings
  are new and how many of those are CRITICAL or HIGH, how many roadmap items need your approval, are blocked or are ready to merge, and
  the health headline with its problems, each with a button to its section. It also names what
  else on the roadmap needs you: approved items while it is stopped, set-up problems, no driver installed, a recently failed plan, merged work not pulled. A source that failed reads
  "unavailable", never 0, and "Nothing is waiting for you" needs a current, complete answer from every source and a healthy fleet. Tested in tests only, not in a real Paseo.
- A **Tickets** card in Needs you: how many tier-3 tickets of the last 7 days are blocked and how many have a draft pull request to
  review, with "Open Results". Either holds back "Nothing is waiting for you", and so does a failed or incomplete answer, as from a Meute
  without `meute results`. A ticket the Roadmap card already counts, or whose roadmap item was skipped or delivered, or that is an earlier attempt of an item that was tried again or brought back, is left out. Meute does not say here
  whether a pull request was merged, so a merged one can be counted for up to 7 days. One more `meute results` runs every 30 seconds
  while the section is open, never together with its findings call. Tested in tests only, not in a real Paseo.
- A **Roadmap** section: what `meute roadmap` is delivering, what waits for you, and, behind the new setting "Allow roadmap
  controls" (`allowRoadmap`, off by default), buttons to have new features researched, to approve, add, retry or skip items and to start, pause or stop the
  work. Each is one allowlisted `meute roadmap` command. Needs a Meute with `meute roadmap`. Not run in a real Paseo.
- A **Repos** screen: see what Meute has in scope and how often each repo gets a run, switch repos on and off, fit the scope
  to a pace, add a GitHub repo that has no checkout, and start one review. New RPCs `fleet.managed.repos`,
  `fleet.managed.repos.set` and `fleet.managed.review`, behind `allowManagedRuns`. Needs a Meute with the `repos` capability.
- The inbox keeps its state and severity filters while the Fleet screen stays open, so "Back to inbox" returns to the same
  list. "Clear filters" resets those two and leaves the repo picker alone. They are held in memory only: a newly opened
  Fleet screen starts without them. Tested in tests only, not in a real Paseo.
- "Previous", "Next" and a position ("3 of 12") on the finding screen. They follow the inbox list as it was when the finding
  was opened, and a decision does not change them. While a decision or promotion is being sent or has no definite answer they
  are not offered. Nothing moves on by itself after a decision. Tested in tests only, not in a real Paseo.
- A search box above the inbox list: it shows the findings where every typed word is part of the title, location, id or repo, in
  any case, together with the other filters. "Clear filters" empties it too. It does not search the report text, and what is typed
  stays on this client, in memory. Tested in tests only, not in a real Paseo.
- An inbox row shows where the finding is in the code, its verdict and its pull request, each only when there is one. An
  absolute path in a location is replaced by `<path>` before it leaves the daemon; relative paths and web addresses are kept, and so is an absolute path written straight after a word or after a character that can end a folder name, such as `]`, `>` or `*`, which looks like a relative one. The pull request is plain text, shown only
  when it is exactly a github.com pull request address. Tested in tests only, not in a real Paseo.
- "Latest" and "Not ok" on the run status card. The card now asks for the last 100 log lines instead of 20: "Latest" shows the
  newest 20 as before, "Not ok" every run among the 100 whose status is not `ok`, skipped, missing and unknown ones included. It
  always says how many runs were looked at, and a run that was not ok shows its stage. Tested in tests only, not in a real Paseo.
- "Read the whole report" on the finding screen: the full report below the excerpt as plain text, a page of at most 16 000 characters
  at a time, without its front matter and without marking it read. Host paths in it are not hidden. If the file changes between pages the screen says so and goes back to page 1. New read-only RPC
  `fleet.report.get`, behind no setting: a paired device can now read whole reports, not only single findings. Tested in tests only, not in a real Paseo.
- An inbox row says how old its report is ("reported 5 days ago"), and "Oldest first" lists the oldest reports first; "Most
  severe first" stays the default. The choice is kept like the filters, but "Clear filters" does not change it. The date is the
  last one in the report's file name, a naming habit of Meute and not a documented field: a report without one shows no age and is
  listed last. It is the age of the report, not of the problem. Tested in tests only, not in a real Paseo.
- The run status card names what is in the staged plan queue (`repo/task`), not only how many: the first 20 in file order, then
  "and N more". Entries Meute has already attempted (`state/plan-complete`, a file the plugin did not read before) are no longer counted
  as queued but on their own; if that record cannot be read, they are counted and named with the rest and the card says so. Unreadable entries (one with a blank name included) stay in their own count, and a host path in a name is replaced by `<path>`. It is what is staged, not what Meute runs next or when. Tested in tests only, not in a real Paseo.
- A Command Center item "Meute Fleet: open" that opens the Fleet screen. Choosing it while Fleet is on top stacks a second Fleet screen; the covered one stops
  polling only while the plugin's sidebar item is mounted, so not with a phone's drawer closed. Checked in a browser on Paseo 0.22.1, where
  the New workspace page lists neither this item nor "open settings".
- "Wait for (optional)" in the Roadmap's "Add work" form: choose which items of the same repo must be merged before Meute starts the
  new one. Skipped items are not offered, and delivered ones only while the Meute host has not pulled them. Tested in tests only, not in a real Paseo.
- The finding screen shows the finding's state, location, report age, verdict and pull request above the actions, each only when there
  is one, and with every action setting off too: before, a finding that was already dismissed did not say so by default. The location and the pull request can be
  copied and are not links. They are read again on Reload and after a recorded decision or promotion, and dimmed when they may not be
  current. The screen makes one more findings request for this. Tested in tests only, not in a real Paseo.
- "Show totals by audit" in the inbox: for each audit, how many findings wait, were promoted, resolved or dismissed, or are gone, the
  audit with the most waiting first. The totals follow the repo picker and ignore the other filters. The audit is read from the report's
  file name, the part before its date; a report without one is under "other reports". Counts only, and a problem is counted once per
  report that has it. Tested in tests only, not in a real Paseo.

### Changed

- The finding screen says how Meute settled a finding whose state is still new, and no longer offers to promote it. "Promote to
  ticket…" also goes away as soon as a decision is recorded, not only after Reload.
- A section button pressed on the finding screen counts as leaving, like "Back to inbox": a Confirm in the same instant sends nothing.
- An answer to a decision or a promotion can no longer be closed by a Cancel, or sent over by a second Confirm, pressed before the
  answer was shown. The confirm card takes its action and title from the request it sends, and Review does nothing once the form
  was cancelled.
- A vertical tab, form feed or next line character in Meute's text becomes a space. It was dropped, which could join a host path to
  the word before it and so keep it from being hidden.
- The inbox filters "New" and "Open" leave out a finding that Meute has settled although its state is still new: dismissed in an
  earlier report, gone or superseded. Its row says so instead of "new", and it stays under "All". This follows `meute findings --new`.
- A terminal title sequence in a report that does not end on its own line no longer hides the lines after it, and a very long run
  of spaces in a finding's title no longer slows the daemon down.
- `@getpaseo/plugin` 0.22.4 (#99).
- `@getpaseo/plugin` 0.22.3 (with `@getpaseo/client`, `protocol` and `relay`; #82). Between the published 0.22.1 and 0.22.3
  packages, `@getpaseo/plugin` only adds what the plugin does not use (a sidebar footer icon, ACP fields) and changes ACP
  runtime code; `protocol` moves one provider icon name; `client` and `relay` change only their version. Loaded on a throwaway 0.22.3 daemon on 2026-12-22 (reached `running`; the RPC and browser checks came later that day, see Docs below).

### Fixed

- Repos and Roadmap, found by using both screens in a browser. In the web app, the repo switches now tell screen readers whether they
  are on, and chips whether they are selected. Pasting the github.com URL of a listed repo finds it. After "Cancel the request" the
  Roadmap says that the request was cancelled, not "No step is running.". A managed read that fails says to try again, and no longer
  mentions a request key it does not carry. Tested in tests only, not in a real Paseo.
- Repos and Roadmap (after #100). An accepted review reads "Started" only when Meute's answer shows it did; a run that has already failed or whose start is
  not confirmed says so. After a
  write, the Repos list stays shut until a list asked for after it has arrived, also when an older one was still on its way.
  Roadmap text keeps GitHub links in backticks or bold, with a closing slash or an ellipsis, and to a pull request's tabs and comments; links
  to files are still redacted. Tested in tests only, not in a real Paseo.
- Repos and Roadmap (after #95 and #96). Repos: a review with no clear reply no longer says that repeating it is safe, and a change whose reply cannot be read says to check the list; a list
  of up to 4 MiB is read (512 KiB before, too little for about 900 GitHub repos); a run no longer makes the list reload every
  3 seconds; a confirmation that must wait for a fresh list says so; a repo that was added is named when its review is then
  refused. Roadmap: only whole GitHub links skip path redaction, not any text that starts like one; a requested plan
  can be cancelled while nothing runs; text that cannot be sent says why. CI now runs the real `meute roadmap` test, and the
  mutation check covers both features. Tested in tests only, not in a real Paseo.
- The file reader now refuses a `MEUTE_ROOT` that is a symbolic link or lies below one (`unsafe_path`), as the spawn check
  and Fix permissions already did; before, it read the link's target. Tested in tests only, not in a real Paseo.
- A configured path that holds both a space and an invisible character is now redacted whole in Meute's text; part of it
  could be shown before. A plan-queue file full of junk entries, within the 1 MiB cap, no longer blocks the daemon for
  0.3 to 0.7 s on each read (about 0.03 s now). Tested in tests only, not in a real Paseo.
- The sidebar row no longer stacks Fleet screens, and covered copies stop polling (#94); direct links without the row's
  `open` parameter still cannot be told apart. A refused reconcile now says the run may still be running or stopping, or
  already be settled. The pull request records a browser check on a throwaway Paseo 0.22.3 daemon; no phone and no other
  version.
- Server reading and logging (#91): lock-info is read only in the form Meute writes, more invisible characters are
  removed, one malformed plan-queue entry no longer hides the queue (the 10 000 entry limit is gone), and the server log
  adds an unexpected error's code and this plugin's function names with line numbers, never its message or a path.
  Tested in tests only, not in a real Paseo.
- A private HOME that no longer passes its checks is removed only when no child the plugin started still uses it, and
  the dedup key for identical concurrent calls now includes the grace period and the output cap (#92). The same change
  adds real-Meute tests of scan health on a copy of `ec8a523` (stub `systemctl`, not a live scan): a scan that has not
  succeeded yet still reads healthy for three scan intervals, at least a day, after `install-timers` (Meute's own grace).
- Client (#93): managed run and budget actions say what a thrown error was and that the write may or may not have
  happened; a stale Health headline says it is not current; an open finding is marked stale 5 minutes after its last
  answer; data held through a resume is marked stale in the resuming render; log and report text uses Menlo on iOS and
  `monospace` elsewhere (not checked on a real device). Tested in unit and screen tests only, not in a real Paseo.
- Readiness shows the repo and plan slice beside the verdict when Meute reports them (#88).
- Paseo 0.22.x: `requirements.paseo` is now `>=0.17.0 <0.23.0` and `@getpaseo/plugin` 0.22.1 (with `@getpaseo/client`,
  `protocol` and `relay`, lockfile integrity hashes checked against the registry). Of 0.22.x only 0.22.1 was loaded at that merge. A 0.22.1 daemon refused the install
  with `Plugin "meute-fleet" requires Paseo >=0.17.0 <0.22.0. Your daemon is 0.22.1. Use a compatible plugin version or update the daemon.`; no code change was needed. Loaded on throwaway 0.22.1 and
  0.21.1 daemons on 2026-12-20. The plugin's settings and fleet RPCs answered on both. The README records the separate
  0.22.1 browser check on 2026-12-21.

### Docs

- Verification on 2026-12-22, all of plugin `8547f57` (before #91 to #94) with Meute `ec8a523`:
  - INSTALL.md steps 1 to 5, the step 7 checks that need no app, and update and remove, in one rootless-podman container
    (Ubuntu 24.04.5, systemd 255, Node 22.24.0, `@getpaseo/cli` 0.21.1, stub `claude`): passed. INSTALL.md was corrected
    where the run found it wrong or incomplete.
  - Managed start, stop and reconcile through that daemon by RPC, `kill -9` of the user manager, `stop` and `read,stop`
    tokens, and `meute-managed-recover.timer`: passed, with the limits now in the README (a dead run reads `running` for
    as long as a killed manager stays down when the listener is outside it).
  - Paseo 0.17.6 and 0.18.2 (load and RPCs, no screen, a longer readiness wait on an overloaded host) and 0.22.3 (load,
    RPCs, every chip in headless Chromium, polling paused under covering routes): passed. Found on 0.22.3: the sidebar
    row stacked Fleet screens that kept polling (fixed afterwards by #94).
  - Not run: the Paseo app and its screens in the container, a phone, a live fleet, a real `claude` or `codex`, `gh`, a
    VPN, a real systemd host, a timer firing on its calendar. Pausing when Fleet is opened from the Command Center could
    not be tested: it has no entry that opens the screen.
- `typescript-eslint` 8.77.0 (#90), a dev dependency.
- The Meute commit the plugin is tested against moved from `baf73a6` to `ec8a523` (Meute main at the merge of its #125), in
  CI, the mutation workflow and `scripts/load-test.sh`. At `ec8a523` the full test run was repeated: the three real-Meute
  tests of the Results view now run in CI instead of being skipped, the finding-numbering oracle also copies Meute's
  `lib/redact.py` (which `lib/report.py` now imports), and Meute's `umask 077` line is now `bin/meute:132`. The install steps,
  the restart test and the load tests were not re-run at `ec8a523`.
- The promote texts no longer say "nothing is pushed" without a condition: at `ec8a523` Meute pushes a branch and opens a
  draft pull request for a repo whose manifest sets `push: true`, after its own review approves, and never merges (the
  confirmation, the success message, the settings hint, README, OVERVIEW, WHY and the roadmap say so).
- Dependencies: `@getpaseo/plugin` 0.21.6 (#76, merged 2026-12-18 UTC) and `@tanstack/react-query` 5.108.8 (#77) and
  5.108.9 (#79), both dev-dependency updates merged 2026-12-18 UTC. No load test of the 0.21.6 SDK in a real Paseo is recorded. A comparison of the
  published 0.21.5 and 0.21.6 packages found one new exported function in `@getpaseo/protocol` (`pluginLocalizedOverview`, an
  additive `.d.ts` change) that this plugin does not use, and no other change to the published files except the version
  bump. The `react`, `react-native` and `zod` peer ranges are unchanged; the exact pins on `@getpaseo/client` and
  `@getpaseo/protocol` moved to 0.21.6 with the version.
- Recorded a restart test (2026-12-16, throwaway rootless-podman container, systemd 255, Meute `baf73a6`, plugin
  `d9ba834`, stub workload, graceful user-manager restart only). The "dead run reads `running` for up to 30 seconds"
  limit holds only when the Meute listener survives the restart; with the listener as a user unit the run is
  `unconfirmed` with the fleet held in under 1 s and a stop returns 200. Not tested: `kill -9` of the manager, a
  stop-only token, the recovery timer, the Paseo daemon and UI layers, a real `claude` or `codex`, a live fleet, phones.

### Added

- A read-only **Results** view: a "Results" chip on the Fleet screen and an RPC, `fleet.results.list`, that list each
  tier-3 ticket's stage (`review`, `resolve`, `review-2`, `publish`, `done`), review verdict (`approve`, `changes`,
  `reject`), reviewed commit (short), branch, draft PR and checks snapshot, with "No runs have reached review yet." for
  an empty list, "not reported" for a null field and a label that the checks are a snapshot taken when the PR was
  opened, not live CI. One new allowlisted command, `results_list` (`meute results --json --limit 200`, exit 0, no
  parameters), chosen over Meute's managed `GET results` because it needs no token, no connection file and no setting
  (no new write switch; it is read-only). The output is parsed with a bounded zod schema and read row by row (an
  unreadable row is counted, never guessed; a checks value without a PR is refused; the PR is shown only if it is
  exactly a `https://github.com/<owner>/<repo>/pull/<n>` URL, as selectable text and not a tappable link). Polling every
  30 s, paused while another route covers the Fleet screen, with the freshness banner. Needs Meute from `ec8a523` (#125);
  an older Meute is reported as such. Tested against fixtures of Meute `ec8a523` (Meute's own `tests/fixtures/results/`
  and the real CLI's output on them, also run through the plugin with `MEUTE_SOURCE_DIR`), screen tests and mutants. At introduction: **Not
  tested against a live fleet** and not run in a real Paseo.
- Promote a finding to a Meute ticket: a "Promote to ticket…" button on a `new` finding and an RPC,
  `fleet.finding.promote`, behind a new setting "Allow promoting findings to tickets" (`allowPromote`, off by default,
  separate from dismiss and resolve because a ticket is later acted on by Meute's unattended code-writing tier). One
  allowlisted command, `promote_ticket` (`meute promote <report> -f <n>`, exit 0 or 1; `-t` never sent). Meute's promote
  has no request key, expected revision or JSON, so the plugin checks the displayed revision and that the finding is
  still `new` before it spawns, allows one promote per finding at a time, reads Meute's own stderr against a fixed table
  (never shown), reports "recorded" only after Meute's ticket line and a re-read showing the finding actioned with a new
  revision, and offers no retry after an answer that may have written. A second writer (`meute web`, the CLI) can still race
  it: documented in the README. Tests: real-Meute tests (`tests/promote.test.ts`, with `MEUTE_SOURCE_DIR`), screen tests, mutants. Not run in
  a real Paseo. Design: docs/proposals/promote.md.
- A "Fix permissions" button on the "Unsafe configuration: ... writable by group or others" refusal, and an RPC,
  `fleet.permissions.fix` (`preview` or `apply`). It removes only the group and other write bits (`mode & ~0o022`) from
  the Meute binary, MEUTE_ROOT and the code-tree entries that are refused for exactly that reason, only regular files and
  directories owned by the daemon user, never through a symlink (each change is made on an `O_NOFOLLOW` descriptor whose
  device and inode must match the scan) and never on a file with another hard link (`multiple_links`, checked on the scan
  and on the descriptor). Symlinks, special files, entries of another user or root, files and directories the owner cannot
  open (`not_openable`), directories above MEUTE_ROOT and PATH directories are only reported, and a refusal about them is not
  marked fixable. It refuses to run as root and without Linux `/proc` (one clear message), runs one call at a time with at
  most one waiting (a further call is refused as busy), and has a 60 second budget (a scan past it changes nothing). The
  "Permissions fixed" confirmation stays after the refresh and says the apply counted again. The client sends only the mode; the host re-scans on every call, and
  an apply returns a fresh `checkExecutable` result, so the screen says "Fixed" only when the refusal is really gone. Refusals the
  button can help now carry `fixable: true` in the error. Not behind a setting (documented in the README threat model).
  Tests: real-file tests (`tests/fix-permissions.test.ts`), screen tests, and mutants. Not run in a real Paseo.
- A "Weekly budget" card on the Run screen and two RPCs, `fleet.managed.budget` and `fleet.managed.budget.set`: read
  Meute's permanent weekly cap (with any temporary override and this week's spend), and change it with a confirmation.
  Changing it needs the `budget` scope on the Meute token (grant it with `meute managed-token create --scopes
  read,budget,...`); without it the card is read-only. The plugin sends what it last read, so a cap someone else changed
  meanwhile is refused, not overwritten. Needs a Meute with the `budget` scope (bearyjd/meute#99, #100).

### Changed

- Polling pauses while another route covers the Fleet screen and refetches when it returns (#70; README limit 10). The
  signal is the sidebar item's `currentScreen`; the report is cleared when the item unmounts, so it cannot outlive its publisher and leave polling paused after the user returns, and a newly mounted screen reports itself on top, and the item's first "not on top" report is ignored; with no report there is no signal and polling continues. Unverified in a real Paseo: that `currentScreen` reports Fleet on every entry path (Command Center, deep link); see README limit 10.
- Client known limits (#63, merged 2026-12-15): a thrown RPC error on the polled screens and the decision panel is
  classified by cause (no answer, could not read, host not running the plugin, host timeout, daemon error, unknown)
  instead of always "the daemon did not answer"; Save is disabled during a settings conflict; Reset asks before
  discarding; polling pauses on iOS while the app is `inactive` (web and desktop unchanged). Covered by unit tests and
  mutants; not run on a phone or in a real Paseo. The managed run and budget actions still show one message for
  every thrown error.
- The mutation check moved out of `ci.yml` into its own sharded workflow, `mutation.yml` (#65, merged 2026-12-15): 10
  shards, run manually, nightly and on pull requests that touch what it covers. One mutant, the one that stops
  `vitest.config.ts` setting `HOME`, counts as killed when the suite is refused by `tests/global-setup.ts`.
- Dependencies: `@getpaseo/plugin` 0.21.3 to 0.21.4 (#68) and 0.21.5 (#69, merged 2026-12-16 UTC), and `typescript-eslint` 8.76.0 (#67). No load test
  of the 0.21.4 or 0.21.5 SDK in a real Paseo is recorded. The polling pause above is #70 (merged 2026-12-16 UTC). Open pull requests on
  2026-12-16: none other than the pull request that records this.

- The Meute commit the plugin is tested against moved from `592efcf` to `baf73a6` (Meute main), in CI,
  `scripts/load-test.sh`, the mutation check's README mutant, the docs test, and the README, OVERVIEW, WHY, INSTALL and
  ROADMAP. The diff from `592efcf` changes `lib/health.sh`, `lib/scan.py`, `lib/scan.sh`, `lib/gh_triage.py`,
  `lib/engines.sh` (codex prompt on stdin), `bin/run.sh`, `lib/timers.sh`, the TUI server and docs. Meute's own CI
  passed on `baf73a6`, the plugin's full test run against it passed with nothing skipped, and the `findings --all
  --json` fixture re-captured from the fixture root is byte-identical. The health and readiness fixtures were not
  recaptured (`lib/health.sh` changed). The INSTALL.md steps were not re-run at it.
  README limit 14 now records the peer ranges of `@getpaseo/plugin` 0.21.3, and the ROADMAP's open pull request list
  was refreshed from GitHub.

- The Meute commit the plugin is tested against moved from `8b676fa` to `592efcf` (Meute main, with #102: a manual
  start is refused with 409 `run-active` while a managed run is launching or running, a systemd older than 254 is
  refused up front, and the failed unit of more finished runs is retired), in CI and `scripts/load-test.sh`, and in
  the README, OVERVIEW, WHY, INSTALL and ROADMAP. The diff changes `lib/doctor.sh`, `lib/managed_runs.py`,
  `tui/managed_web.py` and docs; `bin/meute:122` (`umask 077`), `bin/run.sh:54` and `lib/health.sh` did not move.
  The plugin's 698 tests pass against it, Meute's own CI passed on `592efcf`, and the `findings --all --json`
  fixture re-captured from the fixture root is byte-identical. The live host is not on it. `run-active` was seen only
  in a container on #102's branch commits, by direct calls; the plugin's mapping of it is tested against a fake Meute.
  Start, stop and reconcile through the plugin against `592efcf`, and the INSTALL.md steps, were not re-run.

- Two more of Meute's refusals get their own plain message instead of the generic "reason this plugin does not
  recognise": `run-active` (409: a managed run is already starting or running; Meute #102) and `systemd-too-old`
  (503: the host's systemd is older than 254). The Run screen adds a hint for the first. Both are covered by the same
  mapping tests as the other refusals, against a fake Meute that answers with those codes; neither was exercised
  through the plugin against a real Meute carrying #102, and the pin has not moved to it.

- The weekly-budget read and set were run against a real Meute at `8b676fa` in a throwaway rootless-podman systemd
  container (Ubuntu 24.04, systemd 255, a stub agent), through this plugin's `readBudget` and `setBudget` and by direct
  socket calls. Observed as the plugin expects: read with `canSet` true only for a token with the `budget` scope, a set
  with the right `expect` (the manifest line changed in place with its comment kept, a `.bak` and a log line written), a
  stale `expect` refused as `budget-changed`, zero or out-of-range amounts refused as `budget-refused`, a read-only or
  no-budget token refused (403), no `repos.local.yaml` reported as `budget-unwritable`, and a runs cap reading back with no
  `remaining`. Start, stop and reconcile passed a short smoke again at `8b676fa`. Findings: Meute does not gate a budget
  change on `state/fleet-writes.enabled` (a set went through with it removed); the plugin sends no `reason`, so the audit
  log's reason column is empty for its changes; and a broken `repos.local.yaml` makes the budget *read* answer
  `budget-refused`, which the plugin used to show as "use a positive amount". It now says Meute could not read its cap.
  Not exercised: the plugin's RPC and UI layers against that Meute, a real `claude`, and a cap blocking a start.

- The Meute commit the plugin is tested against moved from `7c49d37` to `8b676fa` (Meute main at the time, with the
  weekly-budget API, Meute #99 and #100), in CI and `scripts/load-test.sh`, and in the README, OVERVIEW, WHY, INSTALL and
  ROADMAP. This is the Meute the budget card of #57 needs. The diff between the two adds `meute budget`, a `budget` token
  scope, a `budget` route and `lib/budget.py`; `bin/meute` gained lines above the `umask 077` line, so the README's
  citation moved from `bin/meute:117` to `bin/meute:122` (`bin/run.sh:54` and `lib/health.sh:61-62` did not move). The
  plugin's tests (694) and Meute's suites passed at the new pin, and the `findings --all --json` fixture re-captured
  from the fixture root is byte-identical. The live host already ran `8b676fa`; a read of `budget` with the read token
  returned fields the plugin's schema accepts. Changing the budget, and start, stop and reconcile at this commit, were
  not exercised against a real Meute here (start, stop and reconcile were run at `7c49d37`, see below), and the
  INSTALL.md steps were not re-run.
  Three mutants in `scripts/mutation-check.py` had gone stale when #57 reshaped the refusal code in `server/managed.ts`
  (they reported BAD-MUTANT, so no verdict); their patterns are updated and all 41 are killed.

- Managed start, stop and reconcile were run against a real Meute at `7c49d37` for the first time, in a throwaway
  rootless-podman systemd container (Ubuntu 24.04, systemd 255) with a stub in place of the agent, by direct calls to
  Meute's socket: not through this plugin's code, and not on the live fleet. Observed as documented: start (202), a
  repeated request key returning the same run, a reused selection refused (`selection-consumed`, `key-conflict`),
  `writes-disabled` without burning the key, stop ending `stopped` with proof, reconcile after a killed unit
  (`cgroup-drained`, hold released), read-only and stop-only tokens refused where expected, the listener coming back with a
  restarted user manager, and a stop requested in the recovery window settling to `unconfirmed` (it took over 30 s after
  the lock was released). One difference from Meute's docs: a start while another run is running is accepted and the new
  run ends `finished` with exit code 11 (the fleet lock) instead of being refused with `fleet-held`. The README says so.

- The Settings chip and the Command Center item "Meute Fleet: open settings" were opened on a real host (Paseo 0.21.1)
  on 2026-12-13 and worked as intended, by the owner's report; the earlier note that the Command Center item had not
  been opened on a host no longer applies.
- The Meute commit the plugin is tested against moved from `c75bb4a` to `7c49d37` (Meute main at the time, with the
  project selector, Meute #98), in CI and `scripts/load-test.sh`, and in the README, OVERVIEW, WHY, INSTALL and ROADMAP.
  The diff between the two touches no managed-API module (`tui/managed_web.py`, `lib/managed_runs.py`, `tui/managed_token.py`, `tui/web/managed.js`) and no health or readiness file; `tui/webserver.py` and `tui/runctl.py` change only for the project selector and the `--gh-account` plumbing; `bin/meute` gains only the
  optional `--gh-account` flag, which the live managed service does not pass. `bin/meute:117` (`umask 077`) did not move.
  At the new pin the plugin's real-Meute tests (682) and Meute's own suites passed. The captured `findings --all --json`
  fixture, re-captured from the fixture root at `7c49d37`, is byte-identical. The managed API was read only (session
  and run list, read-only token) on the live host after it moved to `7c49d37`. Start, stop and reconcile were not run
  at `7c49d37`, and the INSTALL.md steps were not re-run at it.

- The Meute commit the plugin is tested against moved from `bda9141` to `c75bb4a` (Meute main at the time), in CI and
  `scripts/load-test.sh`, and in the README, OVERVIEW, WHY, INSTALL and ROADMAP. The README's cited line for `umask 077` in
  `bin/meute` moved from 108 to 117 (the statement is unchanged; `bin/run.sh:54` and `lib/health.sh:61-62` did not move).
  The captured `findings --all --json` fixture, re-captured from the fixture root at `c75bb4a`, is byte-identical;
  the readiness and health fixtures were not recaptured. The managed API is now in the pinned commit, so the docs say
  so. At the new pin the real-Meute tests passed. Separately, the managed API was read only (session and run list, read-only
  token) on one real host running Meute `ba66c38`, and the real-systemd container check covered Meute `8932353`; neither
  was run at `c75bb4a`. The INSTALL.md steps were not re-run at `c75bb4a`.

### Added

- A Settings chip on the Fleet screen that embeds the same settings form and store as Settings > Plugins > Meute Fleet,
  and a Command Center item "Meute Fleet: open settings". A plugin screen cannot navigate to a settings page, so the
  tab embeds the form; the Command Center item is the only supported way to open the real settings page. Both were
  checked on a throwaway Paseo 0.21.1 daemon only for the tab (saved values persisted and showed on the settings
  page); the Command Center item was tested against the SDK types but not opened on a host. Settings semantics and defaults are unchanged.
- Optional managed run controls (#42): list managed runs, and start from a staged selection, stop and reconcile,
  behind a new `allowManagedRuns` setting that is off by default and checked on every call. Needs Meute from `1efd82c`
  (Meute #94). Live rows are never dropped by the 200-row cap, and an unknown run phase becomes a neutral row with no
  actions. Known limit: after a user-manager restart a dead run can read `running` for up to 30 seconds (only when the listener survives the restart; see the 2026-12-16 restart test under Docs).

### Changed

- Support for Paseo 0.21.x: `requirements.paseo` is `>=0.17.0 <0.22.0` and `@getpaseo/plugin` is 0.21.1. Loaded and
  screen-checked on a throwaway 0.21.1 daemon (settings, inbox, finding view, readiness, health and run); no code change
  was needed. Dismiss and resolve, managed run controls, a configured readiness record, real data and a phone were not
  checked. `scripts/load-test.sh` now defaults to 0.21.1.
- Support for Paseo 0.20.x: `requirements.paseo` is `>=0.17.0 <0.21.0` and `@getpaseo/plugin` is 0.20.2 (the daemon
  that refused the plugin was 0.20.2). Loaded and screen-checked on a throwaway 0.20.2 daemon; no code change was
  needed. `scripts/load-test.sh` takes `PASEO_VERSION` from the environment (default 0.20.2).

### Docs

- INSTALL.md corrected after a second clean-container run on Paseo 0.20.2 (2026-12-11): where the plugin settings are,
  the `Allow plugin in this app?` prompt and first-run wizard, `set-password` needing a real interactive terminal, the
  `PASEO_PASSWORD` route (works, but `config get` still shows `"set": false`), how to check that a client with no
  password is refused, the dry run failing without `claude` or `codex`, and that `plugin remove` deletes saved settings.

- Added this changelog and [docs/ROADMAP.md](docs/ROADMAP.md), linked from the README ("Project status"); the docs
  tests fail if either is missing or the README stops linking them.
- Brought the README, OVERVIEW, WHY and INSTALL up to date with `main`: tested versions, the "Allow dismiss and
  resolve" setting in the configuration list, and the 0.19.3 load check in the install status and in WHY.

### Fixed

- The "Weekly budget" card showed an error when Meute reported a very large weekly ceiling. The plugin now reads
  numbers of up to 15 integer digits (digits with two decimals, or a whole run count). A wider one is still refused
  as malformed (README, known limit 15).
- A cap change is reported as done only when Meute's receipt says `ok` and names the cap that was sent.

## Milestone: dismiss and resolve, install run, 0.19.3 (2026-12-06 to 2026-12-07)

### Added

- **Dismiss and resolve one finding**, off by default (#33). Turn on "Allow dismiss and resolve" in the settings;
  an undecided finding then offers both, one at a time, with a confirmation step. Dismiss takes one of Meute's
  reasons and an optional note; resolve takes a note, a pull request URL, or both (notes are one line of at most 500
  characters). One new RPC, `fleet.finding.decide`, and two allowlisted commands (`meute dismiss`, `meute resolve`)
  that use only Meute's request-key and expected-revision interface. Lost or unclear answers are retried with the same
  request key; a decision made on an out-of-date revision is refused. Meute has no undo command.

### Changed

- The Meute commit the plugin is tested against moved from `2840bdb` to `bda9141` (#32), as the first step of
  the dismiss and resolve proposal. Captured `findings --all --json` output was refreshed (it now carries `revision`);
  the other captured outputs were not recaptured.
- The README, OVERVIEW, WHY and INSTALL no longer call the plugin read-only without qualification (#33).

### Security

- Every value that reaches the two decision commands from the app has its own validator and is passed as a single
  argument with no shell; the setting is off by default, and it prevents accidents, not misuse: any client with
  `daemon.manage` can decide and can turn it on (#33).

### Fixed

- Three tests that ran a bare `yes` to prove the output cap could grow without bound when the cap was removed by the
  mutation check; they now print a fixed amount (#34).

### Internal

- The mutation check reports a crashed, timed-out or failed-setup run as inconclusive instead of killed (#35).
- `@getpaseo/plugin` moved to 0.19.3 (#36) and `eslint`/`@eslint/js` to v10 (#20); `@tanstack/react-query` to 5.108.6 (#26).

### Docs

- INSTALL.md records the first run of its steps 1 to 7 (run on 2026-12-06, throwaway Ubuntu 24.04 container, Paseo 0.19.1,
  Meute `bda9141`): what was and was not covered, `paseo daemon set-password` needing a real terminal, the
  `meute doctor` mode 755 warning, the optional PATH setting, and Health & run reading `Unhealthy` until timers are
  armed (#38).
- The scan health known limit links to bearyjd/meute#92 (#37).
- The README records a Paseo 0.19.3 load check (2026-12-07): plugin loaded, inbox, finding detail, one dismiss
  recorded, health and readiness; the full screen check was not repeated (#39).

## Milestone: docs, deployment model and install guide (2026-12-04 to 2026-12-06)

### Added

- INSTALL.md: step-by-step setup of the dedicated-user deployment (#29).
- WHY.md: the problem, the approach and the expected benefits, stated as expectations, not measurements (#30).
- A proposal for dismiss and resolve, `docs/proposals/dismiss-resolve.md` (#31), approved on 2026-12-05 per the
  document itself.

### Changed

- The supported deployment is decided: Meute and the operator Paseo daemon run as one dedicated unix user, with the
  relay off; an everyday daemon is not a supported place for a real Meute tree (#15).

### Internal

- `scripts/load-test.sh` loads the plugin into a throwaway Paseo daemon with fixture data; its failure paths were
  fixed (#14, #15).
- The mutation check requires a passing baseline run first (#25).
- A read-only proof failure caused by another program's `/tmp` entry now lists the new entries and their owner (#28).

## Milestone: Paseo 0.19.x, CI and Renovate (2026-12-04 to 2026-12-06)

### Added

- Support for Paseo 0.19.x: `requirements.paseo` is `>=0.17.0 <0.20.0`, `@getpaseo/plugin` 0.19.1 (#5).

### Changed

- The deployment rules forbid tunnel exposures (Tailscale Funnel, Cloudflare Tunnel) (#5).
- Docs record the owner's 0.19.1 load and Fleet screen check (2026-12-04), the Node floor of the load test and tunnel
  exposure (#24).

### Internal

- CI runs typecheck, lint and tests on pull requests and pushes to `main` (#7); also the real-Meute tests against a
  pinned Meute commit (then `2840bdb`), and a check that the pinned `@getpaseo/plugin` is inside
  `requirements.paseo`; the umask requirement is documented (#8, #9).
- `react`, `react-test-renderer` and `react-native` are pinned to what the Paseo app ships, with Renovate limits (#21).
- Renovate configured (#1). Dependency updates, collapsed: `@types/node` 22.20.7 (#4), `actions/checkout` v7 (#12),
  `actions/setup-node` v7 (#13), `ubuntu` 26 in CI (#18), `vitest` v5 (#19), `typescript` v6 (#23),
  `@getpaseo/plugin` 0.19.2 (#27).

## Milestone: Paseo 0.18.x (2026-11-30)

### Changed

- Support for Paseo 0.18.x: the range became `>=0.17.0 <0.19.0`; `@getpaseo/plugin` moved to 0.18.1. Paseo 0.18.1
  daemons had refused to load the plugin because it required `<0.18.0`. No plugin code changed. (#3)

## Milestone: repo picker (2026-11-25)

### Added

- A multi-select repo picker in the inbox (#2). "All repos" by default; several repos select as a union; vanished
  repos are ignored. The choice is kept in memory and in the host's localStorage when it has one, and never sent to
  the daemon. Names that are not plain path segments are not offered or stored.

### Fixed

- Review fixes inside #2: toggling a chip keeps remembered repos that currently have no findings, and the
  localStorage lookup is guarded.

## Milestone: first read-only inbox (2026-11-25)

Initial commit (`82b92dc`, "slice 0"), before any pull request.

### Added

- A Fleet screen with a findings inbox (filters for state and severity), a finding view showing the report excerpt
  as plain text, a readiness view, and health and run status (lock holder, recent log lines, queue size), each with
  the time of its last answer. Read-only. AGPL-3.0-only.

### Security

- Allowlisted `meute` commands run without a shell, with a scrubbed environment and a private HOME; guards on the
  Meute tree and binary before every spawn; read-only proof tests and a mutation check of the guards.

### Internal

- `renovate.json` added (`79b38fa`).
