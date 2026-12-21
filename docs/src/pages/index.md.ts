import type { HomepageSection } from "../components/homepage/content";
import type { APIRoute } from "astro";

import { blameCommand, blameExcerpt } from "../components/homepage/blame-excerpt";
import {
  agentsSection,
  blameSection,
  definitionLead,
  definitionSection,
  heroIntroduction,
  startIntroduction,
  startSection,
  storageSection,
  workflowCommands,
} from "../components/homepage/content";
import { inlineMarkdown } from "../components/inspector/inline";
import { agentSetupPrompt, installCommand, projectLinks } from "../config/site";

const paragraphsMarkdown = (section: HomepageSection): string =>
  section.paragraphs.map(inlineMarkdown).join("\n\n");

const sectionMarkdown = (section: HomepageSection): string =>
  `## ${section.heading}\n\n${paragraphsMarkdown(section)}`;

export const GET: APIRoute = () => {
  const markdown = `# Zinn

One board for all your agents.

${heroIntroduction}

## Install

\`\`\`sh
${installCommand}
zinn --help
\`\`\`

Read the [installation guide](https://zinn.sh/docs/installation) for requirements, upgrading and uninstalling.

## ${definitionSection.heading}

${definitionLead.join(" ")}

${paragraphsMarkdown(definitionSection)}

${sectionMarkdown(agentsSection)}

${sectionMarkdown(blameSection)}

\`\`\`sh
${blameCommand}
\`\`\`

\`\`\`text
${blameExcerpt.join("\n")}
\`\`\`

${sectionMarkdown(storageSection)}

## ${startSection.heading}

${startIntroduction}

\`\`\`text
${agentSetupPrompt}
\`\`\`

\`\`\`sh
${workflowCommands.join("\n")}
\`\`\`

${paragraphsMarkdown(startSection)}

Read [About Zinn](https://zinn.sh/about), [Contact](https://zinn.sh/contact) and [Privacy](https://zinn.sh/privacy).

[Twitter](${projectLinks.twitter}) · [Bluesky](${projectLinks.bluesky})
`;
  return new Response(markdown, { headers: { "Content-Type": "text/markdown; charset=utf-8" } });
};
