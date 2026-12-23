import { z } from "zod";

import { projectCreateSchema } from "./project.js";

/**
 * The settings version this schema implements, published at https://zinn.sh/schemas/settings/v<N>.json.
 * After changing the schema, run `bun run settings-schema`.
 * Raise the number first only for a breaking change:
 *  one that makes a valid file rejected or read differently, such as a removed or renamed setting.
 */
export const SETTINGS_VERSION = 1;

/**
 * - off: collect nothing
 * - local: collect on this machine and send nothing
 */
export const telemetryModeSchema = z.enum(["off", "local"]);
export type TelemetryMode = z.infer<typeof telemetryModeSchema>;

/**
 * Which claims count as nearby.
 * - folder: claims made from exactly the caller's working directory
 */
export const nearbySessionsSchema = z.array(z.enum(["folder"]));
export type NearbySessions = z.infer<typeof nearbySessionsSchema>;

/** SQLite takes the busy timeout as a signed 32-bit integer. */
const MAX_BUSY_TIMEOUT_MS = 2_147_483_647;

/** The content of a settings file, global or per codebase. Descriptions show in editors through the published JSON Schema. */
export const settingsSchema = z
  .strictObject({
    $schema: z.string().optional().describe("The address of this file's JSON Schema, for editors."),
    defaultProject: projectCreateSchema.shape.key
      .optional()
      .describe(
        "The project key used to scope results to the specificed project board when no explicit key is given. Local setting overrides the global one. An explicitly given key in a command overrides both.",
      ),
    busyTimeoutMs: z
      .number()
      .int()
      .min(0)
      .max(MAX_BUSY_TIMEOUT_MS)
      .optional()
      .describe(
        "How many milliseconds a command waits for another Zinn process to finish writing before it fails as busy. 0 fails at once. Defaults to 30000. Local setting overrides the global one.",
      ),
    storage: z
      .strictObject({
        directory: z
          .string()
          .describe(
            "The Zinn directory, which holds data/zinn.sqlite and backups/. A relative path is relative to the folder of this file, and a leading ~ means your home folder. ZINN_DIR, when set, takes precedence.",
          ),
      })
      .optional()
      .describe("Where Zinn keeps its data."),
    telemetry: z
      .strictObject({
        mode: telemetryModeSchema
          .optional()
          .describe(
            "off collects nothing. local records command usage in the telemetry folder of the Zinn directory and sends nothing off this machine. Defaults to local, or to off when ZINN_NO_TELEMETRY or DO_NOT_TRACK is exactly 1. A value here overrides both environment variables.",
          ),
        maxMegabytes: z
          .number()
          .int()
          .positive()
          .optional()
          .describe(
            "The total size of telemetry record files, in whole megabytes of 1,048,576 bytes. A run that starts a new file deletes the oldest ones to bring the total under this limit. Defaults to 100. Read only from the global settings file. zinn.local.json cannot set it.",
          ),
        maxAgeDays: z
          .number()
          .int()
          .positive()
          .optional()
          .describe(
            "How many days Zinn keeps telemetry records. Defaults to 90. Read only from the global settings file. zinn.local.json cannot set it.",
          ),
      })
      .optional()
      .describe(
        "Whether Zinn records local usage measurements, how much space they may use and how long they are kept.",
      ),
    hints: z
      .strictObject({
        nearbySessions: nearbySessionsSchema
          .optional()
          .describe(
            'Which live claims of other sessions task claim points out on stderr. "folder" means claims made from the same folder. [] turns the line off. Defaults to ["folder"]. A local list replaces the global one.',
          ),
        claimedTasks: z
          .boolean()
          .optional()
          .describe(
            "Whether Zinn prints a note on stderr when you release someone else's claim, or when you comment on a task they are holding, add a blocker to it or mark it as a duplicate. It applies to task move, task archive, task relation create and the comment commands. Defaults to true. A local value overrides the global one.",
          ),
      })
      .optional()
      .describe("Extra lines that commands print on stderr to point out something useful."),
    hooks: z
      .record(
        z.string().min(1),
        z
          .strictObject({
            command: z
              .string()
              .min(1)
              .describe(
                "The command to run through the platform shell after each saved change. It gets the change's activity records on stdin, one JSON object per line.",
              ),
            timeout: z
              .number()
              .positive()
              .optional()
              .describe(
                "Seconds the hook may run before it is stopped with a warning. Defaults to 30.",
              ),
          })
          .describe("One hook, named by its key."),
      )
      .optional()
      .describe(
        "Commands Zinn runs after each saved change, one after another in the order listed. Read only from the global settings file. zinn.local.json cannot set them.",
      ),
  })
  .meta({ title: "Zinn settings" });

export type Settings = z.infer<typeof settingsSchema>;
export type HookSettings = NonNullable<Settings["hooks"]>[string];
