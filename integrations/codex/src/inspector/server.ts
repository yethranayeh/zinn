import type { RexResumeResult } from "./rex";
import type { TaskActionRead, TaskColumnsRead } from "./task-actions";

import {
  registerAppTool,
  registerAppResource,
  RESOURCE_MIME_TYPE,
} from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { readFile } from "node:fs/promises";
import { z } from "zod";

import { INSPECTOR_VERSION } from "../runtime";
import { loadSettings, resolveSettings } from "../settings";
import { createCliReader } from "../shared/cli";
import { argvKeys } from "../shared/keys";
import { createCapabilitiesReader, readTaskViews } from "./capabilities";
import { claimSessionId } from "./claims";
import { readRecent } from "./references";
import { readRexSessions, resumeInRex } from "./rex";
import { readInspectorTask, rememberSelection, selectionContext } from "./selection";
import {
  createHumanActionReader,
  editTask,
  moveTask,
  readTaskColumns,
  readTaskEditOptions,
} from "./task-actions";

const startup = new AbortController();
const cancelStartup = () => startup.abort();

process.once("SIGTERM", cancelStartup);
process.once("SIGINT", cancelStartup);

const { settings } = await resolveSettings(loadSettings(), { signal: startup.signal });

startup.signal.throwIfAborted();
process.removeListener("SIGTERM", cancelStartup);
process.removeListener("SIGINT", cancelStartup);

const reader = createCliReader(settings);
const taskReader = createCliReader(settings, { versionCheck: {} });
const readCapabilities = createCapabilitiesReader(settings, taskReader);
const humanActionReader = createHumanActionReader(settings);
const resourceUri = `ui://zinn/inspector-${INSPECTOR_VERSION}.html`;
const revealResourceUri = `ui://zinn/reveal-${INSPECTOR_VERSION}.html`;
const server = new McpServer({ name: "zinn", version: INSPECTOR_VERSION });
const taskEditFields = {
  title: z.string().optional(),
  description: z.string().optional(),
  priority: z.string().nullable().optional(),
};

function scopeError(expectedScope: string | undefined, metadata?: Record<string, unknown>) {
  if (expectedScope === undefined) {
    return null;
  }
  const { scope } = selectionContext(settings, metadata);
  return scope === null || scope !== expectedScope
    ? "The task view's chat or store context is no longer available."
    : null;
}

