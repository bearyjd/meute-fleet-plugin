# Proposal: promote a finding from the plugin

> Historical: this describes Meute at `baf73a6`. At `ec8a523` promote is idempotent and Meute can push draft pull requests per repo; see the README for the current behaviour.

**Status: built behind its own setting (`allowPromote`, off by default); not run in a real Paseo.** This follows the
shape of [dismiss-resolve.md](dismiss-resolve.md). Everything about Meute below was observed against commit `baf73a6`
in a throwaway copy with sample data (2026-12-17), not read off the documentation.

## What you can do

From one `new` finding's screen: **Promote to ticket**, after a confirmation. One finding at a time. Meute writes a
specced ticket into `state/tickets.yaml` and marks the finding `actioned` ("promoted -> SA-1"). Meute's own weekly run
may later draft a fix on a local `meute/<task>-<date>` branch. Nothing is pushed at this commit.

## What Meute's promote is

- `meute promote <report> -f <n> [-t title]`. No `--json`, no `--request-key`, no `--expected-revision`. It answers on
  stderr only. The plugin never sends `-t`.
- It takes the run lock for up to 10 seconds, then writes the ticket, then marks the finding, then checks the queues.
- It is **not idempotent**: promoting the same finding twice made SA-1 and SA-2 with the same title. It does not check the
  finding's state.
- Exit 1 is ambiguous. Refusals before the write (`a run holds the lock`, `GitHub triage report`, `N tier-3 drafts already
  in flight`, `no finding N`, `no such report`, `could not write the ticket` for a repo not in the manifest) write nothing.
  `could not verify the <slot> queue` happens after the ticket and the mark were written.
- Exit 0 may carry `WARNING: <repo> has no task wired to draft specced tickets`: the ticket will sit.
- The finding's revision changes from `r1:absent` to `r1:<hash>` on success. That is the only compare-and-swap signal.

## Why a separate setting

Dismiss and resolve are labels in the inbox. A ticket is read later by an unattended, quota-spending tier that writes
code, and its title and notes carry text from the report. Reusing `allowDecisions` would also have switched this on for
every install that already allows decisions. Any client with `daemon.manage` can turn it on and promote.

## Design, and what it does not solve

The plugin supplies the guards Meute lacks (README, "Promote a finding to a ticket"): the displayed revision must equal
the current one and the state must be `new` before any spawn, one promote per finding at a time, a fixed table for
Meute's wording, "recorded" only after the ticket line and a re-read, no retry after an unclear answer.

**Not solved:** the window between the plugin's check and Meute's lock. A second writer can still create a duplicate.

## Asks for Meute

1. `promote --request-key K --expected-revision REV --json` with a distinct exit code for "written but not verified",
   as dismiss and resolve have. This is what would make the plugin's retry safe and the limit above go away.
2. A link from a ticket to the run and the branch it produced, so a results view could exist at all.

## Tests

`tests/promote.test.ts` (stub Meute, and a real copy via `MEUTE_SOURCE_DIR`: the files changed, a repeat, a triage report,
the cap, a held lock), `tests/promote-screen.test.tsx`, `tests/docs-promote.test.ts`, and the `promote:` mutants in
`scripts/mutation-check.py`.
