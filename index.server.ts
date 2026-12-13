import type { PluginServerContext } from "@getpaseo/plugin/server";
import { listManaged, readBudget, setBudget, writeManaged } from "./server/managed";
import { resolveConfig, type FleetConfig } from "./server/config";
import { decide, getFinding, health, listFindings, readiness, runStatus } from "./server/fleet";
import {
  budgetRpc, budgetSetRpc, decideRpc, type Envelope, getFindingRpc, healthRpc, listFindingsRpc, managedListRpc,
  managedReconcileRpc, managedStartRpc, managedStopRpc, readinessRpc, runStatusRpc,
} from "./shared/contracts";
import { fleetSettings } from "./shared/settings";

const failed = (code: "invalid_config" | "internal" | "disabled", message: string): Envelope<never> => ({
  ok: false,
  observedAt: new Date().toISOString(),
  error: { code, message },
});

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(fleetSettings);

  // Reads the current settings on every call, so a saved change applies without a reload.
  // Nothing thrown here may reach the plugin process: every failure becomes an envelope.
  const guarded =
    <Input, Output>(run: (config: FleetConfig, input: Input) => Promise<Envelope<Output>>,
      needs?: "allowManagedRuns") =>
    async (input: Input): Promise<Envelope<Output>> => {
      try {
        const state = await settings.read();
        if (state.status !== "ready") return failed("invalid_config", "The plugin settings are not valid");
        // Managed runs are off unless switched on: refuse before anything is resolved or opened.
        if (needs !== undefined && state.values[needs] !== true) {
          return failed("disabled", "Managed run controls are turned off in the plugin settings");
        }
        const config = await resolveConfig(state.values);
        if (!config.ok) return { ok: false, observedAt: new Date().toISOString(), error: config.error };
        return await run(config.data, input);
      } catch (error) {
        console.error("meute-fleet handler failed:", error instanceof Error ? error.name : "unknown");
        return failed("internal", "Unexpected error");
      }
    };

  // The existing CLI surface and its finding decisions.
  server.handle(listFindingsRpc, guarded((config) => listFindings(config)));
  server.handle(getFindingRpc, guarded(getFinding));
  server.handle(readinessRpc, guarded((config) => readiness(config)));
  server.handle(healthRpc, guarded((config) => health(config)));
  server.handle(runStatusRpc, guarded(runStatus));
  server.handle(decideRpc, guarded(decide));
  server.handle(managedListRpc, guarded((config) => listManaged(config), "allowManagedRuns"));
  server.handle(managedStartRpc, guarded((config, { selectionId }) =>
    writeManaged(config, "start", selectionId), "allowManagedRuns"));
  server.handle(managedStopRpc, guarded((config, { runId }) =>
    writeManaged(config, "stop", runId), "allowManagedRuns"));
  server.handle(managedReconcileRpc, guarded((config, { runId }) =>
    writeManaged(config, "reconcile", runId), "allowManagedRuns"));
  server.handle(budgetRpc, guarded((config) => readBudget(config), "allowManagedRuns"));
  server.handle(budgetSetRpc, guarded((config, input) => setBudget(config, input), "allowManagedRuns"));
  return () => {};
}
