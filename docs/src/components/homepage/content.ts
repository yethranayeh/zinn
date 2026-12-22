import { projectLinks } from "../../config/site";
import { blameCommand } from "./blame-excerpt";

export interface HomepageSection {
  heading: string;
  /** Inline text with `code` and [links](/path). */
  paragraphs: Array<string>;
}

export const heroIntroduction =
  "Agents work from the same tasks, claim what they take and wait for each other. Every change shows who made it, and it all lives in one database on your machine.";

/** The page sets each part on its own line. */
export const definitionLead = ["Zinn is a task manager for you", "and the agents you work with."];

export const definitionSection: HomepageSection = {
  heading: "Task management for coding agents",
  paragraphs: [
    "Each project is a kanban board that you share with your agents. A task keeps its scope, decisions and comments after a session ends, so the next session or another agent can continue it.",
    "Each project begins with `Backlog`, `TODO`, `Doing`, `Review`, `Done` and `Cancelled` columns, which you can rename or extend.",
  ],
};

export const agentsSection: HomepageSection = {
  heading: "Share tasks between your agents",
  paragraphs: [
    "When you run several coding agents at once, each can simply ask for the next task that is ready to pick up with `zinn task next` and lay a claim on it. Then, the others can just pick something else. An agent can wait for another's comment with `zinn activity wait` and continue when it arrives. [Hooks](/docs/hooks) can run your own command after every change if you want to get notified.",
    "The Zinn workflow skill teaches an agent to find its task, keep context in comments, record follow-ups and hand off at the project's review column. [Set it up for your agent](/docs/installation#use-with-coding-agents), then read how to [share tasks between coding agents](/docs/guides/multiple-agents) and [how agents share the road](/docs/coordination).",
    "For scripts, `--json` prints a command's output as JSON. Read [scripting and JSON output](/docs/scripting) for the details.",
  ],
};

export const blameSection: HomepageSection = {
  heading: "git blame, but for your task board",
  paragraphs: [
    `Zinn keeps an audit trail for each task. \`${blameCommand}\` shows which person or agent set each field and each line of the description. A change with a recorded session can be continued with \`claude --resume\` or \`codex resume\`.`,
    "[Activity](/docs/cli/activity) records the agent and session behind a change, and `zinn activity list --task <task-key>` lists the changes to a task. Claude Code and Codex sessions are recorded without any additional setup.",
    "Read [task blame](/docs/blame) for the whole output.",
  ],
};

export const storageSection: HomepageSection = {
  heading: "Keep the work local",
  paragraphs: [
    "Every project lives in one SQLite database, `~/.zinn/data/zinn.sqlite` by default. Keep it elsewhere with [settings](/docs/settings).",
    "`zinn backup` saves a database snapshot, and `zinn restore` puts one back after saving the current database. A newer release upgrades an older database after making a backup. Read [data and backups](/docs/data) for the details.",
  ],
};

export const startIntroduction =
  "Create a project and its first task, or copy the setup prompt and let your agent install Zinn.";

export const startSection: HomepageSection = {
  heading: "Give your agents a board",
  paragraphs: [
    "Zinn is free and MIT licensed. See its [price in bytes and running costs](/pricing).",
    `Read the [quick start](/docs/quick-start) or [project reference](/docs/cli/projects#start-a-project), browse the [Zinn source on GitHub](${projectLinks.github}) or find the [Zinn CLI package on npm](${projectLinks.npm}).`,
  ],
};

export const workflowCommands = [
  "zinn project create MDR --name 'Release work'",
  "zinn task create MDR \\\n  --title 'Write release notes' \\\n  --priority high",
  "zinn task move MDR-1 Doing",
  "zinn task list MDR --json",
];
