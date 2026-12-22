import type { JsonValueName } from "../components/docs/json-value";
import type { TerminalRelayVariant } from "../components/ui/terminal-relay/variants";
import type { FilmName } from "../config/films";

import { jsonValue } from "../components/docs/json-value";
import { getTopicIndex } from "../components/docs/topic-index";
import { typeShape, typeShapeProps } from "../components/docs/type-shape";
import { terminalRelayStreams } from "../components/ui/terminal-relay/variants";
import { films } from "../config/films";
import { minimumNodeVersion } from "../config/site";
import { tagAttribute } from "./tag-attribute";
import { markdownTwinPath } from "./twin-path";

// Renders a self-closing TerminalRelay as a blockquote with its stream and the printed line as code
function terminalRelayText(attributes: string) {
  const variant = (attributes.match(/variant=(['"])(\w+)\1/)?.[2] ??
    "neutral") as TerminalRelayVariant;
  const title = attributes.match(/title=(?:'([^']*)'|"([^"]*)"|\{`([^`]*)`\})/);
  const line = title?.[1] ?? title?.[2] ?? title?.[3] ?? "";
  const code = line.includes("`") ? `\`\` ${line} \`\`` : `\`${line}\``;
  return `> **${terminalRelayStreams[variant]}:** ${code}`;
}

// HTML controls are omitted. Content indexes, notes and key labels keep their text.
export async function markdownBody(body: string, pageId: string) {
  const topicIndex = body.match(/<TopicIndex(?:\s+label=(["'])(.*?)\1)?\s*\/>/);
  if (topicIndex) {
    const topics = await getTopicIndex(pageId);
    const links = topics
      .map(({ title, path, headings }) =>
        [
          `- [${title}](${path})`,
          ...headings.map(({ text, slug }) => `  - [${text}](${path}#${slug})`),
        ].join("\n"),
      )
      .join("\n");
    body = body.replace(topicIndex[0], () => `## ${topicIndex[2] ?? "All topics"}\n\n${links}`);
  }
  body = body.replace(/<TypeShape\b[^>]*\/>/g, (tag) => {
    const { from, names, title, asWritten } = typeShapeProps(tag);
    return `\`\`\`ts title="${title}"\n${typeShape(from, names, asWritten)}\n\`\`\``;
  });
  // A film becomes its description with links to the video and its captions
  body = body.replace(
    /<VideoPlayer\b[^>]*\{\.\.\.films\.(\w+)\}[^>]*\/>/g,
    (_tag, name: string) => {
      const film = films[name as FilmName];
      return `${film.description} [Watch the video](${film.src}), with [captions](${film.captions.src}).`;
    },
  );
  body = body.replace(/<JsonValue\b[^>]*\/>/g, (tag) => {
    const name = tagAttribute(tag, "name") as JsonValueName;
    return `\`\`\`json title="${tagAttribute(tag, "title")}"\n${jsonValue(name)}\n\`\`\``;
  });

  return body
    .replace(/^import AgentSetup from ["'][^"']+["'];\r?\n/m, "")
    .replace(/^import Aside from ["'][^"']+["'];\r?\n/m, "")
    .replace(/^import JsonValue from ["'][^"']+["'];\r?\n/m, "")
    .replace(/^import Kbd from ["'][^"']+["'];\r?\n/m, "")
    .replace(/^import TerminalRelay from ["'][^"']+["'];\r?\n/m, "")
    .replace(/^import TopicIndex from ["'][^"']+["'];\r?\n/m, "")
    .replace(/^import TypeShape from ["'][^"']+["'];\r?\n/m, "")
    .replace(/^import VideoPlayer from ["'][^"']+["'];\r?\n/m, "")
    .replace(/^import \{ films \} from ["'][^"']+["'];\r?\n/m, "")
    .replace(/^import \{ minimumNodeVersion \} from ["'][^"']+["'];\r?\n/m, "")
    .replaceAll("{minimumNodeVersion}", minimumNodeVersion)
    .replace(/^\r?\n/, "")
    .replace(/<Kbd\b[^>]*>([\s\S]*?)<\/Kbd>/g, (_match, label: string) => `\`${label.trim()}\``)
    .replace(/^<AgentSetup \/>\r?\n\r?\n/m, "")
    .replace(/^<TerminalRelay\b([\s\S]*?)\/>[ \t]*$/gm, (_match, attributes: string) =>
      terminalRelayText(attributes),
    )
    .replace(
      /^<Aside\b[^>]*label=(['"])(.+?)\1[^>]*>[ \t]*\r?\n\r?\n([\s\S]*?)\r?\n\r?\n<\/Aside>[ \t]*\r?\n[ \t]*\r?\n/gm,
      (_match, _quote, label: string, content: string) => {
        const quoted = content
          .split(/\r?\n/)
          .map((line) => (line.trim() ? `> ${line}` : ">"))
          .join("\n");
        return `> **${label}**\n>\n${quoted}\n\n`;
      },
    )
    .replace(/\]\((\/[^)\s#]*)(#[^)\s]*)?\)/g, (match, path: string, fragment = "") => {
      if (path.split("/").at(-1)!.includes(".")) {
        return match;
      }
      // A text fragment directive cannot apply to a Markdown twin, so keep only the anchor
      const anchor = fragment.split(":~:")[0].replace(/^#$/, "");
      return `](${markdownTwinPath(path)}${anchor})`;
    });
}
