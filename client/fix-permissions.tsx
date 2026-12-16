// "Fix permissions" for an "Unsafe configuration" refusal the host says is fixable. Preview first (the host
// changes nothing), an explicit confirmation, then apply; the host re-scans on apply, so nothing listed here is
// sent back. Success is shown only when the host's own re-check passes.
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { useRef, useState } from "react";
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
  not_openable: "cannot be opened by the daemon user: fix on the host",
  above_root: "a directory above MEUTE_ROOT: fix on the host",
  path_directory: "a configured PATH directory: fix on the host",
};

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

export function FixPermissions({ theme, onFixed }: Props) {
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
              {`Remove group and other write access from ${preview.changeCount} ${preview.changeCount === 1 ? "entry" : "entries"} owned by the daemon user (paths relative to MEUTE_ROOT). Nothing else is changed.`}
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
      {result.safe ? (
        <Text style={{ color: theme.colors.statusSuccess }}>{`Fixed: ${result.changeCount} changed. The Meute configuration is accepted now.`}</Text>
      ) : (
        <>
          <Text style={{ color: theme.colors.statusWarning }}>
            {`${result.changeCount} changed, but the configuration is still refused: ${result.message}`}
          </Text>
          <Lists theme={theme} data={{ ...result, changes: [], changeCount: 0 }} />
        </>
      )}
      <ActionButton theme={theme} label="Close" onPress={() => setStep({ at: "idle" })} />
    </Card>
  );
}
