import { Plugin } from "@opencode/plugin";

import { createActivityReader } from "./activity.ts";
import { createAttribution } from "./attribution.ts";
import { createBoardWriter } from "./board-write.ts";
import { createColumnsReader } from "./columns-reader.ts";
import { createDetailReader } from "./detail-reader.ts";
import { createHeldTaskNotesController } from "./held-task-notes-server.ts";
import { ZinnSnapshot } from "./rpc.ts";
import { sessionActivityScope } from "./session-scope.ts";
import { readSessionKeys } from "./sidecar.ts";
import { createSnapshotReader } from "./snapshot.ts";

export default Plugin.define({
  id: "zinn",
  async setup(ctx) {
    const reader = createSnapshotReader();
    const details = createDetailReader();
    const activity = createActivityReader({
      sessionScope: async (session) => {
        try {
          const info = await ctx.session.get({ sessionID: session });
          return sessionActivityScope(info);
        } catch {
          return "unknown";
        }
      },
    });
    const writer = createBoardWriter();
    const columnReader = createColumnsReader();
    const heldTaskNotes = createHeldTaskNotesController({
      options: ctx.options,
      storage: {
        get: (key) => ctx.storage.get(key),
        set: (key, value) => ctx.storage.set(key, value as Parameters<typeof ctx.storage.set>[1]),
        remove: (key) => ctx.storage.remove(key),
        scan: (options) => ctx.storage.scan(options),
      },
      session: {
        synthetic: (input) =>
          ctx.session.synthetic(input as unknown as Parameters<typeof ctx.session.synthetic>[0]),
      },
    });
    await heldTaskNotes.ready();
    const attribution = createAttribution({
      reader,
      session: ctx.session,
      directory: ctx.location.directory,
      promptKeys: ctx.options["promptKeys"] === true,
      observeBoard: (observation) => {
        heldTaskNotes.observeBoard(observation);
      },
    });
    const registration = await ctx.rpc.register(ZinnSnapshot, {
      snapshot: (input) => reader.snapshot(input.directory, input.force === true),
      keys: (input) => Promise.resolve(readSessionKeys(input.session)),
      detail: (input) => details.detail(input.directory, input.key),
      views: (input) => details.views(input.directory),
      pin: (input) => attribution.pin(input.session, input.key, input.pinned),
      receipt: (input) => activity.read(input.directory, input.session, input.force === true),
      move: (input) =>
        writer.write(input.directory, {
          kind: "move",
          key: input.key,
          from: input.from,
          to: input.to,
        }),
      archive: (input) => writer.write(input.directory, { kind: "archive", key: input.key }),
      edit: (input) =>
        writer.write(input.directory, {
          kind: "edit",
          key: input.key,
          ...(input.title === undefined ? {} : { title: input.title }),
          ...(input.description === undefined ? {} : { description: input.description }),
          ...(input.priority === undefined ? {} : { priority: input.priority }),
        }),
      columns: (input) => columnReader.columns(input.directory, input.key),
      heldTaskNotes: async () => ({ value: await heldTaskNotes.getSetting() }),
      setHeldTaskNotes: async (input) => ({
        value: await heldTaskNotes.setSetting(input.value),
      }),
    });

    const hooks = await Promise.all([
      ctx.session.hook("prompt", (event) => {
        if (typeof event.sessionID === "string") {
          heldTaskNotes.prompt(event.sessionID);
          if (typeof event.prompt?.text === "string") {
            attribution.prompt(event.sessionID, event.prompt.text);
          }
        }
      }),
      ctx.session.hook("experimental.idle", (event) => {
        if (typeof event.sessionID === "string") {
          heldTaskNotes.idle(event.sessionID);
        }
      }),
      ctx.session.hook("title", (event) => {
        if (
          typeof event.sessionID === "string" &&
          typeof event.result === "string" &&
          event.result !== ""
        ) {
          attribution.title(event.sessionID, event.result);
        }
      }),
      ctx.tool.hook("execute.after", (event) => {
        attribution.tool(event.sessionID, event.tool, event.input);
      }),
    ]);

    return async () => {
      for (const hook of hooks) {
        await hook.dispose();
      }
      await registration.dispose();
      await heldTaskNotes.dispose();
    };
  },
});
