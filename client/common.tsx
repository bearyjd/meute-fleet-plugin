import type { PluginTheme } from "@getpaseo/plugin";
import { useContext, useId, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { FixNotice, FixPermissions } from "./fix-permissions";
import { FleetHostContext } from "./screen-cover";
import { SectionLiveContext } from "./section-live";
import { freshness, type PollState, type Tone } from "./viewmodel";

export function toneColor(theme: PluginTheme, tone: Tone): string {
  switch (tone) {
    case "success":
      return theme.colors.statusSuccess;
    case "warning":
      return theme.colors.statusWarning;
    case "danger":
      return theme.colors.statusDanger;
    default:
      return theme.colors.foregroundMuted;
  }
}

interface Props {
  theme: PluginTheme;
}

/** Plain text only: React Native <Text> never interprets markup, so report text stays inert. */
export function Badge({ theme, tone, label }: Props & { tone: Tone; label: string }) {
  const color = toneColor(theme, tone);
  return (
    <View style={{ borderWidth: 1, borderColor: color, borderRadius: 6, paddingHorizontal: 6, paddingVertical: 1 }}>
      <Text style={{ color, fontSize: 12 }}>{label}</Text>
    </View>
  );
}

export function Card({ theme, title, children }: Props & { title?: string; children: ReactNode }) {
  return (
    <View
      style={{
        backgroundColor: theme.colors.surface1,
        borderColor: theme.colors.border,
        borderWidth: 1,
        borderRadius: 10,
        padding: 12,
        gap: 8,
      }}
    >
      {title ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>{title}</Text> : null}
      {children}
    </View>
  );
}

/** `selected` is left out for a chip that only does something: it has no on or off to announce. */
export function Chip({
  theme, label, selected, onPress,
}: Props & { label: string; selected?: boolean; onPress(): void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      aria-pressed={selected} // react-native-web ignores accessibilityState, and aria-selected is not valid on a button
      accessibilityLabel={label}
      onPress={onPress}
      style={{
        paddingHorizontal: 12,
        paddingVertical: 8,
        borderRadius: 16,
        borderWidth: 1,
        borderColor: selected ? theme.colors.accent : theme.colors.border,
        backgroundColor: selected ? theme.colors.accent : theme.colors.surface1,
      }}
    >
      <Text style={{ color: selected ? theme.colors.accentForeground : theme.colors.foreground, fontSize: 13 }}>
        {label}
      </Text>
    </Pressable>
  );
}

/**
 * Always says how old the data is ("as of HH:MM"), and turns into a warning when it is stale
 * (failed call, older than 2x the poll period or than maxAgeMs, or resumed from background before the new answer),
 * so old data is never presented as current.
 */
export function FreshnessBanner({ theme, state, now, baseMs, maxAgeMs, onFixed }: Props & {
  state: PollState<unknown>; now: number; baseMs: number | null;
  /** For data that is not polled: how old an answer may get before it is marked stale. */
  maxAgeMs?: number;
  /** Refresh the screen's own data; the "Fix permissions" button is offered only when this is given. */
  onFixed?: () => void;
}) {
  const view = freshness(state, now, baseMs, maxAgeMs);
  const scope = { owner: useId(), hostId: useContext(FleetHostContext) };
  // The confirmation of a fix outlives the refusal's banner, but not a new refusal, and only this banner shows it.
  const notice = onFixed && !state.error ? <FixNotice theme={theme} scope={scope} lastOkAt={state.lastOkAt} /> : null;
  if (view.label === null) {
    const asOf = view.asOf ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{view.asOf}</Text> : null;
    return notice ? <>{notice}{asOf}</> : asOf;
  }
  return (
    <View accessibilityRole="alert" accessibilityLiveRegion="polite" style={{ borderColor: theme.colors.statusWarning, borderWidth: 1, borderRadius: 8, padding: 8, gap: 2 }}>
      <Text style={{ color: theme.colors.statusWarning }}>{view.label}</Text>
      {state.error ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{state.error.message}</Text> : null}
      {state.error?.fixable === true && onFixed ? <FixPermissions theme={theme} onFixed={onFixed} scope={scope} /> : null}
    </View>
  );
}

export function ActionButton({ theme, label, onPress }: Props & { label: string; onPress(): void }) {
  const live = useContext(SectionLiveContext);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={() => { if (live()) onPress(); }}
      style={{ alignSelf: "flex-start", paddingHorizontal: 14, paddingVertical: 10, borderRadius: 8, borderWidth: 1, borderColor: theme.colors.border }}
    >
      <Text style={{ color: theme.colors.foreground }}>{label}</Text>
    </Pressable>
  );
}
