import { useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsInput, SettingsSection, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { useCallback, useContext, useMemo, useRef, useState } from "react";
import { Text } from "react-native";
import { fleetSettings, type FleetSettingsValues } from "../shared/settings";
import { SectionLiveContext } from "./section-live";
import { FIELD_LABELS, FIELD_ORDER, validateDraft } from "./settings-form";

const trimmed = (values: FleetSettingsValues): FleetSettingsValues => ({
  ...(Object.fromEntries(FIELD_ORDER.map((field) => [field, values[field].trim()])) as Omit<FleetSettingsValues, "allowDecisions" | "allowManagedRuns" | "allowPromote" | "allowRoadmap">),
  allowDecisions: values.allowDecisions === true,
  allowPromote: values.allowPromote === true,
  allowRoadmap: values.allowRoadmap === true,
  allowManagedRuns: values.allowManagedRuns === true,
});
const sameValues = (a: FleetSettingsValues, b: FleetSettingsValues): boolean =>
  FIELD_ORDER.every((field) => a[field] === b[field]) && a.allowDecisions === b.allowDecisions
  && a.allowPromote === b.allowPromote && a.allowRoadmap === b.allowRoadmap
  && a.allowManagedRuns === b.allowManagedRuns;

function Form({ values, revision, save, saving, saveError, onReload, warningColor }: {
  values: FleetSettingsValues; revision: string; saving: boolean; saveError: string | null; warningColor: string;
  save(values: FleetSettingsValues, revision: string): Promise<boolean>;
  onReload(): void;
}) {
  const live = useContext(SectionLiveContext);
  // Optimistic concurrency: the draft is saved against the revision it was based on, so the host
  // rejects it if another client saved meanwhile, instead of silently reverting that change.
  const [baseRevision, setBaseRevision] = useState(revision);
  const [draft, setDraft] = useState(values);
  const [, rerender] = useState(0);
  // What our last successful save stored. The first document that differs from the base, or
  // that holds exactly these values, settles it once: ours only if it holds these values. A
  // no-op save (same content, same revision) settles at once, so it cannot adopt a later save
  // of another client.
  const saved = useRef<FleetSettingsValues | null>(null);
  let base = baseRevision;
  if (saved.current !== null && (revision !== baseRevision || sameValues(values, saved.current))) {
    if (sameValues(values, saved.current)) {
      base = revision;
      if (revision !== baseRevision) setBaseRevision(revision);
    }
    saved.current = null;
  }
  const errors = useMemo(() => validateDraft(draft), [draft]);
  const invalid = Object.keys(errors).length > 0;
  const conflict = revision !== base;
  const onSave = useCallback(async () => {
    const sending = trimmed(draft);
    if (!(await save(sending, baseRevision))) return;
    saved.current = sending;
    rerender((tick) => tick + 1);
  }, [save, draft, baseRevision]);
  return (
    <SettingsSection title="Meute Fleet">
      <SettingsCard>
        {conflict ? (
          <>
            <Text style={{ color: warningColor }}>
              Settings changed on another client. Saving is off until you reload to see them (your unsaved edits are discarded).
            </Text>
            <SettingsAction label="Settings changed elsewhere" actionLabel="Reload" onPress={onReload} />
          </>
        ) : null}
        {FIELD_ORDER.map((field) => (
          <SettingsInput
            key={field}
            label={FIELD_LABELS[field].label}
            hint={FIELD_LABELS[field].hint}
            initialValue={values[field]}
            error={errors[field] ?? null}
            disabled={saving}
            onChangeText={(text) => setDraft((current) => ({ ...current, [field]: text }))}
          />
        ))}
        <SettingsSwitch
          label="Allow dismiss and resolve"
          hint="Off: findings are read-only. On: anyone who can manage this daemon can record decisions in Meute."
          value={draft.allowDecisions === true}
          disabled={saving}
          onValueChange={(allowDecisions) => setDraft((current) => ({ ...current, allowDecisions }))}
        />
        <SettingsSwitch
          label="Allow managed run controls"
          hint="Off: no run controls. On: anyone who can manage this daemon, and every plugin or device sharing it, can start, stop and reconcile runs that spend the Claude subscription, with the scopes of the Meute token in the connection file. Needs a Meute build with the managed API."
          value={draft.allowManagedRuns === true}
          disabled={saving}
          onValueChange={(allowManagedRuns) => setDraft((current) => ({ ...current, allowManagedRuns }))}
        />
        <SettingsSwitch
          label="Allow promoting findings to tickets"
          hint="Off: no promote button. On: anyone who can manage this daemon can turn a finding into a Meute ticket. Meute's own weekly run later drafts a fix for it on a local branch, which spends the Claude subscription. Meute pushes only for a repo set up for it in its manifest (push, review, a publish token), after its review approves, as a draft pull request; it never merges. There is no undo."
          value={draft.allowPromote === true}
          disabled={saving}
          onValueChange={(allowPromote) => setDraft((current) => ({ ...current, allowPromote }))}
        />
        <SettingsSwitch
          label="Allow roadmap controls"
          hint="Off: the roadmap can only be read. On: anyone who can manage this daemon can approve roadmap items and start, pause or stop the work. Meute then builds and reviews item after item on the Claude and Codex subscriptions, within its budget and quota limits, and pushes a draft pull request for a repo set up for it. It never merges."
          value={draft.allowRoadmap === true}
          disabled={saving}
          onValueChange={(allowRoadmap) => setDraft((current) => ({ ...current, allowRoadmap }))}
        />
        <SettingsAction label="Settings" actionLabel="Save" disabled={saving || invalid || conflict} onPress={() => { if (live()) void onSave(); }} error={saveError} />
      </SettingsCard>
    </SettingsSection>
  );
}

export function FleetSettings({ theme }: PluginSurfaceProps) {
  const settings = useSettings(fleetSettings);
  // Bumping the key remounts the form: a fresh draft and base revision from the current document.
  const [formKey, setFormKey] = useState(0);
  const live = useContext(SectionLiveContext);
  const muted = useMemo(() => ({ color: theme.colors.foregroundMuted }), [theme]);
  // Reset discards the stored document, so it takes a second press. The confirmation is for the
  // revision that was showing when Reset was pressed: a different revision (another client wrote,
  // or a reload read a new one) clears it, so returning to the same bytes later still asks again,
  // and so does leaving the invalid status.
  const [confirmingRevision, setConfirmingRevision] = useState<string | null>(null);
  if (confirmingRevision !== null && (settings.status !== "invalid" || settings.revision !== confirmingRevision)) {
    setConfirmingRevision(null);
  }
  const confirmingReset = confirmingRevision !== null;
  const { reload } = settings;
  const onReload = useCallback(() => {
    setConfirmingRevision(null);
    setFormKey((key) => key + 1);
    void reload();
  }, [reload]);
  if (settings.status === "loading") return <Text style={muted}>Loading settings…</Text>;
  if (settings.status !== "ready") {
    return (
      <SettingsSection title="Meute Fleet">
        <Text style={muted}>{settings.error}</Text>
        <SettingsAction label="Try again" actionLabel="Reload" onPress={onReload} />
        {settings.status === "invalid" ? (
          confirmingReset ? (
            <>
              <Text style={muted}>Discard stored settings?</Text>
              <SettingsAction
                label="This cannot be undone"
                actionLabel="Discard"
                onPress={() => { if (!live()) return; setConfirmingRevision(null); void settings.reset(); }}
              />
              <SettingsAction label="Keep the stored settings" actionLabel="Cancel" onPress={() => setConfirmingRevision(null)} />
            </>
          ) : (
            <SettingsAction label="Discard the stored settings and start empty" actionLabel="Reset" onPress={() => setConfirmingRevision(settings.revision)} />
          )
        ) : null}
      </SettingsSection>
    );
  }
  return (
    <Form
      key={formKey}
      values={settings.values}
      revision={settings.revision}
      saving={settings.saving}
      saveError={settings.saveError}
      save={settings.save}
      onReload={onReload}
      warningColor={theme.colors.statusWarning}
    />
  );
}
