# Install: Meute and Paseo under a dedicated user

This sets up the supported deployment described in the [threat model](README.md#threat-model-read-this-before-installing):
one unix user that runs Meute and its own Paseo daemon, and nothing else.

**Status: these steps have not been run end to end.** They were written from the Paseo 0.19.1 packages, Meute at
commit `2840bdb` and this plugin's checks. The plugin itself has only been tried on Paseo 0.19.1 against sample data
(see the README). Please report anything that does not work.

Placeholders: `meute` is the new user, `<VPN_IP>` is this machine's tailnet or VPN address, `<PLUGIN_COMMIT>` is the
commit of this repository you have reviewed.

## Before you start

- Linux with systemd, and administrator (`sudo`) access.
- System-wide: `git`, `jq`, `bash` 4+, `python3` with PyYAML, util-linux, and Node 22.16 or newer with `npm`.
- A tailnet or VPN. The daemon must not listen on a public or LAN address.
- A `claude` and/or `codex` subscription, which this user signs in to.

The plugin gives Meute a minimal `PATH` (`/usr/local/bin:/usr/bin:/bin`), so `jq` and `python3` must be there.

## 1. Create the user (as an administrator)

```sh
sudo useradd --create-home --shell /bin/bash meute
sudo chmod 700 /home/meute
sudo loginctl enable-linger meute   # keeps its services and timers running with nobody logged in
```

Do not give this user `sudo` rights or add it to privileged groups such as `docker`. Do not use it for anything else.

Open a shell as that user. Run every later step in this shell:

```sh
sudo -iu meute
umask 022
export XDG_RUNTIME_DIR="/run/user/$(id -u)"
systemctl --user is-system-running   # "running" or "degraded" means the user manager is reachable
```

The `umask 022` matters: the plugin refuses a Meute tree that its group or others can write.

## 2. Install Meute

```sh
git clone https://github.com/bearyjd/meute "$HOME/meute"
cd "$HOME/meute"
git checkout 2840bdb   # the commit this plugin is tested against; newer ones are untested here
```

Install `claude` and/or `codex` for this user following their own instructions, and sign in.

Then configure your fleet as Meute's README describes. Put your own project list in `repos.local.yaml`, which Git
ignores:

```sh
cp repos.yaml repos.local.yaml
"${EDITOR:-nano}" repos.local.yaml
./bin/run.sh --validate
./bin/run.sh daily --dry-run
```

When the dry run looks right, arm the timers. Run this from a shell whose `PATH` finds `claude` or `codex`:

```sh
./bin/meute install-timers
systemctl --user list-timers 'meute-*'
```

Timers start real, unattended runs that use your subscription. Skip this until you want that.

## 3. Install Paseo for this user

```sh
npm install --prefix "$HOME/paseo-cli" @getpaseo/cli@0.19.1
export PATH="$HOME/paseo-cli/node_modules/.bin:$PATH"
paseo --version
```

Configure the daemon **before** starting it for the first time:

```sh
paseo daemon config set daemon.listen "<VPN_IP>:6768"
paseo daemon config set daemon.relay.enabled false
paseo daemon config set pluginsEnabled true
paseo daemon set-password
```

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
```

If your `node` is not in `/usr/local/bin` or `/usr/bin`, add its directory to the `PATH` line.

If the daemon starts before the VPN address exists at boot, the service retries until it does. systemd gives up after
several quick failures; `RestartSec=10` is there to stay under that limit.

## 5. Install the plugin

Plugins run unsandboxed as this user. Read the code at the commit you are about to install.

```sh
read -rsp "Daemon password: " PASEO_PASSWORD; echo; export PASEO_PASSWORD
paseo plugin install git:https://github.com/bearyjd/meute-fleet-plugin.git --ref <PLUGIN_COMMIT> --home "$HOME/.paseo"
paseo plugin ls meute-fleet --home "$HOME/.paseo"
unset PASEO_PASSWORD
```

The plugin should show `running` with no error. Install no other plugins on this daemon.

## 6. Connect and configure

In the Paseo app, add this daemon as a host using its direct address `<VPN_IP>:6768` and the password, over the
tailnet or VPN. Then open Settings, Meute Fleet, for that host:

| Setting | Value |
|---|---|
| `MEUTE_ROOT` | `/home/meute/meute` |
| meute binary | `/home/meute/meute/bin/meute` |
| XDG_RUNTIME_DIR | `/run/user/<uid of meute>` (from `id -u`); without it health reads `unknown` |
| readiness record, owner policy | optional; without them readiness reads `NOT CONFIGURED` |

## 7. Check it

- Fleet, Inbox lists your findings (empty until Meute has produced reports).
- Health & run shows a status, not `Unavailable`.
- No section says `Unsafe configuration`. If one does, it names the problem. A common one is group-writable files:
  `chmod -R go-w "$HOME/meute"`.
- From a machine outside your tailnet or VPN, the port does not answer.

After a `git pull` in `$HOME/meute`, run it under `umask 022`, or the checks may refuse the new files.

## Update or remove

```sh
read -rsp "Daemon password: " PASEO_PASSWORD; echo; export PASEO_PASSWORD
paseo plugin update meute-fleet --home "$HOME/.paseo"   # shows the change and asks first
paseo plugin remove meute-fleet --home "$HOME/.paseo"   # to uninstall
unset PASEO_PASSWORD
```

To stop everything: `systemctl --user disable --now paseo.service meute-daily.timer meute-weekly.timer
meute-health.timer`.

If you installed this plugin on an everyday daemon while trying it out, disable or remove it there once this setup
works.
