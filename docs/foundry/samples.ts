// Sample rows that Foundry's table pages share.
export const aliases = [
  ["view", "show"],
  ["list", "ls"],
  ["delete", "rm"],
  ["create", "new"],
];

export const options = [
  [
    "store",
    "CLI selection",
    "Optional absolute Zinn data directory for inspection and reply verification.",
  ],
  ["cli", '["zinn"]', "Executable and fixed arguments used for local reads."],
  [
    "dataDirectory",
    "~/.local/share/zinn-codex",
    "Absolute directory for reference files, outside the Zinn data directory.",
  ],
  ["observe", "true", "Record task references for the current-chat list."],
  [
    "identity",
    "true",
    "Supply the callback's agent profile and model to supported direct commands.",
  ],
  [
    "captureEffort",
    "false",
    "Read exact execution metadata from the callback's transcript file to supply effort.",
  ],
];

export const codeSamples = [
  {
    title: "Shell",
    lang: "bash",
    code: `# Set up a project
zinn project create --key MDR --name "Macrodata Refinement"
zinn task create MDR --title 'Refine the numbers' --priority high
zinn task list MDR --json | jq -r '.[].key'
if ! zinn doctor; then
  echo "Check $ZINN_DIR" >&2
fi`,
  },
  {
    title: "TypeScript",
    lang: "ts",
    code: `// Follow moves into Review
const follower = activity.follow({ changed: [{ field: "column", value: "Review" }] });

setInterval(() => {
  const polled = follower.poll();
  if ("stopped" in polled) {
    throw new Error(\`Following stopped: \${polled.stopped}\`);
  }

  for (const event of polled.events) {
    console.log(event.entity_id);
  }
}, 1000);`,
  },
  {
    title: "Type declarations",
    lang: "ts",
    code: `type TaskBlamedValue<T> = { value: T; attribution: TaskAttribution | null };
type TaskRelation = {
  id: string;
  type: TaskRelationType;
  direction: "outgoing" | "incoming" | null;
  task: { id: string; key: string };
  labels: Array<{ id: string; name: string }>;
  due_at?: number;
};`,
  },
  {
    title: "JSON",
    lang: "json",
    code: `{
  "id": "history",
  "rank": 3,
  "heading": "History",
  "onRequest": true,
  "items": [
    { "role": "createdAt", "rank": 3, "label": "Task created at" },
    { "role": "claim", "rank": 1, "label": null }
  ]
}`,
  },
  {
    title: "Diff",
    lang: "diff",
    code: `--- a/zinn.local.json
+++ b/zinn.local.json
@@ -1,4 +1,4 @@
 {
-  "defaultProject": "WEB",
+  "defaultProject": "MDR",
   "telemetry": { "mode": "off" }
 }`,
  },
] as const;
