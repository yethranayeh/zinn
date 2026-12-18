import type { APIRoute } from "astro";

import body from "../../components/claude-code/body.mdx?raw";
import { claudeCode, claudeCodeScenes } from "../../config/claude-code";
import { projectLinks } from "../../config/site";
import { markdownBody } from "../../markdown/markdown-body";

export const GET: APIRoute = async () =>
  new Response(
    `# ${claudeCode.title}

${claudeCode.introduction}

## Screenshots

Claude Code ${claudeCode.screenshotVersion}.

${claudeCodeScenes
  .map(
    (scene) =>
      `### ${scene.label}\n\n${Object.entries(scene.images)
        .map(([appearance, source]) => `![${scene.label}, ${appearance} mode](${source})`)
        .join("\n\n")}`,
  )
  .join("\n\n")}

${await markdownBody(body, "integrations/claude-code")}

[Plugin source](${projectLinks.github}/tree/main/integrations/claude-code) · [All integrations](https://zinn.sh/integrations)
`,
    { headers: { "Content-Type": "text/markdown; charset=utf-8" } },
  );
