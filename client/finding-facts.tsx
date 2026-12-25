// What the inbox row says about a finding, on the screen where it is decided: read from the same list, whatever the
// action settings say. Plain text only: a location and an address can be copied, never opened.
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { useEffect } from "react";
import { Text, View } from "react-native";
import { listFindingsRpc } from "../shared/contracts";
import { isGithubPullUrl } from "../shared/results";
import { usePolled } from "./use-polled";
import { DETAIL_STALE_MS, findingStatus, freshness, reportAge } from "./viewmodel";

interface Props {
  theme: PluginTheme;
  id: string;
  /** Each change fetches the list again: Reload, or something was recorded. */
  reloadToken: number;
}

export function FindingFacts({ theme, id, reloadToken }: Props) {
  const list = useRpc(listFindingsRpc);
  const { state, now, refresh } = usePolled(list, {}, null, DETAIL_STALE_MS);
  useEffect(() => {
    if (reloadToken > 0) refresh();
  }, [reloadToken, refresh]);

  const muted = { color: theme.colors.foregroundMuted, fontSize: 13 };
  const finding = state.data?.findings.find((entry) => entry.id === id);
  const label = finding ? findingStatus(finding).label : "";
  const age = finding ? reportAge(finding.report, now) : null;
  return (
    <>
      {state.error ? <Text style={muted}>The finding&apos;s state and location could not be read.</Text> : null}
      {state.data ? (
        <View style={{ gap: 4, opacity: freshness(state, now, null, DETAIL_STALE_MS).stale ? 0.5 : 1 }}>
          {finding ? null : <Text style={muted}>This finding is no longer in the inbox list.</Text>}
          {label ? <Text style={muted}>{`State: ${label}`}</Text> : null}
          {finding?.location ? <Text selectable style={muted}>{`Location: ${finding.location}`}</Text> : null}
          {age ? <Text style={muted}>{age}</Text> : null}
          {finding?.verdict && finding.verdict !== label ? <Text style={muted}>{`Verdict: ${finding.verdict}`}</Text> : null}
          {isGithubPullUrl(finding?.pr) ? <Text selectable style={muted}>{`Pull request: ${finding?.pr}`}</Text> : null}
        </View>
      ) : null}
    </>
  );
}
