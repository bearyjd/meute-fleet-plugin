# Proposal: dismiss and resolve from the plugin

**Status: proposal. Nothing here is built.** It ends the plugin's read-only guarantee, so it needs a yes first.

## What you could do

From one finding's screen:

- **Dismiss**, choosing one of Meute's reasons (`false-positive`, `wont-fix`, `out-of-scope`, `duplicate`,
  `too-large`, `other`), with an optional note.
- **Resolve**, saying what was done (a note, a pull request URL, or both).

One finding at a time. No bulk actions, whole-report decisions, promote, claim or run control. Meute has no undo
command, so each action has a confirmation step naming the finding. It says that a dismissal also hides later repeats
of the same finding.

## Which Meute interface to use

Meute `main` has a decision interface that the pinned commit `2840bdb` lacks:
`dismiss|resolve <id> -f <n> ... --request-key K --expected-revision REV --operator NAME`.
`findings --all --json` reports each finding's `revision`.

Tried on 2026-12-05 against throwaway copies with sample data:

| Case | At `2840bdb` | On `main` (`bda9141`) |
|---|---|---|
| Finding number that does not exist | Reports success and writes a stray row | Refused, exit 2 |
| Deciding a finding someone already decided | Silently overwrites | Refused as stale, exit 3 |
| Same request sent twice | Writes twice | Second answer is marked as a replay |
| Same key with a different reason | No keys | Refused, exit 4 |

**Recommendation: use only the `main` interface.** Do not build actions on the old form.

This means moving the tested Meute commit first. The existing tests run against `bda9141` gave 502 passes and 1
failure: a test that checks the README's cited Meute line numbers.

## Design

1. **Move the pin** to a reviewed Meute commit, as its own pull request, still read-only.
2. **Off by default.** A new setting enables actions. With an older Meute, they stay unavailable.
3. **One new RPC**, `fleet.finding.decide`: id, `dismiss` or `resolve`, reason, note, PR URL, expected revision,
   request key. The revision is the one the user was looking at; the server never fetches a fresh one to fill it in.
4. **Two new allowlisted commands.** Today the runner only fills in absolute paths. Each new value needs its own
   validator (id, number, reason from the fixed list, note, URL, revision, key), passed as single arguments with no
   shell. Notes are length-limited, with control and text-direction characters refused.
5. **Operator** is fixed to `paseo-plugin`. It records which tool wrote, not which person.
6. **Outcomes**: success; stale (reload and decide again); busy, timeout, crash or exit 70 (retry with the **same**
   key); indeterminate (exit 5: check on the Meute host); invalid or key conflict (show the error).
7. All existing guards run before the write, as they do before a read.

## What changes in the safety story

- The plugin writes to `state/reports`, decision receipts and the lock file, through Meute only. It still opens no
  file for writing itself.
- Paseo gives no caller identity. Any client with `daemon.manage` could dismiss findings, hiding real problems. The
  setting prevents accidents, not misuse: the same client can change it.
- A paired device already controls the daemon, so this adds no new level of access. It does make a wrong or hostile
  decision much easier to make.
- Supported only in the dedicated-user deployment.
- The read-only tests become: reads still write nothing, and a decision changes only the files listed above.
  README, OVERVIEW and WHY must stop saying the plugin cannot act.

## Testing while building

- Runner and RPC tests against a real Meute copy with sample data, including every row of the table above, a killed
  process followed by a retry, and hostile note text.
- A before-and-after snapshot of the whole sample tree for each action.
- Screen tests for the confirmation and each outcome.
- The load-test script against a throwaway daemon, then a person clicking through it.

Not covered by any of that: real fleet data, phones and the install guide.

## Decisions for you

1. Move to Meute `main` first? Recommended: yes.
2. Both actions, or dismiss first? Recommended: both; they share one path.
3. Free-text notes from the app? Recommended: yes, limited to 500 characters. Resolve needs a note or URL.
4. Is "any paired device can decide" acceptable? If not, do not build this; keep using `meute` or `meute web`.
