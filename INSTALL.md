# Install: Meute and Paseo under a dedicated user

This sets up the supported deployment described in the [threat model](README.md#threat-model-read-this-before-installing):
one unix user that runs Meute and its own Paseo daemon, and nothing else.

**Status: steps 1 to 7 were run on 2026-12-06 and again on 2026-12-11, each in a throwaway Ubuntu 24.04 container, with Meute at `bda9141`, not at the `ec8a523` that step 2 now checks out (the pin was `baf73a6` before). They have not been re-run at `ec8a523` or at `baf73a6`.** The
second run used systemd, Node 22.24, Paseo 0.20.2 (app 0.20.3), Meute at `bda9141` and this plugin at `45cf4a9`, and also
ran the update and remove commands (updating to the same commit only; not to a different one, and not a reinstall). The
first run used Paseo 0.19.1 and plugin `4f5b451`. Neither run had `claude` or `codex`, a VPN (the container's own address
stood in for `<VPN_IP>`), armed timers, reports or `gh`, so they did not cover real runs, the VPN restrictions, the
check from outside your network, managed run controls switched on, or dismiss and resolve. The README also records a live-fleet browser check on Paseo 0.22.1. That check used an existing deployment. The `@getpaseo/cli` pin in step 3 is 0.21.1, which got a load check
only, not these install steps (they ran on 0.19.1 and 0.20.2). Please report anything that does not work.

Placeholders: `meute` is the new user, `<VPN_IP>` is this machine's tailnet or VPN address, `<PLUGIN_COMMIT>` is the full
40-character ID of the commit of this repository you have reviewed.

## Before you start

- Linux with systemd, and administrator (`sudo`) access.
- System-wide: `git`, `jq`, `bash` 4+, `python3` with PyYAML, util-linux, and Node 22.16 or newer with `npm`.
- A tailnet or VPN. The daemon must not listen on a public or LAN address.
- A `claude` and/or `codex` subscription, which this user signs in to.
- Only for Meute's `scan:`, `triage:` or `community:` features: `gh`, signed in as this user. Read the
  [threat model](README.md#threat-model-read-this-before-installing) first, and note that the plugin's health view can
  miss a failing scan (README, Known limits).

The plugin gives Meute a minimal `PATH` (`/usr/local/bin:/usr/bin:/bin`), so `jq` and `python3` must be there.

## 1. Create the user (as an administrator)

```sh
sudo useradd --create-home --shell /bin/bash meute
sudo chmod 700 /home/meute
sudo loginctl enable-linger meute   # keeps its services and timers running with nobody logged in
```

Use the paths `realpath` prints. A home reached through a symbolic link (for example `/home` pointing to `/var/home`)
is refused by the plugin.

Do not give this user `sudo` rights or add it to privileged groups such as `docker`. Do not use it for anything else.

Open a shell as that user. Run every later step in this shell:

```sh
sudo -iu meute
umask 022
export XDG_RUNTIME_DIR="/run/user/$(id -u)"
echo 'umask 022' >> "$HOME/.profile"   # check that your login shell reads this file
systemctl --user is-system-running   # "running" or "degraded" means the user manager is reachable
```

The `umask 022` matters: the plugin refuses a Meute tree that its group or others can write.

## 2. Install Meute

```sh
git clone https://github.com/bearyjd/meute "$HOME/meute"
cd "$HOME/meute"
git checkout ec8a523599871fd53e1c4d4fc26195311bdb7442   # the commit this plugin's tests run against; the install steps below were not run at it, and other commits are untested here
```

Install `claude` and/or `codex` for this user following their own instructions, and sign in.

Meute works on local clones. Clone each project somewhere this user owns (for example `~/src`) and list those paths.
Give this user only the Git credentials it needs, and set its Git `user.name` and `user.email`.

Then configure your fleet as Meute's README describes. Put your own project list in `repos.local.yaml`, which Git
ignores:

```sh
cp repos.yaml repos.local.yaml
"${EDITOR:-nano}" repos.local.yaml
./bin/run.sh --validate
./bin/run.sh daily --dry-run
```

Until `claude` or `codex` is installed and signed in, the dry run stops with `preflight: the 'claude' CLI is not on PATH`
(exit 1), so there is nothing to look over yet. It still leaves a lock-info file behind (see step 7).

**Set a limit before arming anything.** In `repos.local.yaml`, under `policy:`, set `weekly_runs` or
`weekly_cost_usd` (one, not both). Prefer `weekly_runs`: the cost limit does not count Codex runs.

Do not rely on `./bin/meute install-statusline` instead. Its quota reading is refreshed only when this user works
interactively, which a service user normally does not, and an old reading ends up showing unused quota.

Codex jobs also need `MEUTE_CODEX_QUOTA_CMD`, or they are declined. Timers do not see variables set in your shell;
see Meute's README for `~/.config/environment.d/meute.conf`.

Then run `./bin/meute doctor`. Fix every `FAIL` and read the warnings: a missing limit is only a warning. With
`umask 022` it also warns that `state/` and `reports/` are readable by group or others (mode 755) and suggests
`chmod -R go-rwx state reports`. The plugin only refuses group- or other-**writable** files, so the warning does not
block it. Tightening the mode is yours to decide; that was not tried with the plugin.

When the dry run and `doctor` look right, arm the timers. Run this from a shell whose `PATH` finds `claude` or `codex`
(and `node`, if you installed them with npm):

```sh
./bin/meute install-timers
systemctl --user list-timers 'meute-*'
```

Timers start real, unattended runs that use your subscription. Skip this until you want that.

Do not run `meute tui` in this checkout: it creates `tui/.venv`, and the plugin refuses the symbolic links in it.

## 3. Install Paseo for this user

```sh
npm install --prefix "$HOME/paseo-cli" @getpaseo/cli@0.21.1
export PATH="$HOME/paseo-cli/node_modules/.bin:$PATH"
paseo --version
```

Configure the daemon **before** starting it for the first time:

```sh
paseo daemon config set daemon.listen "<VPN_IP>:6768"
paseo daemon config set daemon.relay.enabled false
paseo daemon config set pluginsEnabled true
paseo daemon set-password   # needs an interactive terminal: it prompts for the password
paseo daemon config get daemon.auth.password   # must show "set": true
```

Type it in a real interactive terminal. Run from a script or a pipe it fails (`needs a terminal`), and wrapped in
`script` with piped input it printed an error screen, exited 0 and left no password set, so always check the next line.
The command also suggests setting `PASEO_PASSWORD` in the daemon's environment instead. That route worked in a test (a
client with no password got `Password required`, a wrong one `Incorrect password`), but `daemon config get
daemon.auth.password` then still shows `"set": false`, so the check below cannot pass on that route, and the unit in
step 4 has no `Environment=` line for it. If you use it, add the variable to the service yourself and check by trying to
connect with a different `PASEO_HOME` (see step 7). Whichever you use, do not continue until the daemon rejects a client
that has no password.

**Do not continue unless it shows `"set": true`.** `"value": "[redacted]"` appears even when no password is set. A daemon without one lets anyone who can reach the port control it.

Ignore any hint from these commands to run `paseo daemon start` or `restart`. Only the service below should run the
daemon. After a later password or configuration change, use `systemctl --user restart paseo.service`.

- Use a port that no other Paseo daemon on this machine uses.
- Set a long, unique password. Anyone who can sign in to this daemon controls it, and so controls this user.
- Do not set `PASEO_RELAY_ENABLED`, and do not open any tunnel (Tailscale Funnel, Cloudflare Tunnel). The plugin
  does not check either of these.

## 4. Run the daemon as a user service

```sh
mkdir -p "$HOME/.config/systemd/user"
cat > "$HOME/.config/systemd/user/paseo.service" <<EOF
[Unit]
Description=Paseo daemon for the Meute operator

[Service]
UMask=0022
Environment=PATH=$HOME/paseo-cli/node_modules/.bin:/usr/local/bin:/usr/bin:/bin
ExecStart=$HOME/paseo-cli/node_modules/.bin/paseo daemon run --home $HOME/.paseo
Restart=on-failure
RestartSec=10

[Install]
WantedBy=default.target
EOF
systemctl --user daemon-reload
systemctl --user enable --now paseo.service
systemctl --user status paseo.service --no-pager
paseo daemon status --home "$HOME/.paseo"
```

The service can look started while the daemon is failing; its log is `~/.paseo/daemon.log`.

If your `node` is not in `/usr/local/bin` or `/usr/bin`, add its directory to the `PATH` line.

If the daemon starts before the VPN address exists at boot, the service retries until it does. systemd gives up after
several quick failures; `RestartSec=10` is there to stay under that limit.

## 5. Install the plugin

Plugins run unsandboxed as this user. Read the code at the commit you are about to install.

```sh
paseo plugin install git:https://github.com/bearyjd/meute-fleet-plugin.git --ref <PLUGIN_COMMIT> --home "$HOME/.paseo"
paseo plugin ls meute-fleet --home "$HOME/.paseo"
```

Run on the same machine with `--home`, these commands authenticate with a credential file in `~/.paseo`, so they ask
for no password. Any process running as `meute` can do the same.

The plugin should show `running` with no error. Install no other plugins on this daemon.

## 6. Connect and configure

In the Paseo app, add this daemon as a host using its direct address `<VPN_IP>:6768` and the password, over the
tailnet or VPN. The app then asks `Allow plugin in this app?` for Meute Fleet: choose Allow. A first-run setup wizard may
also appear; Escape dismisses it. Then open Settings, choose that host, open Plugins, and click the Meute Fleet card:

| Setting | Value |
|---|---|
| `MEUTE_ROOT` | `/home/meute/meute` |
| meute binary | `/home/meute/meute/bin/meute` |
| XDG_RUNTIME_DIR | `/run/user/<uid of meute>` (from `id -u`); without it health reads `unknown` |
| readiness record, owner policy | optional; without them readiness reads `NOT CONFIGURED` |
| PATH for meute | optional; leave empty to use `/usr/local/bin:/usr/bin:/bin` |
| Allow dismiss and resolve | off unless you want it; read [what it allows](README.md#dismiss-and-resolve-off-by-default) first |
| Allow promoting findings to tickets | off unless you want it; read [what it allows](README.md#promote-a-finding-to-a-ticket-off-by-default) first. A ticket is later acted on by Meute's own unattended weekly run, which writes code on a local branch and spends the subscription |
| Allow managed run controls | off unless you want it (while off, Health & run shows no managed section at all); needs a Meute build with the managed API (in Meute main from `1efd82c`; commit `ec8a523` has it) and a private token file. Read [what it allows](README.md#managed-run-controls-off-by-default) first |

The Meute Fleet row in the sidebar only opened the screen after a project had been added on that host; on an empty
"open project" page, clicking it did nothing.

## 7. Check it

- Fleet, Inbox lists your findings (empty until Meute has produced reports).
- Health & run shows a status, not `Unavailable`. Until you arm the timers it reads `Unhealthy` and names the missing
  `meute-*.timer` units; that is expected. After `./bin/run.sh daily --dry-run` it can also say `lock-info names pid
  <n>, which is not running: possibly stale`: a dry run leaves its lock-info behind, so the plugin flags it as possibly
  stale.
- No section says `Unsafe configuration`. If one does, it names the problem. A common one is group-writable files:
  `chmod -R go-w "$HOME/meute"`.
- `ss -ltn` shows port 6768 only on `<VPN_IP>`, never `0.0.0.0` or `[::]`. A separate internal port on `127.0.0.1` is
  expected.
- Adding the host without the password is refused: the app says `Password required`. Do not use `paseo --host <VPN_IP>:6768 ls`
  as the check: run as this user on the same machine it succeeds without a password, because it uses the credential file
  in `~/.paseo`. Try it with a different `PASEO_HOME` instead, which gives `Password required`.
- From a machine outside your tailnet or VPN, the port does not answer. Every device your VPN's rules allow can reach
  it, so restrict those rules.

## Update or remove

In a new shell, first run:

```sh
sudo -iu meute
umask 022
export XDG_RUNTIME_DIR="/run/user/$(id -u)"
export PATH="$HOME/paseo-cli/node_modules/.bin:$PATH"
```

Update the plugin only to a commit you have reviewed. With `--ref` it applies **without asking**:

```sh
paseo plugin update meute-fleet --ref <PLUGIN_COMMIT> --home "$HOME/.paseo"
```

To uninstall it: `paseo plugin remove meute-fleet --home "$HOME/.paseo"`. This also deletes the plugin's saved settings,
so a later reinstall needs them entered again.

To move to a newer Meute commit you have reviewed (the checkout is not on a branch, so `git pull` does not work):

```sh
umask 022
git -C "$HOME/meute" fetch origin && git -C "$HOME/meute" checkout <MEUTE_COMMIT>
```

Then check your manifest against the new version, and fix what it rejects:

```sh
cd "$HOME/meute" && ./bin/run.sh --validate
```

A newer Meute can refuse an older manifest (bda9141 refuses some tool rules that the `repos.yaml` of 2840bdb allowed; whether `baf73a6` or `ec8a523` refuses anything more was not checked),
and `meute health` can stay quiet about it for days.

Run any Git command in that checkout under `umask 022`, or the checks may refuse the files it writes.

To stop everything:

```sh
systemctl --user disable --now paseo.service
# only if you ran install-timers:
systemctl --user disable --now meute-daily.timer meute-weekly.timer meute-health.timer
systemctl --user stop meute-daily.service meute-weekly.service
# only if your manifest has a scan: section:
systemctl --user disable --now meute-scan.timer
systemctl --user stop meute-scan.service
```

If you installed this plugin on an everyday daemon while trying it out, disable or remove it there once this setup
works.
