import type { PluginServerContext } from "@getpaseo/plugin/server";
import { listManaged, readBudget, setBudget, writeManaged } from "./server/managed";
import { readScope, reviewRepo, setScope } from "./server/scope";
import { resolveConfig, resolveUnchecked, type FleetConfig } from "./server/config";
import { fixPermissions } from "./server/fixperms";
import { describeError } from "./server/log-error";
import { promote } from "./server/promote";
import { actOnRoadmap, readRoadmap } from "./server/roadmap";
import { decide, getFinding, getReport, health, listFindings, listResults, readiness, runStatus } from "./server/fleet";
import {
  budgetRpc, budgetSetRpc, decideRpc, type Envelope, type FixPermissionsData, fixPermissionsRpc, getFindingRpc, getReportRpc, healthRpc, listFindingsRpc, managedListRpc, promoteRpc,
  managedReconcileRpc, managedStartRpc, managedStopRpc, readinessRpc, repoReviewRpc, resultsRpc, roadmapActRpc, roadmapRpc, runStatusRpc,
  scopeRpc, scopeSetRpc,
} from "./shared/contracts";
import { fleetSettings } from "./shared/settings";

const failed = (code: "invalid_config" | "internal" | "disabled", message: string): Envelope<never> => ({
  ok: false,
  observedAt: new Date().toISOString(),
  error: { code, message },
});

async function runFix(config: FleetConfig, mode: "preview" | "apply"): Promise<Envelope<FixPermissionsData>> {
  const result = await fixPermissions(config, mode);
  const observedAt = new Date().toISOString();
  return result.ok ? { ok: true, observedAt, data: result.data } : { ok: false, observedAt, error: result.error };
}

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(fleetSettings);

  // Reads the current settings on every call, so a saved change applies without a reload.
  // Nothing thrown here may reach the plugin process: every failure becomes an envelope.
  const guarded =
    <Input, Output>(run: (config: FleetConfig, input: Input) => Promise<Envelope<Output>>,
      needs?: "allowManagedRuns",
      // fleet.permissions.fix is the one handler that must run on a configuration the safety check refuses.
      resolve: typeof resolveConfig = resolveConfig) =>
    async (input: Input): Promise<Envelope<Output>> => {
      try {
        const state = await settings.read();
        if (state.status !== "ready") return failed("invalid_config", "The plugin settings are not valid");
        // Managed runs are off unless switched on: refuse before anything is resolved or opened.
        if (needs !== undefined && state.values[needs] !== true) {
          return failed("disabled", "Managed run controls are turned off in the plugin settings");
        }
        const config = await resolve(state.values);
        if (!config.ok) return { ok: false, observedAt: new Date().toISOString(), error: config.error };
        return await run(config.data, input);
      } catch (error) {
        console.error("meute-fleet handler failed:", describeError(error));
        return failed("internal", "Unexpected error");
      }
    };

  // The existing CLI surface and its finding decisions.
  server.handle(listFindingsRpc, guarded((config) => listFindings(config)));
  server.handle(getFindingRpc, guarded(getFinding));
  server.handle(getReportRpc, guarded(getReport));
  server.handle(readinessRpc, guarded((config) => readiness(config)));
  server.handle(healthRpc, guarded((config) => health(config)));
  server.handle(runStatusRpc, guarded(runStatus));
  server.handle(resultsRpc, guarded((config) => listResults(config)));
  server.handle(decideRpc, guarded(decide));
  server.handle(promoteRpc, guarded(promote));
  server.handle(roadmapRpc, guarded((config) => readRoadmap(config)));
  server.handle(roadmapActRpc, guarded(actOnRoadmap));
  server.handle(managedListRpc, guarded((config) => listManaged(config), "allowManagedRuns"));
  server.handle(managedStartRpc, guarded((config, { selectionId }) =>
    writeManaged(config, "start", selectionId), "allowManagedRuns"));
  server.handle(managedStopRpc, guarded((config, { runId }) =>
    writeManaged(config, "stop", runId), "allowManagedRuns"));
  server.handle(managedReconcileRpc, guarded((config, { runId }) =>
    writeManaged(config, "reconcile", runId), "allowManagedRuns"));
  server.handle(budgetRpc, guarded((config) => readBudget(config), "allowManagedRuns"));
  server.handle(budgetSetRpc, guarded((config, input) => setBudget(config, input), "allowManagedRuns"));
  server.handle(scopeRpc, guarded((config) => readScope(config), "allowManagedRuns"));
  server.handle(scopeSetRpc, guarded((config, input) => setScope(config, input), "allowManagedRuns"));
  server.handle(repoReviewRpc, guarded((config, input) => reviewRepo(config, input), "allowManagedRuns"));
  // Settings are client input: the paths are re-validated (not re-trusted) and the handler scans the tree
  // itself. No setting gates it: it only removes group/other write bits, only from entries the refusal
  // names and the daemon user owns, so it grants nothing and is wanted exactly when the refusal appears.
  server.handle(fixPermissionsRpc, guarded((config, { mode }) => runFix(config, mode), undefined, resolveUnchecked));
  return () => {};
}
