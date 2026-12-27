import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import { isSafeAbsolutePath, isSafePathList } from "./validate";

const optionalPath = (message: string) =>
  z
    .string()
    .trim()
    .default("")
    .refine((value) => value === "" || isSafeAbsolutePath(value), message);

/**
 * Nothing here searches the filesystem: every value is empty until an operator types it.
 * Empty means "not configured" and the RPCs answer with a structured not_configured error.
 */
export const fleetSettings = defineSettings({
  id: "meute-fleet",
  scope: "host",
  version: 1,
  schema: z.object({
    meutePath: optionalPath("Enter the absolute path of bin/meute"),
    meuteRoot: optionalPath("Enter the absolute path of the Meute checkout"),
    readinessRecordPath: optionalPath("Enter the absolute path of the readiness record JSON"),
    readinessPolicyPath: optionalPath("Enter the absolute path of the owner policy JSON"),
    runnerPath: z
      .string()
      .trim()
      .default("")
      .refine((value) => value === "" || isSafePathList(value), "Enter absolute directories"),
    xdgRuntimeDir: optionalPath("Enter an absolute directory"),
    // Empty unless the operator enters it: it hands a GitHub login to the one command that asks GitHub (roadmap deliver).
    ghConfigDir: optionalPath("Enter an absolute directory"),
    // Off unless the operator turns it on: the plugin is read-only until then.
    allowDecisions: z.boolean().default(false),
    // Off unless the operator turns it on: no managed-run socket or token file is touched until then.
    allowManagedRuns: z.boolean().default(false),
    // Off unless the operator turns it on: promoting a finding writes a ticket that Meute's unattended
    // code-writing tier later acts on, which is more than an inbox label, so it is not part of allowDecisions.
    allowPromote: z.boolean().default(false),
    // Off unless the operator turns it on: starting the roadmap has Meute build, review and, where a repo is set
    // up for it, push draft pull requests, item after item.
    allowRoadmap: z.boolean().default(false),
  }),
});

export type FleetSettingsValues = z.output<typeof fleetSettings.schema>;
