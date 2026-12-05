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

Two pieces, with separate jobs.

**[Meute](https://github.com/bearyjd/meute) does the work.** It takes one unit of work from a queue across your
repositories, runs it in a separate Git worktree, and exits. Your cron or systemd timers schedule it.

- Review tasks get no tool that can modify the repository. Tasks that write commit to a scratch branch and never push.
- Quota gates and a budget you set decide whether it runs at all.
- Reports are split into findings, and each finding waits for one human decision: promote it to a fix, dismiss it
  with a reason, or resolve it.
- `meute health` reports the ways a fleet stops silently.

**This plugin lets you see the result from Paseo**, so you do not need a shell on that machine to know where things
stand.

| Question | Where the plugin answers it |
|---|---|
| What is waiting for me? | One inbox across repositories, filtered by state, severity and repository |
| What does this finding say? | The report excerpt, shown without marking the report read |
| Is the fleet still running? | Health, the lock holder, recent log lines and queue size |
| Is this feature ready? | Meute's readiness verdict; any doubt reads as not ready |
| Can I trust what I see? | Each section shows when it was last answered; old data loses its success colour |

When it cannot tell, it says so: health without a working user bus reads `unknown`, never healthy.

## Why we believe it helps with many repositories

These are expectations, not measurements.

- **One queue of decisions instead of one habit per repository.** The cost of checking should grow with the number
  of findings, not with the number of repositories.
- **Noticing is cheaper.** A glance at an inbox and a health line is more likely to happen than a login and several
  commands.
- **A stopped fleet should be seen sooner**, because health sits next to the findings you came for.
- **Looking is low-risk.** The plugin cannot resolve, dismiss, promote or start anything.

## What it does not do yet

- **You cannot act from it.** Decisions still happen with the `meute` command line. This is the largest gap between
  what you see and what you can do about it.
- **It shows one Meute checkout on one machine** per configured Paseo host.
- **Nothing here is proven at scale.** The plugin has been checked against sample data only, on Paseo 0.19.1. Nobody
  has measured whether findings get decided faster, how many are worth acting on, or how the inbox behaves with a
  large backlog. Phones have not been tried.
- **It is not isolation.** Safety depends on the deployment in the [threat model](README.md#threat-model-read-this-before-installing).

## How we would know it works

Worth tracking once it runs on a real fleet:

- the share of findings that get a decision, and how long they wait
- the share promoted against the share dismissed, by task (Meute records the dismissal reason)
- how long a stopped fleet goes unnoticed

If findings still pile up, a better view was not the fix: produce fewer findings, or add decisions to the plugin.
