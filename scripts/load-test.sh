#!/usr/bin/env bash
# Loads this plugin into a throwaway Paseo 0.18.1 daemon, against fixture data only.
# Everything lives in one new directory under $HOME and is removed on exit.
# The daemon gets its own HOME, paseo home and port, listens on 127.0.0.1 only, relay off.
# Plugins are unsandboxed: this separates daemon state, not the unix user.
set -euo pipefail
umask 022

PASEO_VERSION=0.18.1
MEUTE_SHA=2840bdb89bc83d82672f2d96142332097b78e79c
PORT="${LOAD_TEST_PORT:-16767}"
REPO="$(cd "$(dirname "$0")/.." && pwd)"

if (exec 3<>"/dev/tcp/127.0.0.1/$PORT") 2>/dev/null; then
  echo "port $PORT is in use; set LOAD_TEST_PORT" >&2
  exit 1
fi

WORK="$(mktemp -d "$HOME/fleet-load-test.XXXXXX")"
DAEMON_PID=""
mkdir -p "$WORK/home" "$WORK/paseo" "$WORK/tmp" "$WORK/cli"
chmod 700 "$WORK/home" "$WORK/paseo" "$WORK/tmp"

# Nothing from this shell (in particular no PASEO_* variable) reaches paseo.
CLEAN=(env -i "HOME=$WORK/home" "PATH=$(dirname "$(command -v node)"):/usr/bin:/bin"
  "TMPDIR=$WORK/tmp" "LANG=C.UTF-8")
paseo() { "${CLEAN[@]}" "$WORK/cli/node_modules/.bin/paseo" "$@"; }

cleanup() {
  if [[ -n "$DAEMON_PID" ]]; then
    paseo daemon stop --home "$WORK/paseo" || true
    kill "$DAEMON_PID" 2>/dev/null || true
    wait "$DAEMON_PID" 2>/dev/null || true
  fi
  if [[ -n "${KEEP:-}" ]]; then echo "kept: $WORK"; else rm -rf -- "$WORK"; fi
}
trap cleanup EXIT

echo "== installing paseo $PASEO_VERSION into $WORK"
npm install --silent --prefix "$WORK/cli" "@getpaseo/cli@$PASEO_VERSION"

echo "== copying the plugin (committed HEAD) and meute ${MEUTE_SHA:0:7}"
git clone -q "$REPO" "$WORK/plugin"
(cd "$WORK/plugin" && npm ci --silent)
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
paseo daemon run --home "$WORK/paseo" >"$WORK/daemon.log" 2>&1 &
DAEMON_PID=$!
ready=""
for _ in $(seq 60); do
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

cat <<EOF

To check the screen, open http://127.0.0.1:$PORT in a browser on this machine,
then in Settings > Meute Fleet set:
  MEUTE_ROOT    $WORK/root
  meute binary  $WORK/root/bin/meute

EOF
read -r -p "Press Enter to stop the daemon and delete $WORK " _
