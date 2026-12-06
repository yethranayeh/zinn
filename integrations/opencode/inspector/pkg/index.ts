import { Plugin } from "@opencode/plugin";

import { ZinnSnapshot } from "./rpc.ts";
import { createSnapshotReader } from "./snapshot.ts";

export default Plugin.define({
  id: "zinn",
  async setup(ctx) {
    const reader = createSnapshotReader();
    const registration = await ctx.rpc.register(ZinnSnapshot, {
      snapshot: (input) => reader.snapshot(input.directory, input.force === true),
    });
    return () => registration.dispose();
  },
});
