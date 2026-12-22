import type { ScreenshotAppearance } from "../components/screenshot-gallery";

import { cloudinaryImage } from "../images/cloudinary";
import { claudeCode, claudeCodeScenes } from "./claude-code";
import { firefoxTheme } from "./firefox-theme";
import { inspectorCollage, opencodeInspector } from "./opencode-inspector";
import { opencodeScenes, opencodeTheme } from "./opencode-theme";
import { rexActions } from "./rex-actions";
import { rexScenes, rexTheme } from "./rex-theme";

const claudeCodePreview = claudeCodeScenes.find((scene) => scene.id === "board")!;
const opencodePreview = opencodeScenes.find((scene) => scene.id === "code")!;
const rexPreview = rexScenes.find((scene) => scene.id === "shell")!;
const [halftone, lattice] = firefoxTheme.themes;

type IntegrationKind = "workflow" | "theme";

type IntegrationEntry = {
  kind: IntegrationKind;
  path: string;
  title: string;
  host: string;
  label?: string;
  description: string;
  action: string;
  /** A ready image URL, or light and dark Cloudinary originals that follow the site theme */
  image?: {
    src: string | Partial<Record<ScreenshotAppearance, string>>;
    alt: string;
    width: number;
    height: number;
    banner?: boolean;
  };
  markdown: {
    introduction?: string;
    verification?: string;
    links: (url: string) => string;
  };
  discovery: { title?: string; description: string };
};

// Logos for the host chip on the integrations page, each in its colors for a light ground.
export const hostLogos: Record<string, string> = {
  "Claude Code": "/images/logos/claude.svg",
  Codex: "/images/logos/openai.svg",
  Firefox: "/images/logos/firefox-black.svg",
  OpenCode: "/images/logos/opencode-logo-transparent-light.svg",
  Rex: "/images/logos/rex.png",
};

export const integrationGroups: Array<{ kind: IntegrationKind; id: string; title: string }> = [
  { kind: "workflow", id: "workflow", title: "Workflow" },
  { kind: "theme", id: "themes", title: "Themes" },
];

export const integrations: Array<IntegrationEntry> = [
  {
    kind: "workflow",
    path: claudeCode.path,
    title: "Zinn for Claude Code",
    host: "Claude Code",
    description:
      "Task keys with their status in Claude's replies, a task and board pane, and session identity for Zinn's activity log.",
    action: "View setup",
    image: {
      src: claudeCodePreview.images,
      alt: "Claude Code with a Zinn board open in the pane",
      width: claudeCode.capture.width,
      height: claudeCode.capture.height,
    },
    markdown: {
      links: (url) =>
        `[View Claude Code setup](${url}) for installation, the pane, options, identity variables, updates and removal.`,
    },
    discovery: {
      title: "Claude Code integration",
      description:
        "Plugin installation from GitHub, task keys in replies, the task pane, options, identity variables, update and removal.",
    },
  },
  {
    kind: "workflow",
    path: opencodeInspector.path,
    title: opencodeInspector.title,
    host: "OpenCode",
    label: "OpenCode task inspector",
    description: opencodeInspector.description,
    action: "View inspector",
    image: {
      src: cloudinaryImage(inspectorCollage.base, 1280),
      alt: "OpenCode Desktop with a demo session open",
      width: inspectorCollage.width,
      height: inspectorCollage.height,
    },
    markdown: {
      links: (url) =>
        `[View the inspector](${url}) for setup, options, compatibility, update and removal.`,
    },
    discovery: {
      description: "Native package setup, task marks, compatibility, update and removal.",
    },
  },
  {
    kind: "workflow",
    path: "/integrations/codex",
    title: "Zinn for Codex",
    host: "Codex",
    description:
      "Local task inspection and optional execution-identity hooks alongside a Codex desktop chat.",
    action: "View setup",
    markdown: {
      links: (url) =>
        `[View Codex setup](${url}) for GitHub installation, database selection, hook trust, privacy, compatibility and removal.`,
    },
    discovery: {
      title: "Codex integration",
      description:
        "Plugin installation from GitHub, local task inspection, database selection, hook trust, identity and privacy settings.",
    },
  },
  {
    kind: "workflow",
    path: rexActions.path,
    title: "Zinn actions",
    host: "Rex",
    label: "Rex actions",
    description:
      "From the Rex palette: file a task, paste one into a pane, or reopen the conversation that changed a task.",
    action: "View actions",
    image: {
      src: cloudinaryImage(rexActions.cardPreview.src, 1280),
      alt: rexActions.cardPreview.alt,
      width: rexActions.cardPreview.width,
      height: rexActions.cardPreview.height,
    },
    markdown: {
      introduction: rexActions.introduction,
      links: (url) =>
        `[View the actions](${url}) for installation, key bindings, arguments and calls to Zinn.`,
    },
    discovery: {
      description:
        "Palette actions that file a new task and paste a task into a pane: requirements, installation, key bindings and calls to Zinn.",
    },
  },
  {
    kind: "theme",
    path: opencodeTheme.path,
    title: "Zinn theme",
    host: "OpenCode",
    label: "OpenCode theme",
    description: opencodeTheme.introduction,
    action: "View theme",
    image: {
      src: opencodePreview.images,
      alt: "The Zinn theme displaying code and tables in OpenCode",
      width: 2840,
      height: 1640,
    },
    markdown: {
      verification: `Verified with OpenCode ${opencodeTheme.verifiedVersion}.`,
      links: (url) =>
        `[View theme](${url}) or [download zinn.json](https://zinn.sh${opencodeTheme.download}).`,
    },
    discovery: {
      description: "Screenshots, download and setup for the Zinn theme in light and dark.",
    },
  },
  {
    kind: "theme",
    path: rexTheme.path,
    title: "Zinn theme",
    host: "Rex",
    label: "Rex theme",
    description: rexTheme.introduction,
    action: "View theme",
    image: {
      src: rexPreview.images,
      alt: "The Zinn theme showing a shell session in Rex",
      width: 3248,
      height: 1900,
    },
    markdown: {
      introduction: rexTheme.introduction.replace("Rex", `[Rex](${rexTheme.site})`),
      verification: `Verified with ${rexTheme.verifiedVersion}.`,
      links: (url) =>
        `[View theme](${url}) or [download zinn-dark](https://zinn.sh${rexTheme.downloads.dark}) and [zinn-light](https://zinn.sh${rexTheme.downloads.light}).`,
    },
    discovery: {
      description: "Screenshots, download and setup for the Zinn theme in Rex, in light and dark.",
    },
  },
  {
    kind: "theme",
    path: firefoxTheme.path,
    title: "Zinn theme",
    host: "Firefox",
    label: "Firefox theme",
    description: firefoxTheme.introduction,
    action: "View theme",
    image: {
      src: halftone!.image,
      alt: halftone!.imageAlt,
      width: 680,
      height: 92,
      banner: true,
    },
    markdown: {
      links: (url) =>
        `[View theme](${url}) or install [${halftone!.name}](${halftone!.addonUrl}) or [${lattice!.name}](${lattice!.addonUrl}) from Mozilla Add-ons.`,
    },
    discovery: {
      description: "Light and dark themes in two textures, installed from Mozilla Add-ons.",
    },
  },
];
