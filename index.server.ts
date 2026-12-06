import type { PluginServerContext } from "@getpaseo/plugin/server";
import { listManaged, writeManaged } from "./server/managed";
import { resolveConfig, type FleetConfig } from "./server/config";
import { decide, getFinding, health, listFindings, readiness, runStatus } from "./server/fleet";
import {
  decideRpc, type Envelope, getFindingRpc, healthRpc, listFindingsRpc, managedListRpc,
  managedReconcileRpc, managedStartRpc, managedStopRpc, readinessRpc, runStatusRpc,
} from "./shared/contracts";
import { fleetSettings } from "./shared/settings";

const failed = (code: "invalid_config" | "internal", message: string): Envelope<never> => ({
  ok: false,
  observedAt: new Date().toISOString(),
  error: { code, message },
});

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(fleetSettings);

  // Reads the current settings on every call, so a saved change applies without a reload.
  // Nothing thrown here may reach the plugin process: every failure becomes an envelope.
  const guarded =
    <Input, Output>(run: (config: FleetConfig, input: Input) => Promise<Envelope<Output>>) =>
    async (input: Input): Promise<Envelope<Output>> => {
      try {
        const state = await settings.read();
        if (state.status !== "ready") return failed("invalid_config", "The plugin settings are not valid");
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
  server.handle(managedListRpc, guarded((config) => listManaged(config.meuteRoot)));
  server.handle(managedStartRpc, guarded((config, { selectionId }) =>
    writeManaged(config.meuteRoot, "start", selectionId)));
  server.handle(managedStopRpc, guarded((config, { runId }) =>
    writeManaged(config.meuteRoot, "stop", runId)));
  server.handle(managedReconcileRpc, guarded((config, { runId }) =>
    writeManaged(config.meuteRoot, "reconcile", runId)));
  return () => {};
}
