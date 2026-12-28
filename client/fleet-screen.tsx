import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { Chip } from "./common";
import { SectionLiveContext } from "./section-live";
import { correctFleetOnTop, FleetHostContext, FleetOpenContext, openIdOf } from "./screen-cover";
import { FindingDetail } from "./finding-detail";
import { Inbox } from "./inbox";
import { Overview } from "./overview";
import { Readiness } from "./readiness";
import { Repos } from "./repos";
import { Results } from "./results";
import { Roadmap } from "./roadmap";
import { HealthAndRun } from "./run";
import { FleetSettings } from "./settings-screen";
import { newTurns } from "./turns";
import { DEFAULT_INBOX_FILTERS } from "./viewmodel";

type Section = "overview" | "roadmap" | "inbox" | "finding" | "repos" | "readiness" | "results" | "run" | "settings";
const SECTIONS: ReadonlyArray<{ id: Section; label: string }> = [
  { id: "overview", label: "Needs you" },
  { id: "inbox", label: "Inbox" },
  { id: "finding", label: "Finding" },
  { id: "repos", label: "Repos" },
  { id: "readiness", label: "Readiness" },
  { id: "roadmap", label: "Roadmap" },
  { id: "results", label: "Results" },
  { id: "run", label: "Health & run" },
  { id: "settings", label: "Settings" },
];

export function FleetScreen(props: PluginScreenProps) {
  const { theme, layout } = props;
  const [section, renderSection] = useState<Section>("overview");
  const [selected, setSelected] = useState<string | null>(null);
  // The inbox list as it was when the finding was opened. Never recomputed: a decided finding leaves the "New"
  // filter, and Previous and Next would then jump.
  const [order, setOrder] = useState<readonly string[]>([]);
  // Held here, not in Inbox: Inbox unmounts while a finding is open.
  const [filters, setFilters] = useState(DEFAULT_INBOX_FILTERS);
  // Held here, not in Overview: it unmounts when another section is chosen, while its calls may still be open.
  const [turns] = useState(newTurns);
  // The section asked for last. It differs from `section`, the one rendered, between a press that leaves and the render.
  const wanted = useRef(section);
  const setSection = (next: Section) => { wanted.current = next; renderSection(next); };
  // The repo picker is left as it is: it is a remembered choice, and the inbox says what it hides.
  const showNew = () => {
    setFilters((current) => ({ ...DEFAULT_INBOX_FILTERS, order: current.order, state: "new" }));
    setSection("inbox");
  };
  const compact = layout.compact;
  const hostId = props.host?.id ?? null;
  const openId = openIdOf(props.params);
  // A freshly mounted screen is on top; this corrects a leftover "covered" report.
  useEffect(() => { if (hostId !== null) correctFleetOnTop(hostId); }, [hostId]);

  return (
    <FleetHostContext.Provider value={hostId}>
    <FleetOpenContext.Provider value={openId}>
    <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
      <View style={{ paddingHorizontal: compact ? 12 : 20, paddingTop: compact ? 12 : 20, gap: 8 }}>
        <Text accessibilityRole="header" style={{ color: theme.colors.foreground, fontSize: compact ? 18 : 22 }}>
          Meute fleet
        </Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {SECTIONS.map((entry) => (
            <Chip key={entry.id} theme={theme} label={entry.label} selected={section === entry.id} onPress={() => setSection(entry.id)} />
          ))}
        </View>
      </View>
      <SectionLiveContext.Provider value={() => wanted.current === section}>
      <View style={{ flex: 1 }}>
        {section === "overview" ? <Overview theme={theme} compact={compact} turns={turns} onOpen={setSection} onShowNew={showNew} /> : null}
        {section === "inbox" ? (
          <Inbox theme={theme} compact={compact} filters={filters} onFilters={setFilters}
            onSelect={(id, shown) => { setSelected(id); setOrder(shown); setSection("finding"); }} />
        ) : null}
        {section === "finding" ? (
          <FindingDetail theme={theme} compact={compact} id={selected} onBack={() => setSection("inbox")}
            list={{ order, onGo: setSelected }} />
        ) : null}
        {section === "repos" ? <Repos theme={theme} compact={compact} /> : null}
        {section === "readiness" ? <Readiness theme={theme} compact={compact} /> : null}
        {section === "roadmap" ? <Roadmap theme={theme} compact={compact} /> : null}
        {section === "results" ? <Results theme={theme} compact={compact} /> : null}
        {section === "run" ? <HealthAndRun theme={theme} compact={compact} /> : null}
        {section === "settings" ? (
          <ScrollView contentContainerStyle={{ padding: compact ? 12 : 20, gap: 12 }}>
            <Text style={{ color: theme.colors.foregroundMuted }}>
              These are the same settings as Settings &gt; Plugins &gt; Meute Fleet.
            </Text>
            <FleetSettings {...props} />
          </ScrollView>
        ) : null}
      </View>
      </SectionLiveContext.Provider>
    </View>
    </FleetOpenContext.Provider>
    </FleetHostContext.Provider>
  );
}
