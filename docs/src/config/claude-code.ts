import type { ScreenshotScene } from "../components/screenshot-gallery";

export const claudeCode = {
  title: "Zinn for Claude Code",
  description:
    "Install the Zinn plugins for Claude Code, which show task keys with their status in the transcript, open tasks and kanban boards in a pane, declare session identity to Zinn and give the model a task lookup tool.",
  path: "/integrations/claude-code",
  introduction: "Three Experimental Claude Code plugins.",
  screenshotVersion: "2.1.334",
  // Every capture is a fullscreen terminal window at this size.
  capture: { width: 3098, height: 1850 },
};

export const claudeCodeScenes: Array<ScreenshotScene> = [
  {
    id: "board",
    label: "Board",
    images: {
      dark: "https://res.cloudinary.com/drwbqceye/image/upload/v1796238974/claude-code-01-board-dark_iz563t.png",
      light:
        "https://res.cloudinary.com/drwbqceye/image/upload/v1796238974/claude-code-01-board-light_dnbxsb.png",
    },
  },
  {
    id: "task",
    label: "Task",
    images: {
      dark: "https://res.cloudinary.com/drwbqceye/image/upload/v1796238974/claude-code-02-task-table-dark_gh7dxw.png",
      light:
        "https://res.cloudinary.com/drwbqceye/image/upload/v1796238974/claude-code-02-task-table-light_sssfbl.png",
    },
  },
  {
    id: "related",
    label: "Related task",
    images: {
      dark: "https://res.cloudinary.com/drwbqceye/image/upload/v1796238973/claude-code-03-related-task-dark_tx8tqj.png",
      light:
        "https://res.cloudinary.com/drwbqceye/image/upload/v1796238973/claude-code-03-related-task-light_asoqmq.png",
    },
  },
  {
    id: "card",
    label: "Card layout",
    images: {
      dark: "https://res.cloudinary.com/drwbqceye/image/upload/v1796238973/claude-code-04-card-dark_nadxwe.png",
      light:
        "https://res.cloudinary.com/drwbqceye/image/upload/v1796238973/claude-code-04-card-light_cixh0u.png",
    },
  },
  {
    id: "sectioned",
    label: "Sectioned layout",
    images: {
      dark: "https://res.cloudinary.com/drwbqceye/image/upload/v1796238975/claude-code-05-sectioned-dark_pppnyg.png",
      light:
        "https://res.cloudinary.com/drwbqceye/image/upload/v1796238972/claude-code-05-sectioned-light_hscg85.png",
    },
  },
  {
    id: "legend",
    label: "Keys in a reply",
    images: {
      dark: "https://res.cloudinary.com/drwbqceye/image/upload/v1796238973/claude-code-06-legend-dark_vuiiji.png",
      light:
        "https://res.cloudinary.com/drwbqceye/image/upload/v1796238972/claude-code-06-legend-light_xldhri.png",
    },
  },
  {
    id: "claim",
    label: "Claimed task",
    images: {
      dark: "https://res.cloudinary.com/drwbqceye/image/upload/v1796238971/claude-code-07-footer-claim-dark_mpjaf4.png",
      light:
        "https://res.cloudinary.com/drwbqceye/image/upload/v1796238971/claude-code-07-footer-claim-light_dg4zxk.png",
    },
  },
  {
    id: "toast",
    label: "Column change",
    images: {
      dark: "https://res.cloudinary.com/drwbqceye/image/upload/v1796238971/claude-code-08-change-toast-dark_pxo8al.png",
      light:
        "https://res.cloudinary.com/drwbqceye/image/upload/v1796238971/claude-code-08-change-toast-light_jut5je.png",
    },
  },
  {
    id: "commands",
    label: "Slash commands",
    images: {
      dark: "https://res.cloudinary.com/drwbqceye/image/upload/v1796238971/claude-code-09-slash-menu-dark_mmhlff.png",
      light:
        "https://res.cloudinary.com/drwbqceye/image/upload/v1796238971/claude-code-09-slash-menu-light_zeyfya.png",
    },
  },
];
