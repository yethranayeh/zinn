import { createCliRenderer, Box, Text } from "@opentui/core";

export async function launch() {
  const renderer = await createCliRenderer({
    exitOnCtrlC: true,
  });

  renderer.root.add(
    Box(
      { borderStyle: "rounded", padding: 1, flexDirection: "column", gap: 1 },
      Text({ content: "zinn", fg: "#00a6ffff" }),
      Text({ content: "Task management for coding agents.", fg: "#00c8ffff" }),
      Text({ content: "Press Ctrl+C to exit" }),
    ),
  );
}
