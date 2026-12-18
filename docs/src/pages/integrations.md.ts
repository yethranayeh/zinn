import type { APIRoute } from "astro";

import { integrationGroups, integrations } from "../config/integrations";
import { integrationsHub } from "../config/integrations-hub";

const groups = integrationGroups.map(({ kind, title }) => {
  const entries = integrations
    .filter((entry) => entry.kind === kind)
    .map(({ path, host, label, description, markdown }) =>
      [
        `### ${label ?? host}`,
        markdown.introduction ?? description,
        markdown.verification,
        markdown.links(`https://zinn.sh${path}`),
      ]
        .filter(Boolean)
        .join("\n\n"),
    );

  return [`## ${title}`, ...entries].join("\n\n");
});

export const GET: APIRoute = () =>
  new Response(
    `# ${integrationsHub.title}

${integrationsHub.description}

${groups.join("\n\n")}
`,
    { headers: { "Content-Type": "text/markdown; charset=utf-8" } },
  );
