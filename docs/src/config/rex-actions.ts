import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

// The docs build and its tests run from docs/, while other tests run from the repository root.
const actionRoots = ["../integrations/rex/zinn", "integrations/rex/zinn"];
const versionLine = /^local version = "([^"]+)"$/m;

/** The actions' version, read from the cli.lua that zinn.sh serves. */
function readActionsVersion(): string {
  for (const root of actionRoots) {
    const path = join(process.cwd(), root, "cli.lua");
    if (!existsSync(path)) {
      continue;
    }

    const version = versionLine.exec(readFileSync(path, "utf8"))?.[1];
    if (version === undefined) {
      throw new Error(`${path} has no version line`);
    }

    return version;
  }

  throw new Error(`No integrations/rex/zinn/cli.lua under ${process.cwd()}`);
}

export const rexActions = {
  title: "Zinn actions for Rex",
  description:
    "Rex palette actions that file a new Zinn task, paste a Zinn task into the program in a pane, and resume the agent conversation that changed a task: requirements, installation, key bindings and calls to Zinn.",
  path: "/integrations/rex/actions",
  version: readActionsVersion(),
  versionCheck: 'require("zinn").version',
  changelog: "/changelog",
  site: "https://www.superlogical.com/rex",
  insertTaskVideo: {
    src: "https://res.cloudinary.com/drwbqceye/video/upload/vc_h264,q_auto/v1795888404/zinn-rex-insert_pylv2l.mp4",
    poster:
      "https://res.cloudinary.com/drwbqceye/video/upload/so_16,w_1280,f_auto,q_auto/v1795888404/zinn-rex-insert_pylv2l.jpg",
    title: "Zinn: Insert task in Rex",
    description:
      "Zinn: Insert task, bound to ⌘ + I, pastes a task into a diary in vim, then into the commit message.",
  },
  configDocs: "https://www.superlogical.com/rex/docs/customize/config#file-location",
  introduction:
    "Three palette actions for Rex. `Zinn: New task` files a task. `Zinn: Insert task` pastes one into the program in the pane. `Zinn: Resume session` opens the agent conversation that changed one.",
  cardPreview: {
    src: "https://res.cloudinary.com/drwbqceye/image/upload/v1795975542/rex-actions-palette_f7uncp.png",
    alt: "The Rex palette filtered to zinn, listing the New task, Insert task and Resume session actions",
    width: 1376,
    height: 860,
  },
  // Captured at 3098x1850 in Rex's dark and light Zinn themes, so each one opens enlarged at its full size.
  screenshots: {
    newTask: {
      images: {
        dark: "https://res.cloudinary.com/drwbqceye/image/upload/v1796245790/rex-actions-new-task-dark_bhembv.png",
        light:
          "https://res.cloudinary.com/drwbqceye/image/upload/v1796245791/rex-actions-new-task-light_vyzrdp.png",
      },
      alt: "Zinn: New task in the Rex palette, asking for a task title over a shell pane",
      title: "Zinn: New task",
      width: 3098,
      height: 1850,
    },
    insertTask: {
      images: {
        dark: "https://res.cloudinary.com/drwbqceye/image/upload/v1796245789/rex-actions-insert-task-dark_r30pfh.png",
        light:
          "https://res.cloudinary.com/drwbqceye/image/upload/v1796245789/rex-actions-insert-task-light_haqyxa.png",
      },
      alt: "Zinn: Insert task in the Rex palette, listing open tasks over a vim pane",
      title: "Zinn: Insert task",
      width: 3098,
      height: 1850,
    },
    resumeSession: {
      images: {
        dark: "https://res.cloudinary.com/drwbqceye/image/upload/v1796245788/rex-actions-resume-session-dark_zxxs3f.png",
        light:
          "https://res.cloudinary.com/drwbqceye/image/upload/v1796245789/rex-actions-resume-session-light_fqdq8j.png",
      },
      alt: "Zinn: Resume session in the Rex palette, listing open tasks over a shell pane",
      title: "Zinn: Resume session",
      width: 3098,
      height: 1850,
    },
  },
  // The action files, served from `downloadBase`. Every .lua file in integrations/rex/zinn is listed here.
  files: [
    "init.lua",
    "cli.lua",
    "notify.lua",
    "task_picker.lua",
    "new_task.lua",
    "insert_task.lua",
    "resume_session.lua",
  ],
  downloadBase: "/integrations/rex/actions/zinn",
  commands: [
    'curl -fsSL --create-dirs "https://zinn.sh/integrations/rex/actions/zinn/{init,cli,notify,task_picker,new_task,insert_task,resume_session}.lua" -o "${XDG_CONFIG_HOME:-$HOME/.config}/rex/zinn/#1.lua"',
  ],
  windowsCommand:
    '"%SystemRoot%\\System32\\curl.exe" -fsSL https://codeload.github.com/yethranayeh/zinn/tar.gz/main | "%SystemRoot%\\System32\\tar.exe" -xz -C "%AppData%\\rex" --strip-components=3 zinn-main/integrations/rex/zinn',
  require: 'require("zinn")',
  reload: "rex config reload",
  bindings: [
    'rex.bind("cmd+alt+n", "zinn_new_task")',
    'rex.bind("cmd+i", "zinn_insert_task")',
    'rex.bind("cmd+alt+r", "zinn_resume_session")',
  ],
  projectBinding: 'rex.bind("cmd+alt+n", "zinn_new_task", { project = "WEB" })',
  scriptCommand: 'rex do zinn_new_task title="Fix the login" project=WEB',
  taskBinding: 'rex.bind("cmd+alt+i", "zinn_insert_task", { task = "WEB-12" })',
};
