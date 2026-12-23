import { engines } from "../../../packages/cli/package.json";
import { cloudinaryImage, cloudinaryUpload } from "../images/cloudinary";

export const isProductionSite =
  import.meta.env.PROD && import.meta.env.PUBLIC_SITE_ENV === "production";

export const projectLinks = {
  github: "https://github.com/yethranayeh/zinn",
  npm: "https://www.npmjs.com/package/@zinn-dev/cli",
  twitter: "https://x.com/zinndotsh",
  bluesky: "https://bsky.app/profile/zinn.sh",
  license: "https://raw.githubusercontent.com/yethranayeh/zinn/refs/heads/main/LICENSE",
};

export const homepage = {
  title: "Zinn | Task management for coding agents",
  description:
    "Zinn is a task manager for coding agents. Claude Code, Codex and OpenCode share one local kanban board, claim tasks and wait for each other.",
};

/** The social image of every page without its own, 1200 by 630 */
export const defaultSocialImage = {
  url: cloudinaryImage(
    cloudinaryUpload("v1798030295/homepage-social-card_lq2mzh.png"),
    1200,
    "f_png",
  ),
  alt: "Zinn | One board for all your agents. Figures walk along a road on a thick clay board with ZINN on its edge. One of them carries a red jar.",
};

export const installCommand = "npm i -g @zinn-dev/cli";

/** The lowest Node.js version the CLI supports, read from its engines field (">=X.Y.Z" gives "X.Y.Z") */
export const minimumNodeVersion = engines.node.replace(/^>=/, "");

export const agentSetupPrompt = `Install Zinn (https://zinn.sh), a command-line task manager for coding agents.
1. Run \`node --version\`. Zinn needs Node ${minimumNodeVersion} or newer. If Node is missing or older, stop and tell me; do not change my Node installation.
2. Run \`${installCommand}\`, then \`zinn --version\`.
3. Install the Zinn skill: \`zinn skill install\`.
4. Read \`zinn --help\`.
Tell me what you installed. Do not create projects or tasks until I ask.`;
