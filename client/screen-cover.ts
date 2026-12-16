import { createContext, useContext, useSyncExternalStore } from "react";

// Whether the Fleet screen is the route on top, per Paseo host. Paseo gives a screen no
// focus signal, but the sidebar item is told which of this plugin's screens is open on its
// host (`currentScreen`). The item publishes that here and polling reads it. The signal fails
// open: a host that never published counts as visible, so polling is paused only when the item
// positively reports another route on top. The report is cleared when the item unmounts
// (a phone drawer closing): a report with no publisher alive is unknown, so it counts as visible
// and polling resumes rather than staying paused with nothing left to correct it. A newly
// mounted Fleet screen also publishes true.
const current = new Map<string, boolean>();
const listeners = new Set<() => void>();
const emit = () => { for (const listener of [...listeners]) listener(); };

/** Publish whether the Fleet screen is on top for a host. */
export function publishFleetOnTop(hostId: string, onTop: boolean): void {
  if (current.get(hostId) === onTop) return;
  current.set(hostId, onTop);
  emit();
}

/** Forget a host's signal (reset); its screens count as visible again. */
export function clearFleetOnTop(hostId: string): void {
  if (current.delete(hostId)) emit();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

/** The host id of the surrounding Fleet screen, or null outside one (always visible). */
export const FleetHostContext = createContext<string | null>(null);

/** False only while the Fleet screen's host reports another route on top of it. */
export function useScreenVisible(): boolean {
  const hostId = useContext(FleetHostContext);
  return useSyncExternalStore(subscribe, () => (hostId === null ? true : current.get(hostId) !== false));
}
