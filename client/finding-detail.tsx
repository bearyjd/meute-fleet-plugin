import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { Text, View } from "react-native";
import { getFindingRpc } from "../shared/contracts";
import { sanitizeText } from "../shared/validate";
import { ActionButton, Badge, Card, FreshnessBanner } from "./common";
import { Decide } from "./decide";
import { FindingFacts } from "./finding-facts";
import { monoFont } from "./mono-font";
import { Promote } from "./promote";
import { READ_REPORT, ReportReader } from "./report-reader";
import { usePolled } from "./use-polled";
import { DETAIL_STALE_MS, severityTone } from "./viewmodel";

interface Props {
  theme: PluginTheme;
  compact: boolean;
  id: string | null;
  onBack(): void;
  /** The inbox list this finding was opened from, for Previous and Next. */
  list?: { order: readonly string[]; onGo(id: string): void };
  /** Set while a finding is open: to be called before the screen goes to another section. */
  leaving?: RefObject<(() => void) | null>;
}

function Neighbours({ theme, id, list, held }: { theme: PluginTheme; id: string; list: NonNullable<Props["list"]>; held: boolean }) {
  const { order, onGo } = list;
  const index = order.indexOf(id);
  if (index < 0) return null;
  const previous = order[index - 1];
  const next = order[index + 1];
  const muted = { color: theme.colors.foregroundMuted };
  return (
    <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
      {!held && previous !== undefined ? <ActionButton theme={theme} label="Previous" onPress={() => onGo(previous)} /> : null}
      <Text style={muted}>{`${index + 1} of ${order.length}`}</Text>
      {!held && next !== undefined ? <ActionButton theme={theme} label="Next" onPress={() => onGo(next)} /> : null}
      {held ? <Text style={muted}>Finish this decision first</Text> : null}
    </View>
  );
}

function Detail({ theme, compact, id, onBack, list, leaving }: Omit<Props, "id"> & { id: string }) {
  const call = useRpc(getFindingRpc);
  const { state, loading, now, refresh } = usePolled(call, { id }, null, DETAIL_STALE_MS);
  const detail = state.data;
  const [reloads, setReloads] = useState(0);
  const reload = () => { refresh(); setReloads((count) => count + 1); };
  // Promote keeps its own copy of the finding: a decision must reach it, or it goes on offering a decided one.
  const [decided, setDecided] = useState(0);
  const onDecided = () => { refresh(); setDecided((count) => count + 1); };
  const [promoted, setPromoted] = useState(0);
  const onPromoted = () => { refresh(); setPromoted((count) => count + 1); };
  // Moving on unmounts the panels, and with them the request key of an unanswered decision.
  // The refs are what counts: a press can come before the last one was rendered.
  const pending = useRef({ decide: false, promote: false });
  const left = useRef(false);
  const [held, setHeld] = useState(false);
  const hold = useCallback((part: "decide" | "promote", on: boolean) => {
    if (on && left.current) return false; // a release always gets through
    pending.current[part] = on;
    setHeld(pending.current.decide || pending.current.promote);
    return true;
  }, []);
  const holdDecide = useCallback((on: boolean) => hold("decide", on), [hold]);
  const holdPromote = useCallback((on: boolean) => hold("promote", on), [hold]);
  // Leaving can be undone before it is rendered (Back, then the Finding section): this screen is then still here.
  const [leaves, setLeaves] = useState(0);
  useLayoutEffect(() => { left.current = false; }, [leaves]);
  const leave = useCallback(() => { left.current = true; setLeaves((count) => count + 1); }, []);
  useLayoutEffect(() => {
    if (!leaving) return undefined;
    leaving.current = leave;
    return () => { leaving.current = null; };
  }, [leaving, leave]);
  const go = (next: string) => {
    if (pending.current.decide || pending.current.promote) return;
    leave();
    list?.onGo(next);
  };
  const back = () => { leave(); onBack(); };
  return (
    <ScrollView contentContainerStyle={{ padding: compact ? 12 : 20, gap: 12 }}>
      <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
        <ActionButton theme={theme} label="Back to inbox" onPress={back} />
        <ActionButton theme={theme} label="Reload" onPress={reload} />
      </View>
      {list ? <Neighbours theme={theme} id={id} list={{ order: list.order, onGo: go }} held={held} /> : null}
      <FreshnessBanner theme={theme} state={state} now={now} baseMs={null} maxAgeMs={DETAIL_STALE_MS} onFixed={refresh} />
      <Text selectable style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{id}</Text>
      <FindingFacts theme={theme} id={id} reloadToken={reloads + decided + promoted} />
      <Decide theme={theme} id={id} reloadToken={reloads} onDecided={onDecided} onPending={holdDecide} />
      <Promote theme={theme} id={id} reloadToken={reloads + decided} onPromoted={onPromoted} onPending={holdPromote} />
      {detail ? (
        <Card theme={theme}>
          <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <Badge theme={theme} tone={severityTone(detail.severity)} label={detail.severity} />
            <Text selectable style={{ color: theme.colors.foreground, fontSize: 16, flexShrink: 1 }}>{detail.title}</Text>
          </View>
          {/* Report text is untrusted. It is shown only as plain, escaped Text: never as Markdown or HTML. */}
          <Text selectable style={{ color: theme.colors.foreground, fontFamily: monoFont(), fontSize: 13 }}>
            {sanitizeText(detail.excerpt, 20_000)}
          </Text>
          {detail.truncated ? (
            <Text style={{ color: theme.colors.statusWarning }}>{`Excerpt truncated. Press "${READ_REPORT}" to see all of it.`}</Text>
          ) : null}
        </Card>
      ) : loading ? (
        <Text style={{ color: theme.colors.foregroundMuted }}>Loading…</Text>
      ) : null}
      {detail ? <ReportReader theme={theme} id={id} reloadToken={reloads} /> : null}
    </ScrollView>
  );
}

export function FindingDetail({ theme, compact, id, onBack, list, leaving }: Props) {
  if (id === null) {
    return (
      <View style={{ padding: 20 }}>
        <Text style={{ color: theme.colors.foregroundMuted }}>Select a finding in the Inbox to read its report excerpt.</Text>
      </View>
    );
  }
  // Keyed by id so a different finding never shows the previous one's text.
  return <Detail key={id} theme={theme} compact={compact} id={id} onBack={onBack} list={list} leaving={leaving} />;
}
