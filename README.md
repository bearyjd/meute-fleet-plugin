# meute-fleet: Paseo plugin for Meute

An operator view of [Meute](https://github.com/bearyjd/meute) for [Paseo](https://paseo.sh) 0.17.x to 0.23.x
(`requirements.paseo: ">=0.17.0 <0.24.0"`; of 0.23.x only 0.23.3 has been loaded). On 0.23.3 the app asks "Allow plugin in this app?"; the plugin does not appear there until you press Allow. After a plugin or host update the app may also ask "Allow changed plugin code in this app?"; allow it again. [Finding decisions](#dismiss-and-resolve-off-by-default)
[promoting a finding to a ticket](#promote-a-finding-to-a-ticket-off-by-default)
and [managed run controls](#managed-run-controls-off-by-default) are separate opt-ins, all off by default. The plugin backend runs on the Meute host. Nothing in this repo pushes, publishes, or installs
onto any machine. Why it exists: [WHY.md](WHY.md).

Tested against Meute commit `ec8a523`, the pin in CI and `scripts/load-test.sh`. Historical install and restart runs used the older revisions named in their records. The read-only [Results](#results-read-only) checks cover populated fixtures at `ec8a523` and the empty state on a live fleet.
Paseo 0.23.3 was loaded and screen-checked on 2027-01-01 (web only, fixture data). Earlier, Paseo was loaded and used on 0.19.1, 0.19.3, 0.20.2, 0.21.1, 0.22.1 and 0.22.3 (screens in a browser), and on 0.17.6 and
0.18.2 (RPC calls only, no screen). 0.18.1 was loaded only. Details under
[Load into a LOCAL dev Paseo](#load-into-a-local-dev-paseo).

## Threat model (read this before installing)

- **Plugins run unsandboxed, as the daemon user.** This plugin's guards limit what *it* does; any other
  plugin, agent or process running as the same unix user can read and rewrite this plugin, the Meute tree
  and `bin/meute`, and read `/proc/*/environ`. A second daemon under the same unix user isolates nothing.
- **Supported deployment (decided 2026-12-04):** Meute and the operator Paseo daemon
  run as **one dedicated unix user**. Nothing else runs as that user: no third-party plugins, no other humans, no
  other services. The daemon is exposed on the tailnet or a VPN only, never on a public interface, with the Paseo relay off
  (`daemon.relay.enabled: false` in the daemon's `config.json`, and `PASEO_RELAY_ENABLED` unset) and no tunnel
  exposures (Tailscale Funnel, Cloudflare Tunnel). The plugin does not check or enforce any of this.
  A daemon you use for everyday work, with other plugins or agents, is not a supported place for a real Meute tree. Timer health
  works only when the daemon user owns the user bus, which it does in this layout because the Meute timers are
  that user's own.
- **Deployment prerequisite, not enforced by the plugin:** nobody but that operator user can write the Meute tree
  or the daemon user's files. A plugin cannot defend against someone who can already do that; the guards below
  catch mistakes in the layout and close known holes, they are not isolation.
- **Meute's `scan:`, `triage:` and `community:` features need a `gh` credential** for the daemon user. Anyone who controls the
  daemon can use it, and triage and community tasks feed other people's issue and pull request text into reports.
- **No separate-user or group layout.** An earlier draft proposed a separate operator user reading the fleet's
  data through a group (`state/`, `reports/` group-readable). That cannot work: meute sets `umask 077`
  (`bin/meute:132`, `bin/run.sh:54`) and adds no group bits, so every report and state file it writes is 0600 and a
  second uid sees every section as `unavailable`.
- **A paired device is the operator.** Paseo gives plugins no caller identity: every client with
  `daemon.manage` can call these RPCs and can already install plugins (arbitrary code as the daemon user).
  The plugin declares no permissions on its RPCs, and from SDK 0.23 an undeclared RPC defaults to `daemon.manage`, so a
  Paseo account without it, such as a 0.23 "collaborator", should expect to be refused (not tried).
- **Settings are writable by any client with `daemon.manage`**, so the binary path, MEUTE_ROOT, PATH and
  XDG_RUNTIME_DIR are a trust decision. They are re-checked on every call (see "Enforced before every spawn"),
  but a writer of the settings chooses which Meute tree runs.
- **Three independent opt-ins, all off by default.** With all three off the plugin only reads. "Allow dismiss and resolve"
  lets a paired device record finding decisions in Meute. "Allow managed run controls" lets it start, stop and
  reconcile Meute runs that spend the Claude subscription, using the Meute token in a connection file on the host.
  On a daemon that other plugins or devices share, managed run controls are a wider exposure than dismiss and
  resolve: any of them that can call this plugin's RPCs, or write its settings, gets the scopes of that token.
  "Allow promoting findings to tickets" lets it turn a finding into a ticket in Meute's `state/tickets.yaml`
  ([below](#promote-a-finding-to-a-ticket-off-by-default)). It is separate from dismiss and resolve on purpose: those are labels in the
  inbox, but a ticket is later acted on by Meute's own unattended, quota-spending tier that writes code on a local
  branch, from a prompt that contains text taken from the report (which can be attacker-influenced, for example in a
  repo you audit). Meute's promote is the human gate for that; with this switch on, a paired device is that human. Any
  client with `daemon.manage` can turn the switch on and promote, and Meute (at the tested commit) can push a draft pull request, but only for a repo set up for it in its manifest (`push`, `review`, a publish token) and after its own review approves; the plugin never pushes.
- **The "Fix permissions" button is not behind a setting.** When the plugin refuses with `Unsafe configuration: ...
  writable by group or others` for the binary, MEUTE_ROOT or an entry of the code tree, and the entry belongs to the
  daemon user, the screen offers a button that removes the group and other write bits there (`fleet.permissions.fix`,
  [below](#fix-permissions)). Any client with `daemon.manage` can call it, as it can already install plugins and write
  the settings. It does add a capability, a chmod, that a settings writer did not have before: it only ever removes
  write bits (`mode & ~0o022`) from regular files and directories the daemon user owns under the configured MEUTE_ROOT
  (and never from a file that has another hard link). That statement holds only for a non-root daemon: when the daemon
  runs as root the action refuses to run at all and no refusal is marked fixable, because "owned by the daemon user"
  would then mean "owned by root" and the plugin does not want root-wide chmod reachable from a settings write. A client that points MEUTE_ROOT at another
  directory holding an executable `bin/meute` can have that tree's group/other write bits removed too. The 20 000-entry
  cap and the requirement of an executable `bin/meute` are the only bounds on where a settings writer can aim it.

## Install

Step-by-step setup of the supported deployment: [INSTALL.md](INSTALL.md).

## Project status

The current release is `0.1.1`. What changed: [CHANGELOG.md](CHANGELOG.md). What is done,
in review and open: [docs/ROADMAP.md](docs/ROADMAP.md).

## What it does

A **Fleet** screen (sidebar item plus screen) with eight sections and a Settings section. It opens on **Needs you**. [Repos](#repos) is described below, the others are:

| Section | Source | Poll |
|---|---|---|
| Needs you: how many findings are new and how many of those are CRITICAL or HIGH (all repos, whatever the repo picker says), how many roadmap items need your approval, are blocked or are ready for you to merge, and the health headline with its problems. A finding that Meute itself no longer lists as new (dismissed in an earlier report, gone or superseded) is not counted. The roadmap also says what else only you can put right: approved items, started or not, while the roadmap is stopped (not while it is paused), set-up problems of a repo with open items or a requested plan, no driver installed, a plan that failed in the last 7 days (one whose time is unknown or in the future stays listed), and merged work the Meute host has not pulled (with Meute's own sync on: that Meute could not pull). Tickets says how many tier-3 tickets are blocked and how many have a draft pull request to review, from the last 7 days (a ticket whose time is missing, unreadable or in the future is counted); Meute does not say here whether a pull request was merged, so one that was merged or closed can still be counted until then. A ticket is left out when a roadmap item that is ready to merge, blocked, skipped or delivered has the same pull request, or the same repo and branch. So is a ticket of an earlier attempt of an item (`RM-1` or `RM-1-2` of `R-1` in the same repo, on a branch the item no longer has), as after Try again or Bring back. When Meute lists only its newest tickets, the count is said to be possibly incomplete unless one of those listed is more than 7 days old. Each has a button that opens its section. When a finding is new, the Findings card also has "Show the new findings": it opens the inbox with state New, any severity and an empty search, keeping the row order; the repo picker is not changed. Each source fails on its own and then reads "unavailable", never 0; "Nothing is waiting for you" shows only when all four have a current, complete answer, none of the above waits and the fleet is healthy. The findings and tickets calls wait for each other, and calls still open when you leave the section or the app are waited for when you come back, so this section runs at most 3 Meute processes at once in one Fleet screen. It has no action, so "Fix permissions" is offered in the other sections only | `meute findings --all --json`; `meute roadmap status --json`; `meute results --json --limit 200`; `meute health` | 30 s / 30 s / 30 s / 60 s |
| Inbox: list with filters (state new/open/dismissed, severity, and a search box; kept in memory while that Fleet screen stays open, "Clear filters" resets them) and a repo picker (one or more repos, "All repos" by default; the repos are the ones in the findings answer, i.e. the `reports/<repo>/` directories meute scanned, so a repo with no report is not listed; the choice is remembered on this client only, in memory and the host's localStorage when it has one, never sent to the daemon; names that are not plain path segments are not offered or stored). The search finds rows where every typed word is part of the title, location, id or repo, in any case; it does not search the report text, and what you type is never sent to the daemon or stored. While repos are picked, a line says how many findings in the other repos match the other filters ("2 more match in repos that are not picked"); "All repos" shows them. "Most severe first" (the default) and "Oldest first" (by report date, then severity, then id; no date last) set the order, which is kept like the filters but which "Clear filters" does not change. A row is `repo/report#n`, title, location, report age, severity, state, verdict and pull request; an empty location, verdict or pull request is left out. A finding whose state is new but which Meute has settled another way reads "dismissed (seen before)", "gone" or "superseded", and is under "All" (a dismissed one also under "Dismissed"), not under "New" or "Open". The age ("reported 5 days ago") counts calendar days from the last date in the report's file name to today on this client; a future date is shown as it is, and a name without a real date shows no age. It is the age of the report, not of the problem, which Meute may have reported before; and the date is a naming habit of Meute, not a documented field, so ages disappear if the names change. An absolute path in a location reads `<path>`, with everything after it; relative paths and web addresses are kept, and so is an absolute path written straight after a word or after a character that can end a folder name, such as `]`, `>` or `*`, because it cannot be told from a relative one. After a quotation mark it is hidden, so a relative path is cut after a folder name that ends in one. The plugin's own configured paths (Meute root, readiness record and policy, runtime directory) are hidden even there, also with marks or more name after them (`meute#`, `meute.bak`; not when a letter, digit or `_` follows directly) and with `//` or `/./` in them, and also inside a relative path or web address that holds one. There are two exceptions. A web address whose host reads like a configured path (`https://app`) is kept. A configured path of one folder, such as `/app`, straight after a letter, digit, `_`, `.` or `-` is taken for part of a relative path or web address (`src/app/page.tsx`) and kept, and so is a longer name that starts like it (`app-shell`, `app.config.ts`, `app.bak`). So with the root `/srv/meute`, `https://srv/meute/key` is shown, and with the root `/app`, so is `-I/app/include`. A location longer than 4096 characters reads `…`. The pull request is plain text, not a link, and is shown only when it is exactly a github.com pull request address. "Show totals by audit" (closed at first) counts the findings of the picked repos for each audit, whatever the other filters say: how many wait (new, open or in a state this plugin does not know), were promoted, resolved or dismissed (also in an earlier report), or are gone (superseded and closed ones included). The audit is the part of the report's file name before that same last date, so it rests on the same naming habit; a name without a real date, or with nothing before it, is under "other reports". A problem that several reports repeat is counted once per report, so an audit that runs often looks noisier than it is. A list, not a table, so it works on a phone. | `meute findings --all --json` | 30 s |
| Finding: the report excerpt as escaped plain text. "Read the whole report" shows the full report below it, one page of at most 16 000 characters per press; if the file changes between pages it says so and goes back to page 1. The front matter at the top of the file is left out. "Reload" also reads the open page again, or the first one if it could not be read. Above the actions, and with every action setting off too, it shows the finding's state, location, report age, verdict and pull request, as the inbox row does; one without a value is left out. The location and the pull request can be selected and copied, and are not links. They are read again on "Reload" and after a recorded decision or promotion, and dimmed when they may not be current. If the list cannot be read, or no longer has the finding, it says so. A finding that Meute settled although its state is still new says so ("State: dismissed (seen before)"); it can still be dismissed or resolved, but not promoted. A report can hold text taken from other people's issues, and any client that can open a finding can read all of it; host paths in a report or an excerpt are not hidden. "Previous", "Next" and a position ("3 of 12") follow the inbox list as it was when the finding was opened (its filters, repos and order); a decision does not change them, and opening a finding from the inbox takes a new list | `reports/<repo>/<name>.md` read directly, never `meute show` (which marks the report read); `meute findings --all --json` for the state and the other facts | on open; report pages on press |
| Readiness: per-check status, pending vs ready, fail-closed wording | `meute readiness validate` JSON | 60 s |
| Roadmap: what Meute is delivering item by item, what waits for you, and the controls (see [Roadmap](#roadmap-controls-off-by-default)) | `meute roadmap status --json` | 10 s |
| Results: per tier-3 ticket, the stage, the review verdict, the reviewed commit, the branch, the draft PR and the checks snapshot (see [Results](#results-read-only)) | `meute results --json --limit 200` | 30 s |
| Health & run: healthy/unhealthy, lock holder, recent log lines, how many entries of the staged plan queue Meute has not attempted yet and the names (`repo/task`) of the first 20 readable ones, in file order, then "and N more". Attempted entries, whatever came of them, are counted separately: Meute keeps them in the file until all were attempted. When its record of them (`state/plan-complete`) cannot be read, attempted entries are counted and named with the rest (the first 20, then "and N more") and the card says so. It is what is staged, not what Meute runs next or when. The last 100 log lines are read: "Latest" shows the newest 20, "Not ok" every one of the 100 whose status is not `ok` (skipped runs and a missing or unknown status included), with the stage where Meute gives one. "By task" shows one line per repo and task among those 100: the status and time of its newest run that was not skipped, how many runs were ok, "not ok N times in a row" from two, and "N skipped"; skipped runs count in neither number and do not break a row, and a task with nothing else reads "only skipped runs". Failing tasks come first, the longest row first, then the others, newest first, ties by name; runs that name no repo are only counted, in a last line. It says nothing about whether a task is healthy or late, as the log does not say what was scheduled. A line above them says how many runs were looked at, and when older ones are not shown | `meute health`; files `state/lock-info`, `state/log`, `state/plan-queue.json`, `state/plan-complete` | 60 s / 10 s |

The last chip, **Settings**, embeds the same form and settings store as Settings > Plugins > Meute Fleet. Saving in either updates the same configuration. The action opt-ins default to off. The Command Center item **Meute Fleet: open settings** opens the plugin settings page, verified on Paseo 0.22.1. The Command Center item **Meute Fleet: open** opens the Fleet screen. Paseo does not tell the item whether Fleet is already on top, so choosing it there stacks a second Fleet screen; the covered one stops polling only while the plugin's sidebar item is mounted (not with a phone's drawer closed; Known limits 10). Checked on Paseo 0.22.1 (2026-12-24, in a browser) it opened Fleet from a workspace, Back returned there, and choosing it on Fleet opened Fleet again with a new `open` parameter. Neither item is listed on the New workspace page (`/new`).

Polling runs only while the section is mounted and the app is in the foreground, one loop per source (a Refresh
during a call queues one re-run), and backs off exponentially (cap 120 s) after failures. Every section shows
`as of HH:MM` (with the date if not today). Data is stale when a call failed (`Stale since HH:MM`, or `Unavailable`),
when the answer is older than 2x the poll period, or after a resume from background until the new answer arrives;
an open finding, which is not polled, is stale 5 minutes after its last answer (Reload reads it again);
stale data loses every success colour. Old data is dropped at the first failure that comes more than 5 minutes after the last success. Readiness fails closed: any
error reads `UNKNOWN: treat as NOT READY`, a stale READY reads `Last answer READY, not current: treat as NOT READY`,
a stale health answer reads `Last answer Healthy, not current: treat as unhealthy` (or `Unhealthy` / `Unknown` in the
same form), and ready with zero checks is never READY.

The Fleet RPCs cover findings, readiness, health, run status and results. Finding decisions and managed run controls are
separate opt-ins (below). The plugin keeps those actions distinct from the CLI commands used to read fleet state.

| RPC | What it does | Setting |
|---|---|---|
| `fleet.findings.list`, `fleet.finding.get` | read findings | none |
| `fleet.report.get` | read one page of the whole report a finding came from; a report without that finding is refused | none |
| `fleet.readiness.get`, `fleet.health.get`, `fleet.run.status` | read readiness, health, run status | none |
| `fleet.results.list` | read where each tier-3 ticket stands (read-only) | none |
| `fleet.roadmap.get` | read the roadmap Meute is delivering | none |
| `fleet.roadmap.act` | approve, retry, skip, restore or add an item, mark one delivered by a pull request, ask for a plan, start, pause or stop | `allowRoadmap` |
| `fleet.finding.decide` | dismiss or resolve one finding | `allowDecisions` |
| `fleet.finding.promote` | promote one finding to a Meute ticket | `allowPromote` |
| `fleet.managed.list` | list managed runs and the token's scopes | `allowManagedRuns` |
| `fleet.managed.budget` | the permanent weekly cap, any override, and this week's spend; whether the token may change it | `allowManagedRuns` |
| `fleet.managed.budget.set` | change the weekly cap (dollars or runs); needs Meute's separate `budget` token scope and a compare-and-set against the value last read | `allowManagedRuns` |
| `fleet.managed.repos` | the repo picker: what is in scope, off or not added, and how often each repo gets a run | `allowManagedRuns` |
| `fleet.managed.repos.set` | switch repos on or off and add new ones; needs Meute's separate `repos` token scope and a compare-and-set against the list last read | `allowManagedRuns` |
| `fleet.managed.review` | start one read-only report on one repo now; needs the `start` scope | `allowManagedRuns` |
| `fleet.managed.start`, `fleet.managed.stop`, `fleet.managed.reconcile` | start from a staged selection, stop one run, reconcile one unconfirmed run | `allowManagedRuns` |
| `fleet.permissions.fix` | preview, or apply, removing group/other write bits the safety check refuses (see Fix permissions) | none |

## Roadmap controls (off by default)

The **Roadmap** chip shows the list `meute roadmap` is working through: progress, the step running now, items that wait for
your approval, blocked items with the reason, draft pull requests ready for you to merge, and what comes next. It needs a
Meute that has `meute roadmap`. Reading it needs no setting.

Turn on "Allow roadmap controls" (`allowRoadmap`) in the settings to act on it. Each button runs one fixed `meute roadmap`
command (the `roadmap_*` rows of the allowlist below) that records what should happen and returns (**delivered by a PR** records a result):

- **Start** (with a confirmation), **Pause after this step**, **Stop now**. While nothing runs, **Cancel the request** takes back a
  plan or research run that has not started. It is the same `stop` command, so a roadmap that is finished but still switched on
  is stopped too, and the button says so.
- **Approve**, for one item or all: the command carries the revision that was on screen, so Meute refuses it if the text changed since.
- **Try again**, **Skip** and **Bring back** an item; **Add item**; **Propose items** from a repo's own roadmap, or
  **Research new features** for it on the web (one read-only run each; both only propose).
- **R-n was delivered by a PR…**, on a blocked, skipped or waiting-to-merge item that Meute lists as deliverable: for work that
  was merged by a pull request Meute cannot match to the item. Type the number or `https://github.com/...` address, then
  confirm: it cannot be undone. The plugin only notes the request (`meute roadmap deliver ... --later`), so it needs no GitHub
  login. Meute's roadmap driver then asks GitHub with its own `gh` login and records it only if that pull request is in the
  item's repo and merged into its base branch; it cannot tell whether it holds the item's work. It then deletes the item's local
  draft branch if that is still at the reviewed commit. The item says whether the check is still waiting or was refused, and why.
  Needs a Meute with `meute roadmap deliver --later` and an installed driver.
- **Wait for (optional)**, when you add an item: choose the items of the same repo, not skipped, that must be merged
  before Meute starts the new one. A delivered item is offered only while the Meute host has not pulled it. The form drops a chosen item once a poll shows it as pulled or skipped; until then it is
  still sent.

What this allows, and what it does not:

- With it on, anyone who can manage this daemon can have Meute build code item after item on the Claude and Codex
  subscriptions, within Meute's own hold, budget, quota and tier-3 limits. In a repo with `push: true` each reviewed item
  is pushed as a draft pull request. Meute never merges, and items that depend on another wait until a person has merged it.
- The plugin never runs an engine, `gh` or `git push`. The work is done by Meute's own systemd user service, installed once on
  the Meute host with `meute roadmap install`; without it, an action is recorded and nothing happens until a driver runs.
- To start work at once, and not within 10 minutes, Meute needs the user's systemd: set `XDG_RUNTIME_DIR` in the settings.
- An answer that was lost or timed out reads "Check the roadmap before you try again": an added item may already be there.

Tested with a stub Meute, against a real `meute roadmap` in a throwaway fleet, and in screen tests. Not run in a real Paseo.

## Repos

The **Repos** chip shows every repo as in scope, off (configured, resting) or not added, with how often each one gets a
run and what limits that. Switches only collect changes; a bar shows the pace before and after, and **Apply changes**
sends them together. **Fit** keeps the most recently active repos that get a run within 1, 2, 4 or 8 weeks. Paste
`owner/name` or a github.com URL to add, or review once, a repo that has no checkout: Meute keeps its own clone.
**Review** starts one report on the whole repo, not on a pull request, after a confirmation. If no clear reply arrives, look for a
new manual run in Health & run before you ask again: each confirmation is a new request, so a second one can be a second paid run.

It needs a Meute with the `repos` capability and **Allow managed runs**. The token's `read` scope shows the list, `repos`
changes it, and `start` runs a review. An older Meute is reported as needing an update.

## Results (read-only)

The **Results** chip lists, for each tier-3 ticket Meute's stage machine has taken on, where it stands: its stage
(`review`, `resolve`, `review-2`, `publish`, `done`), the review verdict (`approve`, `changes` or `reject`), the
reviewed commit (the first 12 characters), the branch, the draft pull request and the checks snapshot. It needs a Meute
that has `meute results` (Meute from `ec8a523`, which includes Meute #125); with an older Meute the command exits non-zero, and the
screen shows the runner's failure message followed by "This view needs a Meute with `meute results` (from ec8a523)" and shows nothing (any non-zero exit gets that hint).

- **Why the CLI and not the managed API.** Meute serves the same document at `GET /api/v1/managed/results`, but that route
  needs the managed run controls switched on, a connection file with a token, and the `read` scope. The CLI command is read-only and free
  (Meute reads `state/stages`, `state/prs` and `state/log`, and calls no model, `gh`, git or network), goes through the same
  runner allowlist as every other read, needs no token and no setting, and is what this plugin already uses for the inbox.
  So the view works with all three action settings off. One command, one fixed argv, no parameters: `results_list` is
  `meute results --json --limit 200` (200 is Meute's own maximum).
- **Filters.** Chips above the list, each with its count: "All", "In progress" (phase `in-flight`), "Blocked" (outcome
  `blocked`), "Draft PR" and "Approved, no PR"; a ticket may match several. When the answer holds two or more repos, a second
  row picks one ("All repos" by default; a ticket with no repo is listed only there), and the first row counts that repo. A
  line says "N of M tickets" ("N of M listed tickets" when the answer is cut or a ticket could not be read, and those
  warnings stay under every filter). No match reads "No ticket matches these filters." A chosen repo that leaves the answer
  behaves as "All repos". The order is Meute's, and the choice is held on screen only: nothing is stored or sent.
- **Read-only, no new switch.** No setting gates it, as with the findings list, and it writes nothing. A write
  elsewhere (dismiss, resolve, promote, managed controls) keeps its own setting. `tests/readonly-proof.test.ts` runs the RPC against a
  hashed tree like every other read.
- **The checks value is a snapshot, not live CI.** It is what Meute recorded when publish opened the draft PR (Meute
  refreshes it with `meute prs --refresh`). The screen says so above the list and beside every value
  ("pass (snapshot, not live)"). `none` also means no PR, no CI, or a value Meute did not recognise: it is never read as
  passing. A checks value other than `none` on a ticket with no PR is refused as unreadable.
- **Honest states.** No ticket yet: "No runs have reached review yet." A field Meute reports as `null` reads "not reported"
  (for a ticket at `review` or `review-2` the verdict says its commit has not been reviewed yet). A failed call keeps the last
  answer on screen marked stale (the usual freshness banner), with every colour dropped; with no answer at all it reads
  unavailable, never empty.
- **Meute's output is untrusted.** It is parsed with a bounded schema (at most 200 tickets, text cut at 200 characters, control and escape characters
  removed, host paths redacted). Each ticket is read on its own: a row with an unknown stage, verdict or checks value, a
  malformed commit, or a missing field is counted ("N ticket(s) could not be read: this list is incomplete") and never
  shown or guessed at. A document of another `schema` is refused. The draft PR is shown only when it is exactly
  `https://github.com/<owner>/<repo>/pull/<n>`, and then as selectable text, **not a tappable link** (this client never imports a link opener);
  anything else reads "not reported".
- **Polling.** Every 30 seconds while the section is mounted, with the same pause while another route covers the Fleet
  screen (#70 and #94; seen working on the 0.22.3 web UI, see Known limit 10), the same back-off and the same freshness banner as the other sections.
- **What was tested, and what was not.** Tested against fixtures of Meute `ec8a523`: Meute's own `tests/fixtures/results/` input files and documented
  output (copied to `tests/fixtures/meute-results/`), and the real `meute results --json` output on them (captured to
  `tests/fixtures/captured/results.json`). With `MEUTE_SOURCE_DIR` set to a Meute from `ec8a523` or later, `tests/results.test.ts` runs that real CLI through the plugin
  against those files and checks that nothing in the Meute root changed; with an older Meute (such as `baf73a6`, the CI pin before it moved to `ec8a523`) those tests are reported as skipped with that reason, and in CI (`CI=true`) a pinned Meute without `meute results` fails the run instead; CI now runs them. Screen tests use react-test-renderer. On Paseo 0.22.1, a live fleet displayed **No runs have reached review yet**.
  A populated live result, including its reviewed commit and draft PR, remains unverified. What a real run writes into `state/stages`, `state/prs` and `state/log` is taken
  from Meute's documentation and fixtures. Whether the verdict, reviewed commit and PR match what Meute really did on GitHub is not checked: the plugin
  shows what Meute's files say.

## Fix permissions

When a call is refused with `Unsafe configuration: ...` because the Meute binary, MEUTE_ROOT or an entry of the code
tree is writable by group or others, and the refusing entry is owned by the daemon user, the error carries
`fixable: true` and the status banner of every section, except Needs you, offers **Fix permissions…** (an error under "Read the whole report" or after another button is only text). It opens a preview, and nothing changes until
you press **Apply**. The preview lists the changes (path relative to MEUTE_ROOT, old mode to new mode; the first 8, then a
count) and what it cannot fix, with the reason, so you know what to do by hand on the host.

- **Only write bits are removed**: `mode & ~0o022`, every other mode bit (execute, setuid, setgid, sticky) is kept. Nothing is ever added. One caveat: Linux itself may drop setgid on a chmod made by an owner who is not in the file's group, which is the kernel's rule, not this plugin's.
- **Only** regular files and directories **owned by the daemon user**, inside the configured MEUTE_ROOT (MEUTE_ROOT itself,
  `bin/meute` and the entries `checkCodeTree` refuses for that reason). The same skip lists (`state/`, `reports/`,
  `.worktrees/`, `.git/{objects,refs,logs}`) and the same 20 000-entry cap apply, and past the cap nothing is changed.
- **Never touched, only reported**: symlinks and special files (never opened), entries owned by another user or by root,
  regular files with more than one hard link (`multiple_links`: the inode is shared with a path that may be outside the
  tree, so a change would reach it; checked on the scan and again on the open descriptor), files the owner cannot read
  and directories the owner cannot read and search (`not_openable`), directories above MEUTE_ROOT, PATH directories. An
  entry that is only reported still makes the plain refusal fail, so a refusal about such an entry is **not** marked
  `fixable` and the button is not offered for it; after an apply that left such an entry, the screen shows it with the
  reason and does not say "Fixed". The client sends only `preview` or `apply`, never a path: every call scans
  the tree again on the host.
- Each change goes through a descriptor opened one component at a time with `O_NOFOLLOW` from MEUTE_ROOT; the descriptor's
  device and inode must be the ones the scan saw and it must still be owned by the daemon user, or the entry is skipped and
  reported as `changed_during_fix`. The same path preconditions as for every call apply (`<MEUTE_ROOT>/bin/meute`, clean
  absolute paths, no symlink in MEUTE_ROOT or the binary's path). The action works only on the currently saved settings
  (the handler reads them on every call and derives MEUTE_ROOT from them; nothing from the call selects a path), so
  "MEUTE_ROOT is not the configured root" cannot occur and needs no separate refusal. Calls run one at a time and are
  idempotent. At most one call runs and one waits: a further call is refused as busy (`unavailable`), not queued. One call
  has a 60 second budget: past it during the scan nothing was changed (`timeout`); past it during an apply no further
  entry is touched and each is listed as `time_budget`.
- **Linux only** (`/proc/self/fd`): without it the action says so in one message (`unavailable`) instead of failing entry
  by entry. As root it refuses (see the threat model above).
- The apply scans again, so the number it changed can differ from the preview's; the screen says so, and the confirmation
  "Permissions fixed: N changed" stays on screen after the refresh until you dismiss it.
- After an apply the host re-runs the executable check and returns its result; the screen says "Fixed" only when that
  check passes, otherwise it shows what is still refused.
- Not behind a setting, deliberately: it is wanted exactly when the refusal appears, only removes access, and any client with
  `daemon.manage` can already install plugins. Not verified: entries owned by root (the tests cannot create them; they are
  treated as other-owned by code reading and by the uid-shifted tests), and the screen in a real Paseo.

## Managed run controls (off by default)

**This needs a Meute build that has the managed API. It is in Meute's main branch from `1efd82c` (Meute pull request
#94), and the Meute commit this plugin's tests run against, `ec8a523`, includes it.** On an older Meute the section reports that managed controls are not available. What was observed: the plugin's real-Meute tests passed at `baf73a6` (and again at `ec8a523` after the pin moved, which did not re-run any of the observations below); the managed API was read only through its session and run-list calls, with a read-only token, on one real host running Meute `7c49d37`; the weekly-budget read (read token, nothing changed) answered on the live host running `8b676fa` with fields the plugin's schema accepts, and in a throwaway container at `8b676fa` the plugin's `readBudget` and `setBudget` were run against a real Meute (read and set, a stale `expect` refused, a read-only token refused, no `repos.local.yaml` reported as unwritable; the same container also ran a short start, stop and reconcile smoke again, by direct socket calls, not through this plugin's code), which also showed that Meute does not gate a budget change on `state/fleet-writes.enabled`: with that file removed a set still went through. Not exercised: the plugin's RPC and UI layers against that Meute, a real `claude`, and a cap blocking a start; an earlier real-systemd container check covered Meute `8932353`. Start, stop and reconcile were run against a real Meute at `7c49d37` in a throwaway systemd container, by direct calls to its socket with a stub in place of the agent: not through this plugin's code and never on the live fleet. In that run a start while another run was still running was accepted and then ended `finished` with exit code 11 (the fleet lock) instead of being refused; in the same run, the `fleet-held` refusal was seen only for an unconfirmed stop, never for a run that was still running. Since Meute #102 (in `592efcf`) a start while a managed run is launching or running is refused with 409 `run-active`; that was seen in a throwaway container on #102's branch commits, by direct calls, not through this plugin and not on the live fleet, and the plugin's own tests only map the code against a fake Meute.

Turn on "Allow managed run controls" in the settings. The setting is checked on every call, the list included. While
it is off the four managed RPCs answer `disabled` before anything else happens: the connection file with the token is
not read, the socket is not opened, and **Health & run shows nothing about managed runs**. Turning it on means that
anyone who can manage this daemon, and every plugin or device sharing it, can start, stop and reconcile runs that
spend the Claude subscription, with the scopes of the configured Meute token. This is a wider exposure than dismiss
and resolve, and it is meant for the dedicated-user layout in the threat model. Each action is additionally limited by
the scopes Meute reports for the token: `start`, `stop` and `reconcile` are independent, and the screen offers only what
the token has.

In **Health & run**, you can see manual and scheduled managed runs. Start takes a staged selection ID. Stop
targets the run shown in the confirmation, and the view distinguishes a request (202, "Stop requested") from a verified stop
(200, stopped with proof). A launching run that was never admitted is closed directly as stopped, with `admission-closed`
evidence and no hold.
The plugin asks for at most 50 runs (`?limit=50`). Active, stopping, unconfirmed and held runs are always listed first,
and when Meute says the list was cut off the screen says "Showing the N most recent runs". Rows are read one by one:
a run in a phase this plugin does not know is shown as "Unknown state" with no actions, and a row that cannot be
read is counted ("N runs from Meute could not be read") without hiding the others. A Meute without `truncated` or
`api_version` in its answers works too; an `api_version` above 1 is refused. When an unconfirmed stop holds
the fleet, a credential with the separate `reconcile` scope can ask Meute to verify that the run drained.
Reconciliation releases the hold only after Meute verifies the evidence, and the plugin accepts the result only if it
carries a well-formed reconciliation receipt. The original stop remains unconfirmed in run history.

**After a user-manager restart** (a graceful `systemctl restart`; a killed manager is below). A dead run can read `running` for a while only when the Meute listener survives the
restart of the systemd user manager (for example a system service with `User=`): the window then ends at the listener's
next recovery tick, which comes every 30 seconds (8.5 s and 21 s were seen in two runs). A stop sent in it is recorded as pending (202, "Stop requested"), and
about 21 seconds after the restart in the one run observed it became `unconfirmed` with the fleet held and the reason
"manager evidence unavailable (DBusException)" (a different reason from the user-unit case, "service exited without a
runner outcome"; the cause was not isolated). When the listener is itself a user unit it dies with the manager and
comes back in under a second, its startup recovery marks the dead run `unconfirmed` with the fleet held in under one
second, no poll saw `running`, and a stop returns 200 on that already unconfirmed run. With the listener as a user unit, a new start
was refused (409 `fleet-held`) while the fleet was held, a reconcile (200, `cgroup-drained`) released the hold, and an
earlier verified stop receipt replayed byte for byte; those are raw HTTP results. With the listener outside the manager
only the plugin's own view of the same steps was recorded (the replay matched apart from its own `observedAt`). The hold
was watched for seconds, so "only a reconcile releases it" rests on short observation. Observed on 2026-12-16 in one throwaway rootless-podman container
(Ubuntu 24.04, systemd 255) with Meute `baf73a6`, this plugin's managed code at `d9ba834` called directly, a stub
workload, and only a graceful `systemctl restart user@UID.service`.

**Plugin-driven runs and a killed user manager (2026-12-22).** In one throwaway rootless-podman container (Ubuntu 24.04.5,
systemd 255, Paseo 0.21.1, plugin `8547f57`, Meute `ec8a523`, a stub `claude`), the plugin's `fleet.managed.*` RPCs were
called through a real daemon; no screen was opened.

- Start (running in about 1.5 s), a second start (refused, run active), stop (verified `stopped`, no unit or process
  left), reconcile after a killed run unit, and stopping a scheduled run started by hand all worked.
- With `kill -9` of the user manager and the daemon and listener as user units (the INSTALL layout, one run), both died
  with it, so the plugin was unreachable. After a login restarted the manager, the first answer (about 19 s later) was
  already `unconfirmed` and held; reconcile reopened admission.
- With the daemon and listener outside the manager (two runs), the dead run kept reading `running`, with stop offered and
  no hold, for as long as the manager was down (81 s in one run, where it turned `unconfirmed` 108 s after the kill). **The 30 second window above does not
  apply here**, and nothing restarted the manager by itself. It read `unconfirmed` 20 s and 27 s after the manager was
  started again. A stop sent meanwhile stayed `stopping` with a hold. A reconcile of a run that is still `stopping` is
  refused; the plugin's text for that then ("not awaiting reconciliation any more") was wrong there, and #94 reworded it
  (tested in unit tests, not re-run against a stopping run).
- Tokens with scopes `stop` and `read,stop` were refused start and reconcile by Meute (HTTP 403) and could stop a live
  run. With `stop` alone the plugin cannot list runs, so the screen has nothing to stop: use `read,stop`.
- `meute-managed-recover.timer` fired every 15 seconds (Meute's `docs/managed-api.md` says 15 minutes) and, with the
  listener disabled, marked the dead run `unconfirmed` once the manager was back. It does not reopen admission: a start
  stayed refused until a reconcile.

Not covered: the screens for these actions, a phone, a real `claude` or `codex`, a live fleet or a real systemd host.

Start the Paseo API in the matching Meute installation with `meute web --paseo-managed-credentials FILE`.
It listens on the private Unix socket at `<MEUTE_ROOT>/state/managed-api/meute.sock` as the Paseo daemon
user. Give the plugin a dedicated Meute operator token with `read` and only the action scopes it needs.
Save a JSON object with a `token` field under `<MEUTE_ROOT>/state/paseo-managed.json`. The file must be owned
by the daemon user, have mode `0600`, and have no symbolic or hard links. Removing the file disables access.
Use different credentials if you also serve the Meute browser interface. The raw plugin token stays on the backend.
Meute attributes actions to that token's operator. Clients allowed to call this plugin's RPCs share that
identity and its scopes. The browser startup token and the plugin's finding decision setting are independent
of these controls.

Meute's refusals are shown in plain words, never as the server's own text: starting runs disabled in Meute (it gates only start; stop and reconcile may still work), a credential or
scope Meute refuses, the fleet held by an unconfirmed stop (reconcile it first), a request key reused for another
target, a selection already started, changed or expired, a selection that needs a container, a run that no longer
needs reconciliation, and evidence Meute cannot verify. A timeout or a 503 reads "try again"; that
is safe because every action carries a request key.

**Request keys.** The key is `paseo-` plus the SHA-256 of the operation and the target, the same for every attempt.
Meute binds a key, per operator and operation, to one target and answers a repeat with the run's current state
without acting twice. A refusal (evidence unavailable, run not unconfirmed) is raised before Meute stores the key, so
trying a refused reconcile again later is a fresh attempt and not a replayed failure. A stop that was recorded and is
still pending is re-driven by a repeat. Start is single use per selection. So a second click never needs a new key.

## Dismiss and resolve (off by default)

Turn on "Allow dismiss and resolve" in the settings. An undecided finding then offers both, one finding at a time,
with a confirmation step. Dismiss takes one of Meute's reasons and an optional note; resolve takes a note, a pull
request URL, or both. Notes are one line of at most 500 characters.

- **Meute has no undo command**, and a dismissal also hides later repeats of the same finding.
- **Anyone with `daemon.manage` on this daemon can decide**, and can turn the setting on: it prevents accidents, not
  misuse. Meute records the operator as `paseo-plugin`, not a person.
- It needs a Meute that gives each finding a `revision` (the tested commit does). A decision made on an out-of-date
  revision is refused. After a lost or unclear answer, "Try again" sends the same request key, so Meute does not
  record it twice. If you choose "Close and reload" instead of "Try again", check the finding's state before deciding again.
- Meute writes `state/reports`, its lock file and a receipt under `state/receipts/decisions/`, and there deletes
  expired receipts and stale temporary files. The plugin still opens no file for writing itself. The read-only proof
  covers the reads only; `tests/decide.test.ts` checks which files in the Meute root a decision changes.
- When Meute refuses a decision, its own explanation is shown, with paths redacted.
- Leaving the finding while a decision is unanswered drops its request key. Reload and check the finding's state
  before deciding again. "Previous" and "Next" are therefore not offered while a decision or promotion is being sent or
  its answer is "try again" or unclear; "Back to inbox" and the section buttons still are. A form that was not sent is discarded when you move on.

## Promote a finding to a ticket (off by default)

Turn on "Allow promoting findings to tickets" (`allowPromote`) in the settings. A finding that is `new`, and that Meute has not settled another way, then offers
"Promote to ticket…" on its screen, with a confirmation that says what follows. Promoting runs `meute promote <report> -f
<n>`: Meute writes a specced ticket to `state/tickets.yaml` and marks the finding `actioned` ("promoted -> SA-1").
Meute's own weekly run may later draft a fix on a local branch `meute/<task>-<date>`, using the Claude subscription;
at the tested commit Meute pushes only for a repo set up for it in its manifest: `push: true` and `review: true` on that `repos:` entry,
`runtime: host`, a `repo:` of the form owner/name, a usable `default_branch` (the pull request's base), a `tiers.tier3-review` section in the manifest (without it the manifest is refused when a repo sets `review: true`), and a publish token file: a regular file (not a symlink) at `~/.config/meute/publish-token` (or where `MEUTE_PUBLISH_TOKEN_FILE` points; `XDG_CONFIG_HOME` moves the default), owned by the user, with no group or other permission bits (for example mode 600), holding one line of 20 to 255 characters of letters, digits, `_` or `-`. These are necessary conditions, not a full checklist. Also needed: a tier-3 build task wired for the repo (the `review: true` marker is attached only to a task with `requires_specced_ticket` on a tier that writes code), a reviewing engine that works (the review runs on the other engine, claude or codex), a recorded base commit that exists in the repository, a branch under the `meute/` prefix (`policy.branch_prefix`, `meute` by default), and room under the tier-3 in-flight cap (`policy.tier3_max_in_flight`, 3 by default). Even then it pushes
only after its own review approves the reviewed commit with cited test evidence, and only if the branch is still at that commit: it pushes the branch
as a draft pull request and never merges (`lib/manifest.py` push, review and `checked_review_optin`, `bin/run.sh` approve, `lib/stage_run.sh` `publish_token_read` and
`stage_publish`, `lib/publish.sh`, all at `ec8a523`). With the defaults nothing is pushed. The plugin itself never pushes; Meute can, per repo. The plugin does not run that
draft or start it; the [Results](#results-read-only) view only reads what Meute records about it (populated results verified on fixtures only).

- **Meute's promote has no `--request-key`, no `--expected-revision` and no `--json`** and answers on stderr. At `baf73a6`
  it was not idempotent: running it twice made two tickets (tried then: SA-1 and SA-2, same title). From Meute #120, in
  `ec8a523`, `cmd_promote` in `bin/meute` checks, after it has taken the state lock, whether the finding is already marked
  `promoted -> <ticket>`; if so it prints `finding N of ID is already promoted to T; nothing written` and exits 0 with no ticket
  line, so a repeat writes nothing. That reply is not in the plugin's table, so it reads as "indeterminate"; in practice the plugin's own check
  answers "stale" first, and `tests/promote.test.ts` reaches Meute's check directly. The plugin does
  not invent a flag. Its own guards, in order: the setting is checked first; the revision the operator was looking at
  must still be the finding's revision and the finding must still be `new` (else the answer is "stale" and nothing is
  spawned; the revision changes once a promote succeeds, so it is the idempotency token and a second send of the same
  request reads as stale); one promote per finding at a time in the daemon; the `-t/--title` option is never sent.
- **"Recorded" needs Meute's ticket line and a re-read.** After exit 0 the plugin lists the findings again and requires
  the finding to be `actioned` with a changed revision. Anything else, including exit 0 with no ticket line, is
  "indeterminate". Meute's exit 1 is ambiguous (a refusal, or a failure after the ticket was written), so exit 1 is never
  read as "nothing written" unless its message is one of Meute's own refusals made before any write: a run holds the lock
  (the answer is "try again", the only one that offers it), a GitHub triage report, the in-flight cap, no such finding or
  report, or a ticket that could not be written (the repo may not be enrolled). The messages are matched against a fixed
  table pinned to `ec8a523` (the wording was the same at `baf73a6`); an unknown message is "indeterminate". Meute's text is never shown, only the plugin's own.
- **"Indeterminate" has no retry button**: a blind retry could make a second ticket (Meute at `ec8a523` refuses a finding it has marked promoted, but that check was not shown to cover a write whose marking failed). The text says to check
  `state/tickets.yaml` on the Meute host. A timeout or a lost reply reads the same way.
- If no task in the repo consumes tickets, Meute warns that the ticket will "sit unpicked"; the plugin says so.
- **Known limit: a second writer, narrower since Meute #120.** The plugin's check and Meute's own lock are not one step, and
  Meute's promote still has no `--request-key` or `--expected-revision`. At `baf73a6` someone using `meute web` or the CLI at the
  same moment could create a duplicate ticket. At `ec8a523` every promote through `bin/meute promote` (the CLI, and `lib/inbox.py`, which says it calls it) checks the finding's
  `promoted -> ` mark under the same lock a run holds, so a second promote of the same finding waits for it (up to 10 s, then "try again") and then writes nothing. That is from reading the code (`cmd_promote` takes the lock, with `flock -w 10`, before it checks the mark or writes); a concurrent second writer was not exercised, only a sequential repeat and a lock held by another process.
  What is left is a failure after the ticket is written and before the finding is marked, which that check cannot see; it was not exercised (see
  [docs/proposals/promote.md](docs/proposals/promote.md), which describes `baf73a6`).
- Meute writes `state/tickets.yaml`, `state/reports` and their lock files; `tests/promote.test.ts` checks which files in the
  Meute root a promotion changes, against a real copy of Meute. Not run in a real Paseo.

## Allowlisted meute commands (the complete list, `server/runner.ts`)

| id | argv (exec'd directly, no shell) | accepted exit codes |
|---|---|---|
| `findings_list` | `meute findings --all --json` | 0 |
| `results_list` | `meute results --json --limit 200` | 0 |
| `health` | `meute health` | 0, 1 |
| `readiness_validate` | `meute readiness validate <record> --owner-policy <policy>` | 0, 1, 2 |
| `decide_dismiss` | `meute dismiss <report> -f <n> -r <reason> --request-key <key> --expected-revision <rev> --operator paseo-plugin [-m <note>]` | 0, 2, 3, 4, 5, 70, 75 |
| `decide_resolve` | `meute resolve <report> -f <n> --request-key <key> --expected-revision <rev> --operator paseo-plugin [-m <note>] [--pr <url>]` | 0, 2, 3, 4, 5, 70, 75 |
| `promote_ticket` | `meute promote <report> -f <n>` (never `-t`) | 0, 1 |
| `roadmap_status` | `meute roadmap status --json` | 0 |
| `roadmap_start` | `meute roadmap start --json` | 0, 2, 3, 4 |
| `roadmap_pause` | `meute roadmap pause --json` | 0, 2, 3, 4 |
| `roadmap_stop` | `meute roadmap stop --json` | 0, 2, 3, 4 |
| `roadmap_approve` | `meute roadmap approve <item> --expect <rev> --json` | 0, 2, 3, 4 |
| `roadmap_approve_all` | `meute roadmap approve --all --expect <rev> --json` | 0, 2, 3, 4 |
| `roadmap_retry` | `meute roadmap retry <item> --json` | 0, 2, 3, 4 |
| `roadmap_skip` | `meute roadmap skip <item> --json` | 0, 2, 3, 4 |
| `roadmap_restore` | `meute roadmap restore <item> --json` | 0, 2, 3, 4 |
| `roadmap_deliver` | `meute roadmap deliver <item> --pr <pr> --later --json` | 0, 2, 3, 4 |
| `roadmap_plan` | `meute roadmap plan <repo> --json` | 0, 2, 3, 4 |
| `roadmap_discover` | `meute roadmap discover <repo> --json` | 0, 2, 3, 4 |
| `roadmap_add` | `meute roadmap add <repo> --title <title> --spec <spec> --json [--after <items>]` | 0, 2, 3, 4 |

`<record>` and `<policy>` come from the plugin settings (which any `daemon.manage` client can write, see the threat
model), never from RPC input, and must pass a strict absolute-path validator. The values of the two `decide_` commands
and of `promote_ticket` and the `roadmap_` actions do come from RPC input; each passes its own validator (`shared/decisions.ts`, `shared/roadmap.ts`) and is one argument, with no shell. They
are refused unless their setting is on. Everything else (show, `findings verify`, `branches --prune`, claim, run, drain,
plan/enqueue, pause/policy, install-timers, doctor, image, discover, evidence export, status, reports, tui/web) is
unreachable; `tests/runner.test.ts` enumerates them.

`results_list` is read-only and takes no parameters. Files read (`server/safefs.ts`), all under MEUTE_ROOT: `reports/<repo>/<name>.md`, `state/lock-info`, `state/log`
(last bytes only), `state/plan-queue.json`, `state/plan-complete`.

## Safety design

- One module, `server/runner.ts`, may spawn processes (`tests/structure.test.ts` greps for it). `spawn` with
  `shell: false`, a frozen allowlist looked up with `Object.hasOwn`, params checked against a strict validator.
- **Enforced before every spawn** (not only when settings are saved; `server/config.ts`, `server/tree.ts`,
  `server/session.ts`). A failure reads `Unsafe configuration: ...` and no child is started.
  - `meutePath` is exactly `<MEUTE_ROOT>/bin/meute` with no symlink in any component: a regular executable owned by
    the daemon user or root and not group/other writable.
  - MEUTE_ROOT itself gets the same rule as every entry of the tree: owned by the daemon user or root and not
    group/other writable, and the sticky bit is no exemption for it (another uid could otherwise add top-level names
    such as `state/` or `repos.local.yaml`).
  - Every directory above MEUTE_ROOT, up to `/`, is owned by the daemon user or root. The sticky bit exempts a
    directory above MEUTE_ROOT only from the not-group/other-writable rule, never from the owner check (the owner of
    a sticky directory can still replace its entries).
  - The whole Meute code tree is walked: every entry under MEUTE_ROOT (`bin/`, `lib/` including `__pycache__`,
    `tasks/`, `repos.yaml`, `.git/config` and hooks, everything else) must be a regular file or a directory (no
    symlink, FIFO, socket or device), owned by the daemon user or root, and not group/other writable. Not walked:
    `state/`, `reports/`, `.worktrees/` at the top (data meute writes) and `.git/objects`, `.git/refs`, `.git/logs`
    (git data; no allowlisted command runs git in MEUTE_ROOT). More than 20 000 entries fails closed.
    Every entry is `lstat`ed on every call (a mode change shows only in that file's ctime); only directory
    listings are cached, by (path, inode, mtime, ctime, size). About 5 ms on meute's own tree. A refusal names the
    entry relative to MEUTE_ROOT (for example `... writable by group or others: lib/health.sh`, sanitized), never
    a host path; directories above MEUTE_ROOT are not named.
  - Each configured PATH directory is a real directory (no symlink) owned by the daemon user or root, not
    group/other writable, with a directory chain that passes the ancestor rule.
- Child environment is built from nothing: `PATH` (default `/usr/local/bin:/usr/bin:/bin`), `USER`,
  `LC_ALL=C.UTF-8`, `MEUTE_ROOT`, and:
  - `HOME` is always a **private, empty directory** the plugin makes with `mkdtemp` in the daemon's temp dir:
    owned by the daemon user, mode 0700, re-verified (and replaced if changed or non-empty) before every spawn.
    The daemon's calls share it while it stays intact. A replaced HOME is removed once no child the plugin
    started uses it (recursively only while it is still a 0700 directory of the daemon user, otherwise only if
    empty), and whatever is left when the daemon process exits. A HOME that fails the checks right after `mkdtemp`
    is removed at once, and the call fails with
    `No private HOME could be made for Meute: the daemon's temp dir (TMPDIR, default /tmp) or a directory above it
    is owned by another user or open to others; set TMPDIR for the daemon to a private directory`.
    HOME is not configurable: meute runs `python3` without `-I` and runs git, which load code from HOME (user
    site-packages `.pth` files, `~/.gitconfig`). `XDG_CONFIG_HOME`, `XDG_DATA_HOME` and `XDG_CACHE_HOME` point
    inside it. meute's health reads HOME only for the install time of `meute-daily.timer` and, when the manifest
    configures a scan, of `meute-scan.timer`, falling back to the time `install-timers` wrote to `state/timers-armed`
    (`_health_armed` in `lib/health.sh`, at `ec8a523`; unchanged since `baf73a6`).
  - `PYTHONNOUSERSITE=1`, `PYTHONDONTWRITEBYTECODE=1`, `GIT_CONFIG_GLOBAL=/dev/null`, `GIT_CONFIG_NOSYSTEM=1`
    (readiness strips `GIT_*` for its own git calls, so there the private HOME is what keeps a user gitconfig out).
  - `XDG_RUNTIME_DIR` only while, at that call, it is a directory owned by the daemon user with no group/other
    bits, holding a `bus` socket owned by the daemon user that accepts a connection within 1 s. Otherwise it is
    left out.
  - No daemon variable reaches the child (canary test with 18 variables).
- cwd is MEUTE_ROOT. Timeout 15 s (clamped to 20 s): SIGTERM to the process group, SIGKILL after 2 s, and the call
  settles at timeout + grace + 0.5 s at the latest even if a descendant that left the group holds the pipes (which are
  then destroyed). A leader that exits while a descendant keeps its output open is an error after 2 s, never a clean
  answer. No bare-pid signal is sent after the leader exited. stdout and stderr are capped at 2 MiB each; exceeding it
  kills the group and returns `truncated`. Identical concurrent calls (same argv, PATH, XDG_RUNTIME_DIR setting and timeout) share one child; at
  most 4 children run at once, further calls are refused as `unavailable`.
- Failures become `{ok:false, error:{code,message}}` envelopes. Messages are fixed strings; text that comes from
  meute (a refused decision's explanation, a finding's location, health lines, readiness `detail`/`scope`, lock-info, log fields, plan queue names) is ANSI/control/bidi-stripped, has
  invisible format characters removed and has
  absolute paths replaced by `<path>` (configured paths are replaced whole, spaces included). Another path written directly
  after an unaccented letter, a digit, `_`, `.`, `-` or `<` is not recognised (a location has its own rule, see the Inbox row above), also when an invisible character or a colour code stood between them: that
  cannot be told from a relative path (`src/app.ts`).
- Reads walk the path one component at a time from a descriptor of the root (`/proc/self/fd/<dir>/<name>`, each
  opened with `O_NOFOLLOW`), so no symlink is followed below the root even if a directory is swapped during the
  walk; the opened file must then resolve to exactly the expected path, and `fstat` must show a regular file with one
  hard link within the cap (reports 4 MiB, queue and its marks 1 MiB each, lock-info 4 KiB, log tail 64 KiB default and 256 KiB max).
  FIFOs and devices are refused without blocking; a dangling link is `unsafe_path`. Reports must be valid UTF-8, like
  meute requires.
- Finding numbering reproduces meute's Python regex exactly (`^` only after `\n`, Python's `\s`, `.` as `[^\n]`),
  checked by a differential test against meute's own `lib/report.py`.
- Every external payload is parsed with zod. Unknown fields are tolerated, malformed input is a structured error.
- Health is healthy only for exit 0 with byte-empty stdout and stderr **and** the runner's report that this very
  child was given XDG_RUNTIME_DIR (the check above, including the connect, made right before its spawn; health
  makes no bus probe of its own). Otherwise it is `unknown` (never green): without the user bus
  `systemctl --user` fails and meute prints nothing, which looks exactly like a healthy fleet, and a leftover `bus`
  socket of a dead user manager is refused by the connect.

## Configure

Settings, Meute Fleet (host scope). Nothing is searched for, and every path is empty until you enter it (the defaults are the three action switches, all off).

- `MEUTE_ROOT`: absolute path of the Meute checkout. `meute binary`: must be exactly `<MEUTE_ROOT>/bin/meute`
  (meute derives its root from its own location, so the CLI and the file reads cannot diverge). The checkout and
  every directory above it must pass the checks above: owned by the daemon user (or root) and not group/other
  writable (above MEUTE_ROOT, a sticky directory such as `/tmp` may be world-writable).
- Readiness record and owner policy JSON paths (optional; without them readiness says `NOT CONFIGURED`).
- "Allow dismiss and resolve" (`allowDecisions`): off by default; see
  [Dismiss and resolve](#dismiss-and-resolve-off-by-default).
- "Allow promoting findings to tickets" (`allowPromote`): off by default; see
  [Promote a finding to a ticket](#promote-a-finding-to-a-ticket-off-by-default).
- Optional PATH and XDG_RUNTIME_DIR for meute. `meute health` calls `systemctl --user`, which needs the daemon
  user's own runtime dir (for example `/run/user/<uid>`, with `loginctl enable-linger` for a user without a login
  session). Without it health reads `unknown`. There is no HOME setting (see above); a stored `homeDir` from an
  older version is ignored.

## Develop and test

```
npm install
npm run typecheck      # tsc --noEmit
npm run lint           # eslint
npm test               # vitest: runner, safefs, parsers, service, read-only proof, structure, view-model, hook, screens
MEUTE_SOURCE_DIR=/path/to/meute npm test   # also runs the real-meute tests (copied checkout)
python3 scripts/mutation-check.py   # mutants of the guards, each run against the full suite in a throwaway copy
```

`tests/fixtures/captured/` holds real Meute output: `findings --all --json` (captured at bda9141, re-captured at 592efcf and again at baf73a6 from the fixture root, byte-identical both times); `readiness validate`
ready/pending/invalid and `health` from 2840bdb, not recaptured (the readiness and health files did not change between bda9141 and c75bb4a; files health sources changed only in functions it does not call, and `meute health` gave the same output at both commits on the fixture root; no health or readiness file changed between c75bb4a and 7c49d37, but `meute health` was not re-run at 7c49d37; between 7c49d37 and 8b676fa neither `lib/readiness.py` nor `lib/health.sh` changed, but `lib/manifest.py`, which both load, gained the budget show and set commands and now imports `lib/budget.py`; the readiness and health fixtures were not recaptured or re-run at 8b676fa, so that dependency is untested here; between 8b676fa and 592efcf `lib/doctor.sh` and `lib/managed_runs.py` changed and neither `lib/health.sh` nor `lib/readiness.py` did; between 592efcf and baf73a6 `lib/health.sh` did change, and the health and readiness fixtures were not recaptured, so only the plugin's tests against that Meute cover them; at `ec8a523` they were not recaptured either, and the plugin's tests against that Meute passed). `tests/fixtures/meute-root/` is a Meute layout (reports plus state) that tests copy to
a temp dir, run every read RPC against, and hash (path, mode, size, mtime in ns, content, link count) before and after. The
proof also hashes ctime and inode (so xattr, chmod round trips and restored-mtime rewrites show), the root's parent
and a sibling directory, flags top-level entries added to the temp dirs (`os.tmpdir()` and `/tmp`) and any file in
the child's private HOME, and waits until no process carrying that MEUTE_ROOT is left before hashing. Test sandboxes
live in `<repo>/.test-tmp/root` (override the parent with `FLEET_TEST_TMPDIR`; never `/tmp`, because the ancestor
rule refuses a `/tmp` owned by an unmapped uid, as rootless user namespaces show it).

Test HOME safety has one chokepoint: `vitest.config.ts` points `HOME`, `XDG_{CONFIG,DATA,CACHE,STATE}_HOME`,
`XDG_RUNTIME_DIR` and `TMPDIR` at 0700 directories under that root; `tests/global-setup.ts` and every worker refuse
to start unless HOME really (by realpath) lies under it and is not your home; `tests/fs-guard.ts` makes
chmod/chown/rm/rmdir/rename/unlink (sync, callback and promises) throw for any real path outside the root. A test
that must touch one outside path calls `allowOutsideTestRoot(path)` from `tests/helpers.ts` and releases it after.
Child processes (the bash stubs) are not covered by the wrapper. `scripts/mutation-check.py` keeps its own dirs
under `FLEET_TEST_TMPDIR` and gives each mutant a throwaway HOME outside the test root. The real-meute
tests run only when `MEUTE_SOURCE_DIR` is set (no default); otherwise they are reported as skipped with the reason,
and a set but unusable value fails.

CI (`.github/workflows/ci.yml`) runs typecheck, lint and tests, with the real-meute tests against meute ec8a523 (`MEUTE_SOURCE_DIR`)
and the real roadmap test against meute 74df6bb (`MEUTE_ROADMAP_DIR`), because the pin has no `meute roadmap`.
The mutation check runs separately in `.github/workflows/mutation.yml` (manual, nightly, and on pull requests that touch code, tests, the manifests, README, OVERVIEW, the mutation scripts or the workflow itself; the list is in the workflow), in 10 shards via `--shard i/n`. The managed tests bind a real Unix socket, whose path is limited to about
107 bytes, so CI sets `FLEET_TEST_TMPDIR` to a short directory, and so should you when the checkout path is long. The
mutation check needs the same: set it to a short directory such as `~/m`. The check runs the unmutated suite first and stops if
that fails. A mutant counts as killed when a completed run reports a failed test. Crashes, timeouts,
and suite setup failures are inconclusive and make the command exit nonzero. One exception: the mutant that stops
`vitest.config.ts` setting `HOME` is killed when the only unhandled error is `tests/global-setup.ts` refusing that HOME
before any test module runs. Run the tests with
`umask 022`. The plugin and meute checkouts, and the
directories above them, must not be group-writable; otherwise tests fail.

## Load into a LOCAL dev Paseo

`scripts/load-test.sh` installs Paseo 0.21.1 (or `PASEO_VERSION`) into a new directory under `$HOME`, starts a separate daemon on
`127.0.0.1:16767` (`LOAD_TEST_PORT`) with its own HOME and the relay off, installs this checkout's committed HEAD,
prints the plugin's state and logs, and removes its directory when you press Enter (`KEEP=1` keeps it; browser
site data stays). It needs git, Node 22.16 or newer with npm, `setsid` (util-linux), and access to the npm registry and GitHub. It is not a sandbox: plugins
and npm install scripts run as your user, and the test daemon has no password while it is up. Paseo 0.19 and later build in tunnel features (not re-checked on 0.20 or 0.21), so whoever can control
that daemon could also expose it to the internet.

Tried on 2026-12-04, against the fixture data:

- 0.19.1: the plugin loaded and the owner checked the Fleet screen in a browser. Settings were saved, the inbox
  listed findings, a finding showed its report text, readiness (no record configured) read `NOT CONFIGURED`, and
  health and run status showed `Unhealthy` (the fixture log is old), the lock, the queue size and log lines.
- 0.19.3 (2026-12-07, with the SDK at 0.19.3): the plugin loaded, the inbox listed the fixture findings, a finding
  showed its report text, one finding was dismissed through the form (`Recorded.`, one row and one receipt in the
  throwaway root), and health and readiness read as above. The full screen check was not repeated.
- 0.20.2 (2026-12-10, with the SDK `@getpaseo/plugin` at 0.20.2, run by `scripts/load-test.sh`): the plugin loaded
  (`running`, `Loading plugin`, `Plugin ready`; no code change was needed for the 0.20 SDK or manifest). In the web UI
  served by that daemon: after the plugin trust prompt, the "Meute Fleet" sidebar row opened the screen; the plugin
  settings page rendered and saved MEUTE_ROOT and the meute binary path (still set after a reload); the inbox listed
  the 4 fixture findings; a finding showed its report text; readiness read `NOT CONFIGURED` (no record set); health
  read `Unhealthy` with the lock, queue and log lines. Not repeated on 0.20: dismiss and resolve, managed run
  controls, the install run, a browser other than the Paseo built-in one. The daemon log had two `ws_slow_request`
  warnings and no plugin errors. 0.20.3 was not tried.
- 0.21.1 (2026-12-12, with the SDK `@getpaseo/plugin` at 0.21.1, run by `scripts/load-test.sh` with `PASEO_VERSION=0.21.1`;
  the plugin code is unchanged from 0.20): with the manifest still at `<0.21.0` the daemon refused the install ("requires
  Paseo >=0.17.0 <0.21.0. Your daemon is 0.21.1"); with it at `<0.22.0` the plugin loaded (`running`, `Loading plugin`,
  `Plugin ready`). In the web UI served by that daemon (the plugin source path shown was the throwaway directory): after
  the plugin trust prompt, the "Meute Fleet" sidebar row opened the screen; the plugin settings page rendered and saved
  MEUTE_ROOT and the meute binary path (still set after a reload); the inbox listed the 4 fixture findings; a finding
  showed its report text as plain text; readiness read `NOT CONFIGURED` (no record set); health and run status read
  `Unhealthy` with the lock, queue and log lines. The daemon log had one `ws_slow_request` warning and no plugin
  errors; the daemon stopped on request and its port closed. Not checked on 0.21: dismiss and resolve, managed run
  controls, a configured readiness record, real Meute data, a phone, the install run, a browser other than the Paseo
  built-in one. The `@getpaseo/plugin` type surface 0.20.3 to 0.21.1 was diffed: additions only for what this plugin
  imports.
- 0.22.1 (2026-12-20, with the SDK `@getpaseo/plugin` at 0.22.1, throwaway daemons on 127.0.0.1 started by a copy of
  `scripts/load-test.sh` with `PASEO_VERSION=0.22.1`, then a client script that called the plugin's RPCs): with the manifest at
  `<0.22.0` the daemon refused the install (`Plugin "meute-fleet" requires Paseo >=0.17.0 <0.22.0. Your daemon is 0.22.1. Use a compatible plugin version or update the daemon.`);
  that was the whole failure. With it at `<0.23.0` the plugin loaded (`running`, `Loading plugin`, `Plugin ready`; the
  daemon logged all 18 methods). Through the daemon's `plugin.rpc.invoke` request: the settings read, write and read again
  (MEUTE_ROOT and the meute binary path persisted), `fleet.findings.list` (fixture findings), `fleet.readiness.get`
  (`not_configured`, no record set), `fleet.health.get` (`unhealthy`, the fixture log is old), `fleet.run.status`,
  `fleet.results.list` (empty) and `fleet.finding.get` with a bad id (`invalid_input`) answered as on 0.21.1; the web UI
  port answered HTTP 200. The same script on a throwaway 0.21.1 daemon gave the same answers, so the new SDK and manifest
  still load there. The daemon log held two `ws_slow_request` warnings and no plugin error. This run exercised RPCs.
  Of 0.22.x only 0.22.1 and 0.22.3 were loaded (0.22.3 below); the manifest bound `<0.23.0`
  also admits 0.22.0, 0.22.2 and later, which were not tried. The SDK 0.21.6 to 0.22.1 was checked with a clean typecheck, lint
  and test run, and `npm pack` of both versions of `@getpaseo/plugin` was diffed on 2026-12-20: its client, rpc, settings and
  every other top-level runtime JS file are byte-identical; only server-side files changed (the ACP session observer and tool-call
  timeline hooks, `workspace.archive.before` and `PluginArchiveWarning`, `locatorEnvKeys` in usage, a new
  `./internal/process-backend` export), plus type changes (`PluginWorkspaceSnapshot.project` and the `project*` fields and hook
  `projectId` are now nullable), which this plugin never reads. `@getpaseo/client`, `protocol` and `relay` also changed
  between the two versions (their diffs include plugin-named archive and generated-validation lines) and were not traced
  further. The Paseo app's own host-side behaviour (screens, `currentScreen`, routes) is not in these packages and was not diffed.
- 0.22.1 browser checks (2026-12-21): a throwaway daemon loaded the reviewed tree of #88 with Meute `ec8a523` and fixture
  data. Chromium showed the repo and plan slice on the pending verdict and hid both when the readiness record was unset.
  On a live fleet with plugin `9d2c222`, the browser showed the configured repo and slice, then **READY** with all 16 checks
  passed after the operator assessment and finding resolution were recorded in Meute. **Health & run** showed Healthy,
  a managed-run list, and no staged plan queue. **Results** showed no runs had reached review. The **Settings** chip and the
  **Meute Fleet: open settings** action both opened the configured settings. Readiness, Health & run, and Results
  also fit a 390 px browser viewport without horizontal page overflow.
  The browser checks covered read-only fleet views. Native phone apps, polling while another route covers Fleet, and live plugin write controls were outside this pass.
- 0.22.3 (2026-12-22, with the SDK `@getpaseo/plugin` at 0.22.3, run by `scripts/load-test.sh` with `PASEO_VERSION=0.22.3`
  on the tree of #82): the plugin loaded (`running`, `Loading plugin`, `Plugin ready`) with fixture data only. No RPC,
  screen, browser or phone was checked on 0.22.3 in that run (they were later that day, below). `npm pack` of `@getpaseo/plugin` 0.22.1 and 0.22.3 was diffed: additions the
  plugin does not use (`addSidebarFooterIcon`, `SidebarFooterIcon`, ACP `modeMetadata` and `contentUpdated`) and ACP-only
  runtime changes; `@getpaseo/protocol` moved one provider icon name; `client` and `relay` changed only their version.
- 0.22.3 browser checks (2026-12-22, plugin `8547f57`, Meute `ec8a523`, `scripts/load-test.sh` with fixture data, headless
  Chromium): the plugin was `running` with no error; the settings, findings, readiness, health, run status, results and
  permissions-preview RPCs answered, and managed list and budget read `disabled`; the fixture root was unchanged. Every
  Fleet chip rendered with no console error or warning. Polling stopped while another route covered a single Fleet screen
  (app Settings, the Command Center's settings and Schedules entries, New workspace) and resumed on return. The Command
  Center has no entry that opens the Fleet screen, and on the New workspace route it listed no plugin entry. Found: the
  sidebar row stacked Fleet screens that kept polling (fixed later that day by #94, next entry).
  Note, 2026-12-24: the plugin has since gained the entry **Meute Fleet: open**, which was not part of these checks; it was
  checked on 0.22.1 (see Settings under the section table).
- 0.22.3, the fix in #94 (2026-12-22, branch head `940c304`, a throwaway daemon and headless Chromium, as the pull
  request records it; 40 s windows on Health & run): pressing the row again on Fleet no longer mounts another screen
  (one screen mounted instead of four), and after a plugin reload with four mounted only one polled. No phone and no other
  Paseo version.
- 0.18.2 and 0.17.6 (2026-12-22, plugin `8547f57`, Meute `ec8a523`, fixture data): the plugin loaded (`running`,
  `Plugin ready`) and the same RPCs answered; no screen was opened. Both ran with a copy of `scripts/load-test.sh` whose
  readiness wait was 300 s instead of 60 s, on a host with a load average of about 200; the first 0.18.2 attempt, with
  the unchanged script, gave up while the daemon was still starting. On 0.17.6 the first health call timed out and six
  retries succeeded (7.5 to 12 s each); the load is the likely cause, but it was not rerun on an idle host.
- 0.18.1: the plugin loaded (`running`, `Plugin ready`); the screen was not opened.
- 0.19.1, install run (2026-12-06): INSTALL.md steps 1 to 7 in a throwaway Ubuntu 24.04 container with Meute at
  `bda9141`; no `claude` or `codex`, VPN, timers or reports (see INSTALL.md).
- 0.20.2, install run (2026-12-11): INSTALL.md steps 1 to 7 plus update and remove in a throwaway Ubuntu 24.04
  container, plugin `45cf4a9`, Meute at `bda9141`; the plugin loaded and the inbox, readiness, health and settings
  screens worked. The run found nine problems in INSTALL.md, now corrected. Same limits as before (no `claude`,
  `codex`, VPN, timers, reports or `gh`); managed controls on, dismiss and resolve, and updating to a different commit
  were not tried.
- 0.21.1, install run (2026-12-22): see INSTALL.md (no app or browser; the plugin was called by RPC).
- 0.23.3 (2027-01-01, with the SDK `@getpaseo/plugin` at 0.23.3, run by `scripts/load-test.sh` with `PASEO_VERSION=0.23.3`):
  the plugin loaded (`running`, `Loading plugin`, `Plugin ready`). Then, in headless Chromium against a copy of that script that
  kept the daemon up, fixture data only: after "Allow" and configuration on the Settings chip, every section opened with no
  browser error; a report was read and a finding dismissed; with Meute `74df6bb` a roadmap item was added and approved. Not
  checked: Repos, readiness, managed runs and the weekly budget with data (they showed why they were unavailable), promotion,
  the desktop app, a phone, and Paseo 0.23.0 to 0.23.2.
- A native phone app and a dedicated-user deployment with real fleet data have yet to be checked.

To do it by hand instead, on a dev machine with Paseo 0.17.x to 0.23.x, using a throwaway home and a fixture root, never your real state:

```
export PASEO_HOME=$(mktemp -d)           # temp daemon state; every paseo command below must run in this shell
FLEET_ROOT=$(mktemp -d)/root && cp -r tests/fixtures/meute-root "$FLEET_ROOT"   # then copy a meute checkout's bin/ lib/ in
paseo plugin install /path/to/meute-fleet-plugin  # local directory install
paseo plugin reload meute-fleet && paseo plugin logs meute-fleet
```

Enable `pluginsEnabled` in that daemon's config, set the plugin settings to the temp root, and stop the daemon
afterwards. Do not point it at a real MEUTE_ROOT, and do not install on any shared host.

## Known limits

What is not enforced, and why. Each is either a deployment prerequisite or left for a later slice.

1. **Same-uid code defeats every guard** (deployment prerequisite). Any process of the daemon user can rewrite the
   plugin, the tree or the settings, and swap files between a check and the exec. The checks catch layout mistakes
   and other uids; they are not isolation.
2. **Settings writers choose the tree.** Any `daemon.manage` client can point the plugin at another tree, PATH or
   runtime dir that passes the checks (and `fleet.permissions.fix` will remove group/other write bits from the tree it is
   pointed at, if its `bin/meute` is an executable file there: see Fix permissions).
3. **What the walk leaves out**: `state/`, `reports/`, `.worktrees/` and `.git/{objects,refs,logs}`. meute treats
   them as data (state files are parsed by python, never sourced); a future meute that executes from them would
   need the walk widened. The skipped top-level dirs are not checked themselves either (not even `lstat`): a
   `state/` symlink or a 0777 `reports/` passes, and another uid able to write there can forge health or findings
   data (not run code).
4. **Interpreters and tools come from PATH.** The PATH directories are checked, not each binary in them (a
   `python3` symlink inside a valid directory is followed), and the default PATH is not validated (root-owned
   system directories are trusted). Python's stdlib, system site-packages and git are trusted the same way.
5. **XDG_RUNTIME_DIR**: only the directory and its `bus` socket are checked, not the directories above it. A live
   listener proves a bus, not that `systemctl` answered; a `systemctl` that fails on a trusted PATH is still not
   seen (meute's `nobus` state prints nothing; the fix belongs upstream). A bus that dies after the runner's probe
   but before meute's `systemctl` runs (milliseconds) still reads healthy.
6. **Private HOMEs**: up to 4 concurrent children share one HOME (same trust domain; one HOME per daemon process, plus
   replaced ones that a child still uses). A daemon killed without an exit leaves these in the temp dir, and a
   replaced HOME that is neither 0700 nor empty (only the daemon user or root can make it so) is left for the temp dir's cleaner. With an empty
   `state/log`, meute's "never fired" timing uses the time in `state/timers-armed` (there is no timer unit file in the
   private HOME); with neither, it counts the time as 0 and reports that no run has been logged. Before Meute
   [#92](https://github.com/bearyjd/meute/issues/92) was fixed (in `baf73a6`, by Meute #108; the issue is closed),
   **with Meute's `scan:` section configured, `healthy` here could be wrong**: a scan that had never succeeded was not
   reported, and every saved scan renewed the mtime of `state/`, which could hide a daily timer that never fired. The
   plugin's health path is tested against a copy of the pinned Meute (`ec8a523`) with `scan:` configured, a stub
   `systemctl` and written state files, not a live scan: a scan that never succeeded is reported, a recent success is
   not, and a saved scan does not hide a daily timer that never fired. One case still reads healthy, by Meute's
   design: a scan that has not succeeded yet is not reported until three scan intervals, and at least a day, after
   `install-timers`. On an older Meute the old behaviour applies: check `meute health` as the Meute user.
   A HOME found non-empty is replaced for the next call, and removed only when no child started by the plugin uses it
   any more. Two exceptions: the daemon's own exit removes them all, and a detached descendant (limit 8) is not counted.
7. **Read-only proof blind spots**: deep writes into existing temp directories, removals in `/tmp`, temp files
   that vanish within a second (ignored because other programs make them), writes
   elsewhere on the filesystem, and late writers that drop MEUTE_ROOT from their environment (`setsid env -i`)
   are not seen. The readiness evaluation branch of the real CLI is read-only by code reading only. The reverse also
   happens: an unrelated program that leaves a file in `/tmp` during the test fails it. The failure message lists the
   new entries with their owner; rerun on a quiet machine. The mutation check can count such a failure as a kill.
8. **Processes**: detached descendants can outlive a call (the slot is freed when the call settles); a group kill
   sent shortly after a group emptied could hit a reused process-group id (very small window).
9. **Reads and parsing (low)**: a MEUTE_ROOT that is a symbolic link, or lies below one, is refused by the file reader
   (`unsafe_path`), as by the spawn check. No setting allows it: configure the path `realpath` prints.
10. **Client (low)**: polling pauses while another route covers the Fleet screen, and refetches when it returns, but
    only when the plugin can tell. `@getpaseo/plugin` 0.22.1 and 0.22.3 document no focus or visibility signal for a screen
    (`useActionScope` tracks keybinding scopes, not routes, so it is not used). The plugin's sidebar item is told which
    of its screens is open on its host (`currentScreen`) and publishes that; polling pauses only when the item reports
    another route, or another Fleet screen, on top. Paseo stacks a new screen for every `openScreen` call, so the row
    does nothing while Fleet is on top (on a phone the drawer then stays open), and it opens each Fleet screen with
    its own `open` parameter, which shows in the URL and tells the one on top from the covered ones. The Command Center
    item **Meute Fleet: open** gives each screen its own `open` parameter too, but is not told whether Fleet is on top,
    so choosing it there stacks a second screen (accepted: the covered one stops polling while the sidebar item is
    mounted, and polls on without it). Fleet screens
    opened without it (direct links) cannot be told apart: if two are stacked, both poll while either is on top.
    Failing open: the item's first report counts only if it says "on top" (a first "not on top" may be an item that
    mounted before navigation settled), the report is cleared when the item unmounts (a phone drawer closing), and a
    newly mounted Fleet screen replaces a report of another route on top. With no report there is no signal and polling
    continues as before. Checked only on the 0.22.3 web UI, with fixture data (2026-12-22): the sidebar and direct-link
    paths. The Command Center item came later: that it opens Fleet was seen on 0.22.1, whether a screen it covers stops
    polling is tested in tests only. Other Paseo versions and phones were not tried, so it is
    unverified there that `currentScreen` reports the Fleet screen on every entry path. If it does not, a covered report that arrives after the screen mounted could leave
    polling paused until the next route change; the screen only re-reports on mount. While the sidebar is closed on a
    phone nothing reports, so a covered Fleet screen polls as before. `client/screen-cover.ts`. On polled
    screens, the decision panel and the managed run and budget actions a thrown RPC error is classified first by the
    error name the Paseo daemon client sets, then by the daemon's text: a connection error, a disconnected Paseo host
    or a closed daemon client is "did not answer"; a protocol or schema error is "could not read"; "Plugin is not
    available", "is stopping", "process exited", "service is unavailable" or "has stopped" is "not running this
    plugin"; a host-side "Plugin RPC timed out" is "did not reply to the daemon in time"; any other daemon reply is
    "the daemon answered with an error"; an error of an unknown shape is "a reason this client does not recognise".
    Only those connection failures say "did not answer". The texts are matched as the Paseo source words them, so a
    reworded host message falls into one of the last two classes.
11. **Legitimate trees that are refused** (deployment limit): a socket in the checkout (git's built-in fsmonitor,
    `.git/fsmonitor--daemon.ipc`) is a "special file"; more than 20 000 walked entries (for example
    `.git/modules/*/objects`, which are not skipped) fails closed. meute's own checkout has about 200 entries.
12. **Logs and fonts (low)**: the server log carries an unexpected error's name, its code, and for its stack the names of
    this plugin's functions (any other is `?`) with line numbers, never its message or a path (so what the message
    said is not there to debug with).
    Report excerpts and log lines use Menlo on iOS and `monospace` elsewhere; this is not checked on a real device.
13. **Client staleness (low)**: an open finding is not polled, so a change on the Meute host is not seen until Reload
    (or leaving and returning); after 5 minutes it is only marked stale. The decision and promote panels on that screen
    do not age: they keep their own rules, and a write is checked against the revision that was on screen.
14. **Dev only (low)**: `react` and `react-native` are pinned to what the Paseo app 0.17.x to 0.19.x shipped (not re-checked against the 0.20 or 0.21 app) (19.2.3
    and 0.86.3); `@getpaseo/plugin` 0.23.3 (the current dependency; its peer ranges for `react`, `react-native` and `zod` are the same as 0.21.6's, 0.22.1's and 0.22.3's, from the published packages on 2026-12-22 and, for 0.22.4 and 0.23.3, on 2026-12-27 and 2027-01-01) lists peer ranges of `react` `>=19.1.0 <20` and
    `react-native` `>=0.81.5`, which those pins satisfy, and `zod` 4.6.7 exactly (`package.json` declares `^4.6.7`, and the lockfile resolves 4.6.7). The pins are not tied to the 0.21 app. `renovate.json` holds them there; raise them by hand when the Paseo app's versions change.
15. **Very large weekly ceiling (low)**: the "Weekly budget" card reads a ceiling, spend or remainder of at most 15
    integer digits. Meute does not limit a ceiling written into the manifest by hand or set by `meute policy set`; a
    wider one is refused as a malformed answer, so the card shows an error and cannot change the cap. Fix it on the
    Meute host.
16. **Promote can still duplicate in a narrow case, and shows no result (medium)**: Meute's `promote` has no request
    key or expected revision, so the plugin's check (displayed revision, state `new`) and Meute's own lock are two
    steps. At `baf73a6` a second operator using the CLI at the same moment could create a second ticket for the same
    finding; at `ec8a523` Meute's `promote` checks the finding's `promoted -> ` mark under its lock and writes nothing the second time, so what is
    left is a failure after the ticket is written and before the finding is marked (not exercised). After an unclear answer (timeout, lost reply, exit 1 with a ticket line, an unknown message) there is no
    retry, and the plugin cannot tell whether a ticket exists: look in `state/tickets.yaml` on the Meute host. The
    refusal table matches Meute's wording at `ec8a523` (checked against `bin/meute`, and the real-Meute promote tests pass there). The Promote screen shows nothing about what happens to a ticket later: Meute's
    review and publish stages exist at that commit and the Results view reads what they record. Populated live results remain unverified.
17. **Results are only as current as Meute's files, and were tested on fixtures (medium)**: the Results view shows what
    `meute results` read from `state/stages`, `state/prs` and `state/log`; the checks value is a snapshot from when the PR
    was opened, not live CI, and only a Meute from `ec8a523` has the command. It was tested against fixtures of that
    commit and the real CLI on them. The empty state was checked in a live browser on Paseo 0.22.1. The pull
    request is shown as text to copy, not a link. A ticket whose log line was written before its PR may show an earlier
    `updated` time; Meute, not this plugin, decides which PR belongs to a ticket (it must be unambiguous and at the reviewed commit).

## License and provenance

AGPL-3.0-only (see `LICENSE`), the same license as Meute. `server/parsers.ts` ports parsing logic from Meute's
`report.py` and `inbox.py`. The plugin API (`@getpaseo/plugin`) is Apache-2.0.
