/** @jsxImportSource @opentui/solid */

import type { LeftHeldStore } from "./claim-notices.ts";
import type { HeldTaskNotes } from "./held-task-notes.ts";
import type { SettingsController, StoredSettings } from "./settings.ts";

import { Plugin } from "@opencode/plugin/tui";
import { createSignal } from "solid-js";

import { LEFT_HELD_STORE_KEY } from "./claim-notices.ts";
import { registerCommands } from "./commands.ts";
import { errorText, log } from "./data.ts";
import { DEFAULT_HELD_TASK_NOTES, parseHeldTaskNotes } from "./held-task-notes.ts";
import {
  SETTINGS_STORE_KEY,
  applySetting,
  effectiveOptions,
  hasStoredSettings,
  resetStoredSettings,
} from "./settings.ts";
import { Sidebar } from "./sidebar.tsx";

const tui = Plugin.define({
  id: "zinn.tasks",
  setup(ctx) {
    const [stored, updateStored] = ctx.storage.store<StoredSettings>(SETTINGS_STORE_KEY, {
      initial: {},
    });
    const [leftHeld, updateLeftHeld] = ctx.storage.store<LeftHeldStore>(LEFT_HELD_STORE_KEY, {
      initial: {},
    });
    const [heldTaskNotes, setHeldTaskNotes] = createSignal<HeldTaskNotes>(DEFAULT_HELD_TASK_NOTES);
    const options = () => effectiveOptions(ctx.options, stored);
    const settings: SettingsController = {
      options,
      hasOverrides: () => hasStoredSettings(stored),
      heldTaskNotes: () => heldTaskNotes(),
      async applyHeldTaskNotes(value) {
        const { ZinnSnapshot } = await import("./rpc.js");
        const read = await ctx.client.rpc(ZinnSnapshot).setHeldTaskNotes({ value });
        const next = parseHeldTaskNotes(read.value);
        setHeldTaskNotes(next);
        log(ctx, "setting changed", { setting: "heldTaskNotes", taskChangeNotes: next });
      },
      async apply(choice) {
        await updateStored((draft) => {
          applySetting(draft, choice);
        });
        const next = options();
        log(ctx, "setting changed", {
          choice,
          rows: next.rows,
          current: next.current,
          renewClaims: next.renewClaims,
          toastOnChange: next.toastOnChange,
        });
      },
      async reset() {
        await updateStored((draft) => {
          resetStoredSettings(draft);
        });
        const next = options();
        log(ctx, "settings reset", {
          rows: next.rows,
          current: next.current,
          renewClaims: next.renewClaims,
          toastOnChange: next.toastOnChange,
        });
      },
    };
    void (async () => {
      try {
        const { ZinnSnapshot } = await import("./rpc.js");
        const read = await ctx.client.rpc(ZinnSnapshot).heldTaskNotes({});
        const value = parseHeldTaskNotes(read.value);
        setHeldTaskNotes(value);
        log(ctx, "task change notes loaded", { value });
      } catch (error) {
        log(ctx, "task change notes read failed", { error: errorText(error) });
      }
    })();
    log(ctx, "plugin options", {
      rows: options().rows,
      overrides: hasStoredSettings(stored),
      raw: ctx.options === undefined ? null : "present",
    });
    registerCommands(ctx, settings);
    try {
      log(ctx, "keymap commands", { ids: ctx.keymap.commands().map((c) => c.id) });
    } catch (error) {
      log(ctx, "keymap commands failed", { error: errorText(error) });
    }
    const dispose = ctx.ui.slot({
      append: "sidebar.content",
      render: (input) => (
        <Sidebar
          ctx={ctx}
          sessionID={input.sessionID}
          options={options()}
          leftHeld={leftHeld}
          updateLeftHeld={updateLeftHeld}
        />
      ),
    });
    return () => {
      dispose();
    };
  },
});
export default tui;
