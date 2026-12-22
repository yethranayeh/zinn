import type { APIRoute } from "astro";

import closing from "../../components/coordination/closing.mdx?raw";
import { introduction, title } from "../../components/coordination/page";
import sections from "../../components/coordination/sections.mdx?raw";
import { markdownBody } from "../../markdown/markdown-body";

const text = sections
  .replace(/^import RoadSection from .*\n+/m, "")
  .replace(/^<\/?RoadSection\b[^>]*>\n+/gm, "");

export const GET: APIRoute = async () =>
  new Response(
    `# ${title}

${introduction}

${(await markdownBody(text, "docs/coordination")).trimEnd()}

${await markdownBody(closing, "docs/coordination")}`,
    { headers: { "Content-Type": "text/markdown; charset=utf-8" } },
  );
