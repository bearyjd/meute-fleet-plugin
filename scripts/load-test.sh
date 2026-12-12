#!/usr/bin/env bash
# Loads this plugin into a throwaway Paseo daemon (PASEO_VERSION, default 0.21.1), against fixture data only.
# Its files, npm cache included, live in one new directory under $HOME, removed on exit
# (KEEP=1 keeps it). The daemon gets its own HOME, paseo home and port, listens on
# 127.0.0.1 only, relay off.
# NOT a sandbox: plugins and npm install scripts run as your user, and the daemon has no
# password, so any local process or user can control it while it is running, and could use
# Paseo's built-in tunnels to expose it to the internet.
set -euo pipefail
umask 022

PASEO_VERSION="${PASEO_VERSION:-0.21.1}"
if ! [[ "$PASEO_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "PASEO_VERSION must be a plain version such as 0.21.1" >&2
  exit 1
fi
MEUTE_SHA=bda914173f82c08d977ea8e86979e5c26b647eb8
PORT="${LOAD_TEST_PORT:-16767}"
REPO="$(cd "$(dirname "$0")/.." && pwd)"
# A GIT_DIR from the caller would point the git steps below at a real repository.
# shellcheck disable=SC2046
unset $(git rev-parse --local-env-vars)

if ! [[ "$PORT" =~ ^[1-9][0-9]{3,4}$ ]] || (( PORT > 65535 || PORT == 6767 )); then
  echo "LOAD_TEST_PORT must be 1000-65535 and not 6767 (the usual daemon port)" >&2
  exit 1
fi

if (exec 3<>"/dev/tcp/127.0.0.1/$PORT") 2>/dev/null; then
  echo "port $PORT is in use; set LOAD_TEST_PORT" >&2
  exit 1
fi

WORK="$(mktemp -d "$HOME/fleet-load-test.XXXXXX")"
DAEMON_PID=""
mkdir -p "$WORK/home" "$WORK/paseo" "$WORK/tmp" "$WORK/cli"
chmod 700 "$WORK/home" "$WORK/paseo" "$WORK/tmp"

# Nothing from this shell (in particular no PASEO_* variable) reaches npm or paseo.
CLEAN=(env -i "HOME=$WORK/home" "TMPDIR=$WORK/tmp" "LANG=C.UTF-8"
  "PATH=$(dirname "$(command -v node)"):$(dirname "$(command -v npm)"):/usr/bin:/bin")
PASEO="$WORK/cli/node_modules/.bin/paseo"
paseo() { "${CLEAN[@]}" "$PASEO" "$@"; }

cleanup() {
  trap '' INT TERM HUP
  if [[ -n "$DAEMON_PID" ]]; then
    # Its own session: Node resets ignored signals, so a second Ctrl-C would kill this.
    setsid --wait "${CLEAN[@]}" "$PASEO" daemon stop --home "$WORK/paseo" || true
    kill "$DAEMON_PID" 2>/dev/null || true
    for _ in $(seq 20); do
      kill -0 "$DAEMON_PID" 2>/dev/null || break
      sleep 1
    done
    if kill -0 "$DAEMON_PID" 2>/dev/null; then
      echo "the daemon (PID $DAEMON_PID) did not stop; stop it yourself. kept: $WORK" >&2
      exit 1
    fi
  fi
  if [[ -n "${KEEP:-}" ]]; then echo "kept: $WORK"; else rm -rf -- "$WORK"; fi
}
trap cleanup EXIT

echo "== installing paseo $PASEO_VERSION into $WORK"
"${CLEAN[@]}" npm install --loglevel=error --no-audit --no-fund --prefix "$WORK/cli" "@getpaseo/cli@$PASEO_VERSION"

echo "== copying the plugin (committed HEAD) and meute ${MEUTE_SHA:0:7}"
git clone -q "$REPO" "$WORK/plugin"
(cd "$WORK/plugin" && "${CLEAN[@]}" npm ci --loglevel=error --no-audit --no-fund)
git init -q "$WORK/meute"
git -C "$WORK/meute" fetch -q --depth 1 https://github.com/bearyjd/meute "$MEUTE_SHA"
git -C "$WORK/meute" checkout -q FETCH_HEAD
cp -r "$WORK/plugin/tests/fixtures/meute-root" "$WORK/root"
cp -r "$WORK/meute/bin" "$WORK/meute/lib" "$WORK/meute/tasks" "$WORK/meute/repos.yaml" "$WORK/root/"
chmod 755 "$WORK/root/bin/meute"
chmod -R go-w "$WORK/root" "$WORK/plugin"

cat >"$WORK/paseo/config.json" <<EOF
{
  "version": 1,
  "daemon": { "listen": "127.0.0.1:$PORT", "relay": { "enabled": false } },
  "pluginsEnabled": true,
  "features": {
    "webUi": { "enabled": true },
    "dictation": { "enabled": false },
    "voiceMode": { "enabled": false }
  }
}
EOF

echo "== starting the throwaway daemon on 127.0.0.1:$PORT"
# Not through paseo(): $! must be the CLI itself, so that kill reaches it. setsid keeps
# Ctrl-C away from the daemon, so that only cleanup stops it.
setsid "${CLEAN[@]}" "$PASEO" daemon run --home "$WORK/paseo" >"$WORK/daemon.log" 2>&1 &
DAEMON_PID=$!
ready=""
deadline=$((SECONDS + 60))
while (( SECONDS < deadline )); do
  if paseo plugin ls --home "$WORK/paseo" >/dev/null 2>&1; then ready=1; break; fi
  kill -0 "$DAEMON_PID" 2>/dev/null || break
  sleep 1
done
if [[ -z "$ready" ]]; then
  echo "daemon did not become ready:" >&2
  tail -n 40 "$WORK/daemon.log" >&2
  exit 1
fi

echo "== installing the plugin"
paseo plugin install "$WORK/plugin" --home "$WORK/paseo"
sleep 3
echo "== plugin state"
paseo plugin ls meute-fleet --home "$WORK/paseo"
echo "== plugin logs"
paseo plugin logs meute-fleet --home "$WORK/paseo"

if [[ ! -t 0 ]]; then
  echo "no terminal to wait on: stopping now (the screen was not checked)"
  exit 0
fi

cat <<EOF

To check the screen, open http://127.0.0.1:$PORT in a browser on this machine,
then in Settings > Meute Fleet set:
  MEUTE_ROOT    $WORK/root
  meute binary  $WORK/root/bin/meute
To try dismiss and resolve, also turn on "Allow dismiss and resolve". They write
only into that throwaway root.

EOF
read -r -p "Press Enter to stop the daemon and delete $WORK " _
