// "Fix permissions" for an "Unsafe configuration" refusal the host says is fixable. Preview first (the host
// changes nothing), an explicit confirmation, then apply; the host re-scans on apply, so nothing listed here is
// sent back. Success is shown only when the host's own re-check passes.
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Text, View } from "react-native";
import { fixPermissionsRpc, type FixPermissionsData } from "../shared/contracts";
import { ActionButton, Card } from "./common";
import { describeThrown } from "./viewmodel";

export const SHOWN_CHANGES = 8;
export const SHOWN_REMAINING = 5;

export const REMAINING_REASON: Record<FixPermissionsData["remaining"][number]["reason"], string> = {
  owned_by_other_user: "owned by another user: fix on the host",
  owned_by_root: "owned by root: fix on the host",
  symbolic_link: "is a symbolic link: remove it on the host",
  special_file: "is not a regular file or directory: remove it on the host",
  changed_during_fix: "changed while fixing: try again",
  not_openable: "the daemon user cannot open it (no owner read access): fix on the host",
  multiple_links: "has another hard link, so it is not changed: fix on the host",
  time_budget: "not reached before the time limit: try again",
  above_root: "a directory above MEUTE_ROOT: fix on the host",
  path_directory: "a configured PATH directory: fix on the host",
};

// The banner that holds the button disappears as soon as the refresh succeeds, taking its state with it, so the
// confirmation of an apply lives here (module level) until it is closed. It belongs to the one banner that made
// the fix and to that banner's host: no other banner, screen or host shows it. It goes after it was shown once and
// the next refresh has come in, when the banner's refusal comes back, when the host changes, and when the banner
// goes away.
interface Notice { readonly text: string; readonly owner: string; readonly hostId: string | null; readonly seenAt: number | null }
let notice: Notice | null = null;
const listeners = new Set<() => void>();
const setNotice = (next: Notice | null) => {
  notice = next;
  listeners.forEach((listener) => listener());
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
/** For tests: forget a confirmation left by an earlier test. */
export const resetFixNotice = () => setNotice(null);

/** Who a fix belongs to: the banner (one React instance) and the host it shows. */
export interface FixScope { readonly owner: string; readonly hostId: string | null }

/** The lasting confirmation after an apply whose own re-check passed, only in the banner that made the fix. */
export function FixNotice({ theme, scope, lastOkAt }: { theme: PluginTheme; scope: FixScope; lastOkAt: number | undefined }) {
  const current = useSyncExternalStore(subscribe, () => notice);
  const here = current !== null && current.owner === scope.owner && current.hostId === scope.hostId;
  const stamp = lastOkAt ?? -1;
  useEffect(() => {
    const live = notice;
    if (live === null || live.owner !== scope.owner) return;
    if (live.hostId !== scope.hostId) setNotice(null);
    else if (live.seenAt === null) notice = { ...live, seenAt: stamp }; // shown now; no re-render needed
    else if (live.seenAt !== stamp) setNotice(null); // a newer refresh has come in since it was shown
  }, [current, scope.owner, scope.hostId, stamp]);
  useEffect(() => () => { if (notice?.owner === scope.owner) setNotice(null); }, [scope.owner]);
  if (!here) return null;
  return (
    <View style={{ borderColor: theme.colors.statusSuccess, borderWidth: 1, borderRadius: 8, padding: 8, gap: 4 }}>
      <Text style={{ color: theme.colors.statusSuccess }}>{current.text}</Text>
      <ActionButton theme={theme} label="Dismiss" onPress={() => setNotice(null)} />
    </View>
  );
}

type Step =
  | { at: "idle" }
  | { at: "working"; what: "preview" | "apply" }
  | { at: "confirm"; preview: FixPermissionsData }
  | { at: "done"; result: FixPermissionsData }
  | { at: "failed"; message: string };

interface Props {
  theme: PluginTheme;
  /** Called after an apply, so the screen asks again. */
  onFixed(): void;
  /** The banner and host a lasting confirmation will belong to. */
  scope: FixScope;
}

function Lists({ theme, data }: { theme: PluginTheme; data: FixPermissionsData }) {
  const muted = { color: theme.colors.foregroundMuted, fontSize: 12 };
  return (
    <>
      {data.changes.slice(0, SHOWN_CHANGES).map((entry, index) => (
        <Text key={`c${index}`} style={{ color: theme.colors.foreground, fontSize: 12 }}>{`${entry.path}  ${entry.from} -> ${entry.to}`}</Text>
      ))}
      {data.changeCount > SHOWN_CHANGES ? <Text style={muted}>{`and ${data.changeCount - SHOWN_CHANGES} more`}</Text> : null}
      {data.remainingCount > 0 ? <Text style={muted}>Not fixed by this action:</Text> : null}
      {data.remaining.slice(0, SHOWN_REMAINING).map((entry, index) => (
        <Text key={`r${index}`} style={muted}>{`${entry.path}: ${REMAINING_REASON[entry.reason]}`}</Text>
      ))}
      {data.remainingCount > SHOWN_REMAINING ? <Text style={muted}>{`and ${data.remainingCount - SHOWN_REMAINING} more`}</Text> : null}
    </>
  );
}

export function FixPermissions({ theme, onFixed, scope }: Props) {
  const call = useRpc(fixPermissionsRpc);
  const [step, setStep] = useState<Step>({ at: "idle" });
  const busy = useRef(false); // a double press must not send twice
  const muted = { color: theme.colors.foregroundMuted, fontSize: 12 };

  const send = async (mode: "preview" | "apply") => {
    if (busy.current) return;
    busy.current = true;
    setStep({ at: "working", what: mode });
    try {
      const answer = await call({ mode });
      if (!answer.ok) setStep({ at: "failed", message: answer.error.message });
      else if (mode === "preview") setStep({ at: "confirm", preview: answer.data });
      else {
        setStep({ at: "done", result: answer.data });
        if (answer.data.safe && answer.data.applied) {
          const n = answer.data.changeCount;
          setNotice({
            text: `Permissions fixed: ${n} ${n === 1 ? "entry" : "entries"} changed (the host scanned again when you applied, so this can differ from the preview). The Meute configuration is accepted now.`,
            ...scope, seenAt: null,
          });
        }
        onFixed();
      }
    } catch (error) {
      // An apply may have changed some modes before the answer was lost: the next check shows the truth.
      setStep({ at: "failed", message: `${describeThrown(error).message}.${mode === "apply" ? " Some permissions may have changed." : ""}` });
      if (mode === "apply") onFixed();
    } finally {
      busy.current = false;
    }
  };

  if (step.at === "idle") return <ActionButton theme={theme} label="Fix permissions…" onPress={() => void send("preview")} />;
  if (step.at === "working") return <Text style={muted}>{step.what === "preview" ? "Checking what would change…" : "Fixing permissions…"}</Text>;
  if (step.at === "failed") {
    return (
      <Card theme={theme} title="Fix permissions">
        <Text style={{ color: theme.colors.statusDanger }}>{step.message}</Text>
        <ActionButton theme={theme} label="Close" onPress={() => setStep({ at: "idle" })} />
      </Card>
    );
  }
  if (step.at === "confirm") {
    const { preview } = step;
    return (
      <Card theme={theme} title="Fix permissions">
        {preview.changeCount > 0 ? (
          <>
            <Text style={{ color: theme.colors.foreground }}>
              {`Remove group and other write access from ${preview.changeCount} ${preview.changeCount === 1 ? "entry" : "entries"} owned by the daemon user (paths relative to MEUTE_ROOT). Nothing else is changed. The host scans again when you press Apply, so the count may differ from this preview.`}
            </Text>
            <Lists theme={theme} data={preview} />
            <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
              <ActionButton theme={theme} label="Apply" onPress={() => void send("apply")} />
              <ActionButton theme={theme} label="Cancel" onPress={() => setStep({ at: "idle" })} />
            </View>
          </>
        ) : (
          <>
            <Text style={{ color: theme.colors.foreground }}>Nothing can be fixed from here.</Text>
            <Lists theme={theme} data={preview} />
            <ActionButton theme={theme} label="Close" onPress={() => setStep({ at: "idle" })} />
          </>
        )}
      </Card>
    );
  }
  const { result } = step;
  return (
    <Card theme={theme} title="Fix permissions">
      {result.safe && result.applied ? (
        <Text style={{ color: theme.colors.statusSuccess }}>{`Fixed: ${result.changeCount} changed (counted when applying: it can differ from the preview). The Meute configuration is accepted now.`}</Text>
      ) : (
        <>
          <Text style={{ color: theme.colors.statusWarning }}>
            {result.applied
              ? `${result.changeCount} changed, but the configuration is still refused: ${result.message}`
              : `${result.changeCount} changed before the time limit; the rest was not reached, so it is not fixed yet: press Fix permissions again.`}
          </Text>
          <Lists theme={theme} data={{ ...result, changes: [], changeCount: 0 }} />
        </>
      )}
      <ActionButton theme={theme} label="Close" onPress={() => setStep({ at: "idle" })} />
    </Card>
  );
}