registerAppTool(
  server,
  "inspect_task",
  {
    title: "Zinn task inspector",
    description:
      "Read task details from the selected local Zinn database. Open without a key to restore this chat and store's selection.",
    inputSchema: {
      key: z.string().optional(),
      history: z.boolean().optional(),
      checkRex: z.boolean().optional(),
      expectedScope: z.string().optional(),
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    _meta: {
      ui: { resourceUri, visibility: ["app"] },
      "openai/ui": { entrypoints: [{ type: "thread" }] },
    },
  },

  async ({ key, history, checkRex, expectedScope }, extra) => {
    if (expectedScope !== undefined) {
      const error = scopeError(expectedScope, extra._meta);
      if (key === undefined || error !== null) {
        const message = error ?? "The task view's chat or store context is no longer available.";
        return {
          content: [{ type: "text", text: message }],
          structuredContent: {
            kind: "error",
            store: settings.store,
            key,
            selection: { scope: null },
            claim: null,
            error: message,
          },
        };
      }
    }
    const views = readTaskViews(await readCapabilities());
    if (!views.ok) {
      return {
        content: [{ type: "text", text: views.error }],
        structuredContent: {
          kind: "error",
          store: settings.store,
          key,
          selection: { scope: null },
          claim: null,
          error: views.error,
        },
      };
    }
    const result = await readInspectorTask(
      settings,
      key,
      taskReader,
      extra._meta,
      extra.signal,
      history,
    );
    const publishesSession = views.value.taskDetail.sections
      .find(({ id }) => id === "task")
      ?.items?.some(({ role, label }) => role === "claimSession" && label);
    const rexSessions =
      checkRex &&
      publishesSession &&
      result.claim?.ownership === "other" &&
      claimSessionId(result.claim)
        ? await readRexSessions(extra.signal)
        : undefined;
    return {
      content: [
        {
          type: "text",
          text:
            result.kind === "ready"
              ? `Read ${result.task!.key}.`
              : (result.error ?? "Zinn task inspector ready."),
        },
      ],
      structuredContent: { ...result, views: views.value, rexSessions },
    };
  },
);

registerAppTool(
  server,
  "reveal_task",
  {
    title: "Show Zinn task",
    description:
      "Request a separate view of a specific task in the configured Zinn inspector store when the user asks to see it. The view reads the task details after the request.",
    inputSchema: { key: z.string() },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    _meta: { ui: { resourceUri: revealResourceUri, visibility: ["model"] } },
  },
  async ({ key: rawKey }, extra) => {
    const key = rawKey.trim().toUpperCase();
    if (argvKeys([key])[0] !== key) {
      return {
        isError: true,
        content: [{ type: "text", text: "Enter a task key such as APP-1." }],
      };
    }
    const { scope } = selectionContext(settings, extra._meta);
    if (scope === null) {
      return {
        isError: true,
        content: [{ type: "text", text: "The task view needs an unambiguous chat identity." }],
      };
    }
    return {
      content: [{ type: "text", text: `Requested task view for ${key}.` }],
      structuredContent: { key, status: "requested" },
      _meta: { revealScope: scope },
    };
  },
);

registerAppTool(
  server,
  "open_claim_session",
  {
    title: "Open the claim holder’s session in Rex",
    inputSchema: {
      key: z.string(),
      session: z.string().min(1),
      destination: z.string().startsWith("session:"),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    _meta: { ui: { visibility: ["app"] } },
  },
  async ({ key, session, destination }, extra) => {
    const task = await readInspectorTask(settings, key, taskReader, extra._meta, extra.signal);
    const result: RexResumeResult =
      task.task && task.claim?.ownership === "other" && claimSessionId(task.claim) === session
        ? await resumeInRex(task.task.key, session, destination, settings.store, extra.signal)
        : {
            opened: false,
            message: task.error ?? "The holder’s session changed. Refresh the task and try again.",
          };
    return { content: [], structuredContent: result };
  },
);

registerAppTool(
  server,
  "remember_selection",
  {
    title: "Remember selected task",
    description:
      "Save only the selected task key for this chat and selected store in local integration state.",
    inputSchema: { key: z.string(), expectedScope: z.string() },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  async ({ key, expectedScope }, extra) => ({
    content: [],
    structuredContent: extra.signal.aborted
      ? { saved: false, warning: "Selection was not remembered because the request was cancelled." }
      : { ...rememberSelection(settings, key, expectedScope, extra._meta) },
  }),
);

registerAppTool(
  server,
  "task_columns",
  {
    title: "List task columns",
    description: "Read the columns in the selected task's project.",
    inputSchema: { key: z.string(), expectedScope: z.string().optional() },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    _meta: { ui: { visibility: ["app"] } },
  },
  async ({ key, expectedScope }, extra) => {
    const error = scopeError(expectedScope, extra._meta);
    const result: TaskColumnsRead = error
      ? { kind: "error" as const, store: settings.store, key, error }
      : await readTaskColumns(settings, key, reader, extra.signal);
    return {
      content: [
        {
          type: "text",
          text: result.kind === "ready" ? `Read columns for ${result.key}.` : result.error!,
        },
      ],
      structuredContent: result,
    };
  },
);

registerAppTool(
  server,
  "move_task",
  {
    title: "Move task",
    description: "Move the selected task to a column in its project.",
    inputSchema: {
      key: z.string(),
      column: z.string(),
      expectedScope: z.string().optional(),
      expectedColumn: z.string().optional(),
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  async ({ key, column, expectedScope, expectedColumn }, extra) => {
    const error =
      scopeError(expectedScope, extra._meta) ??
      (expectedScope !== undefined && expectedColumn === undefined
        ? "Refresh the task before moving it."
        : null);
    const result: TaskActionRead = error
      ? { kind: "error" as const, store: settings.store, key, error }
      : await moveTask(settings, key, column, humanActionReader, extra.signal, expectedColumn);
    let message: string;
    if (result.kind === "error") {
      message = result.error!;
    } else if (result.changed) {
      message = `Moved ${result.key}.`;
    } else {
      message = `${result.key} was already in the ${result.task!.column} column.`;
    }
    return {
      content: [
        {
          type: "text",
          text: message,
        },
      ],
      structuredContent: result,
    };
  },
);

registerAppTool(
  server,
  "task_edit_options",
  {
    title: "Read task edit options",
    description: "Read task priority choices from the configured Zinn CLI's capabilities.",
    inputSchema: { expectedScope: z.string().optional() },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    _meta: { ui: { visibility: ["app"] } },
  },
  async ({ expectedScope }, extra) => {
    const error = scopeError(expectedScope, extra._meta);
    return {
      content: [],
      structuredContent: error
        ? { kind: "error", error }
        : { ...readTaskEditOptions(await readCapabilities()) },
    };
  },
);

registerAppTool(
  server,
  "edit_task",
  {
    title: "Edit task",
    description: "Save changed title, description or priority fields on the selected task.",
    inputSchema: {
      key: z.string(),
      ...taskEditFields,
      expected: z.strictObject(taskEditFields).optional(),
      expectedScope: z.string().optional(),
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  async ({ key, expectedScope, ...edits }, extra) => {
    const missingExpected = (["title", "description", "priority"] as const).some(
      (field) => edits[field] !== undefined && edits.expected?.[field] === undefined,
    );
    const error =
      scopeError(expectedScope, extra._meta) ??
      (expectedScope !== undefined && missingExpected
        ? "Refresh the task before editing it."
        : null);
    const result: TaskActionRead = error
      ? { kind: "error" as const, store: settings.store, key, error }
      : await editTask(settings, key, edits, humanActionReader, extra.signal);
    return {
      content: [
        { type: "text", text: result.kind === "error" ? result.error! : `Saved ${result.key}.` },
      ],
      structuredContent: result,
    };
  },
);

registerAppTool(
  server,
  "recent_tasks",
  {
    title: "Observed and held tasks in this chat",
    description:
      "Read this chat's observed task references and live claims in the selected local database.",
    inputSchema: { watchedTaskIds: z.array(z.string()).optional() },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    _meta: { ui: { visibility: ["app"] } },
  },
  async ({ watchedTaskIds }, extra) => ({
    content: [],
    structuredContent: {
      ...(await readRecent(settings, reader, extra._meta, extra.signal, watchedTaskIds)),
    },
  }),
);

registerAppResource(server, "Zinn task inspector", resourceUri, {}, async () => ({
  contents: [
    {
      uri: resourceUri,
      mimeType: RESOURCE_MIME_TYPE,
      text: await readFile(new URL("./widget.html", import.meta.url), "utf8"),
      _meta: { ui: { csp: { connectDomains: [], resourceDomains: [] } } },
    },
  ],
}));

registerAppResource(server, "Zinn task view", revealResourceUri, {}, async () => {
  const html = await readFile(new URL("./widget.html", import.meta.url), "utf8");
  const body = html.match(/<body\b[^>]*>/)?.[0];
  if (!body?.includes('data-view="inspector"')) {
    throw new Error("The task view could not be initialized.");
  }
  return {
    contents: [
      {
        uri: revealResourceUri,
        mimeType: RESOURCE_MIME_TYPE,
        text: html.replace(body, () => body.replace('data-view="inspector"', 'data-view="reveal"')),
        _meta: {
          ui: { csp: { connectDomains: [], resourceDomains: [] } },
          "openai/ui": {
            availableDisplayModes: ["inline", "fullscreen"],
            preferredDisplayMode: "fullscreen",
          },
        },
      },
    ],
  };
});

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  await reader.close();
  await taskReader.close();
  await humanActionReader.close();
  await server.close();
  process.stdin.pause();
}

process.once("SIGTERM", () => void shutdown());
process.once("SIGINT", () => void shutdown());
process.stdin.once("end", () => void shutdown());
process.stdin.once("close", () => void shutdown());
process.stdout.once("error", () => void shutdown());
server.server.onclose = () => void shutdown();

await server.connect(new StdioServerTransport());
