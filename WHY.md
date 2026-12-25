# Why this exists

## The problem

Keeping one repository healthy is a list of small jobs: lint, tests, dependency risk, security review, stale docs,
bugs nobody got to. Keeping dozens healthy is the same list dozens of times, and most of it never becomes urgent
enough to be done.

Coding agents can do much of that work, and a subscription often has quota left over. Running them unattended creates
new problems:

- **The output piles up.** Meute's README names the failure plainly: not that the runner breaks, but that unread
  audits rot in a directory.
- **Silence is ambiguous.** A fleet that stopped running looks much like one with nothing to report.
- **Unattended agents need limits.** On what they may change, and on how much quota they may spend.
- **You are not always at the machine** where the answers are.

## How it is addressed

Two pieces, with separate jobs. This describes Meute at commit `ec8a523`, which the plugin is tested against. A run is refused when a managed run holds the fleet (`bin/run.sh` exits 18) in fleets that use managed mode.

**[Meute](https://github.com/bearyjd/meute) does the work.** It takes one unit of work from a queue across your
repositories, runs it in a separate Git worktree, and exits. Your cron or systemd timers schedule it.

- Report-only audits get no editing or shell tool. Tasks that write work on a scratch branch; the runner does not push. Meute's publish stage (at `ec8a523`) is the one exception: only for a repo set up for it in its manifest (`push`, `review`, a publish token), after its own review approves, it pushes the branch as a draft pull request, and never merges.
  The command allowlists limit the agent but are not a sandbox.
- A budget and quota gates can stop a run. Set them up: until you do, the Claude quota gate is a stub that limits
  nothing.
- Reports are split into findings, and each finding waits for one human decision: promote it to a fix, dismiss it
  with a reason, or resolve it. (GitHub triage findings cannot be promoted.)
- Optional triage, repository scan and community features read GitHub with your `gh` sign-in.
- `meute health` reports the ways a fleet stops silently.

**This plugin shows findings, health and run status in Paseo**, so checking those does not need a shell on that
machine. You can also let it dismiss or resolve a finding, and, with a separate setting and a Meute build that has the managed API (in Meute main from `1efd82c`; the commit above has it), start, stop and reconcile managed host runs. A read-only Results view shows, for each tier-3 ticket, what Meute records about its stage, review verdict, reviewed commit, branch, draft pull request (as text to copy) and a checks snapshot; populated results were tested against fixtures only, and the view needs a Meute from `ec8a523`. The plugin does not show the scratch branch's files or the draft's diff.

| Question | Where the plugin answers it |
|---|---|
| What is waiting for me? | The Needs you section, which the screen opens on: new findings, roadmap items that need you, blocked tickets and draft pull requests, and fleet health; and one inbox across repositories, filtered by state, severity and repository |
| What does this finding say? | The report excerpt, or the whole report page by page, shown without marking the report read |
| Is the fleet still running? | Health, the lock holder, recent log lines and queue size |
| Where does a ticket stand? | The Results view: stage, review verdict, reviewed commit, branch, draft pull request and checks snapshot, as Meute recorded them (populated results verified on fixtures only) |
| Is this feature ready? | Meute's readiness verdict; any doubt reads as not ready |
| Can I trust what I see? | Each section shows when it was last answered; old data loses its success colour |

Where the plugin can detect that it does not know, it says so: health reads `unknown` if the user bus does not answer.
This has gaps; see [Known limits](README.md#known-limits).

## Why we believe it helps with many repositories

These are expectations, not measurements.

- **One queue of decisions instead of one habit per repository.** The cost of checking should grow with the number
  of findings, not with the number of repositories.
- **Noticing is cheaper.** A glance at an inbox and a health line is more likely to happen than a login and several
  commands.
- **A stopped fleet may be seen sooner**, because health sits next to the findings you came for. The plugin only checks
  while it is open; for alerts, set Meute's `policy.alert_cmd`.
- **A decision can be made where the finding is read**, if you turn that on. There are three separate switches, each
  off by default: dismissing and resolving findings, promoting a finding to a Meute ticket, and managed runs. Out of
  the box the plugin dismisses, resolves, promotes and starts nothing, and each of those needs its own switch. The one
  action with no switch is Fix permissions, which can remove group and other write bits from files the daemon user owns
  under Meute's root. With managed runs on, a paired device can start and stop runs that spend the subscription.
  Reaching it still means running a Paseo daemon that its clients fully control.

## What it does not do yet

- **For findings you can dismiss, resolve or promote to a ticket,** one at a time, and only once turned on. The Promote
  screen does not show what becomes of the ticket afterwards (a draft branch, a review, a pull request); the Results view shows what Meute records about it,
  with populated results tested against fixtures only. Claiming
  is done with Meute's own tools (the `meute` command line, or its `meute web` inbox). Run control (start, stop,
  reconcile) exists only behind its own setting and only against a Meute build with the managed API.
- **It shows one Meute checkout on one machine** per configured Paseo host.
- **Nothing here is proven at scale.** Paseo 0.19.1, 0.19.3, 0.20.2 and 0.21.1 were checked with sample data. On 0.22.1, a browser also showed configured Readiness, healthy fleet status, and an empty Results view against a live fleet. On 0.22.3 every section was opened in a browser with sample data. Versions 0.17.6 and 0.18.2 were loaded and called without opening a screen, and 0.18.1 was only loaded. Nobody
  has measured whether findings get decided faster, how many are worth acting on, or how the inbox behaves with a
  large backlog. Phones have not been tried.
- **It is not isolation.** Safety depends on the deployment in the [threat model](README.md#threat-model-read-this-before-installing).

## How we would know it works

Worth tracking once it runs on a real fleet:

- the share of findings that get a decision, and how long they wait
- the share promoted against the share dismissed, by task (Meute records the dismissal reason)
- how long a stopped fleet goes unnoticed

The counts behind the second can now be read in the app: "Show totals by audit" in the inbox says for each audit how many
findings were promoted and dismissed, and how many still wait. It gives counts, not shares. The dismissal reasons cannot
be read there, nor how long a finding waited or how long a stopped fleet went unnoticed.

If findings still pile up, a better view was not the fix: produce fewer findings, or add decisions to the plugin.
