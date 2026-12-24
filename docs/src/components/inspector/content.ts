import type { AnnotatedFigureData } from "./annotated-figure";

import {
  desktopBottomSlot,
  inspectorPluginConfig,
  opencodeInspector,
} from "../../config/opencode-inspector";

// Inline text carries `code`, **bold**, [links](/path) and <kbd>keys</kbd>.
export type InspectorInline = string;

export type InspectorProseBlock =
  | { kind: "paragraph"; text: InspectorInline }
  | { kind: "list"; items: Array<InspectorInline> }
  | { kind: "code"; label: string; language: string; code: string }
  | { kind: "table"; columns: Array<InspectorInline>; rows: Array<Array<InspectorInline>> };

export type InspectorBlock = InspectorProseBlock | { kind: "figure"; figure: AnnotatedFigureData };

export type InspectorSection = {
  heading: string;
  id?: string;
  blocks: Array<InspectorBlock>;
};

// Give plain-word headings the same slug-based ID that the other pages generate
export const sectionId = (section: InspectorSection): string =>
  section.id ?? section.heading.toLowerCase().replaceAll(" ", "-");

export const inspectorIntroduction =
  "The inspector reads tasks, labels and recorded activity through the local Zinn CLI. It uses the same [data directory and settings](/docs/settings) as the CLI running in that environment. It loads tasks from the default project, or from every project when no default is set, including archived tasks mentioned in the chat. The task count includes only active tasks. With a remote OpenCode server, the TUI inspector still runs locally and reads the local CLI's database. OpenCode Desktop also shows an experimental bottom strip with the board summary for the default project and the task keys the active session handles, a composer pill with the routed session's current task, a session activity tab opened from the side panel's + menu or the command palette, a board tab opened the same way, and a task detail dialog opened from the command palette, `/detail`, a row in a desktop key card or the composer pill's **Open task** row.";

export const inspectorSections: Array<InspectorSection> = [
  {
    heading: "Requirements",
    blocks: [
      {
        kind: "list",
        items: [
          `OpenCode ${opencodeInspector.verifiedVersion}.`,
          `Zinn CLI ${opencodeInspector.minimumCliVersion} or newer on the terminal's \`PATH\`, with a database it can read.`,
          `The inspector package \`${opencodeInspector.package}\`.`,
        ],
      },
    ],
  },
  {
    heading: "Install",
    id: "installation",
    blocks: [
      {
        kind: "paragraph",
        text: "Install the package in two OpenCode configuration files, keeping any existing plugin entries.",
      },
      {
        kind: "paragraph",
        text: "Add it to `~/.config/opencode/opencode.json` for the server and desktop entries:",
      },
      {
        kind: "code",
        label: "opencode.json",
        language: "json",
        code: inspectorPluginConfig.server,
      },
      {
        kind: "paragraph",
        text: "Add the same package to `~/.config/opencode/cli.json` with the inspector options:",
      },
      {
        kind: "code",
        label: "cli.json",
        language: "json",
        code: inspectorPluginConfig.tui,
      },
      {
        kind: "paragraph",
        text: "OpenCode loads the server and desktop entries from `opencode.json` and the TUI inspector from `cli.json`. Both entries use the same spec, so they share one package download. The `cli.json` object carries the TUI options. OpenCode applies `opencode.json` options to the server and desktop entries, not to the TUI inspector. `heldTaskNotes` is a server option in `opencode.json`, not a `cli.json` option.",
      },
      {
        kind: "paragraph",
        text: "OpenCode loads these entries through its native [plugin configuration](https://opencode.ai/v2/docs/cli/plugins/). Start OpenCode, open a conversation and mention a task key from your database. Select the task to inspect it.",
      },
      {
        kind: "paragraph",
        text: "The inspector is optional. For an example that needs only the CLI and the skill, see [Task management for OpenCode](/docs/guides/opencode).",
      },
    ],
  },
  {
    heading: "Find and inspect tasks",
    blocks: [
      {
        kind: "paragraph",
        text: "Mentioned archived tasks are recognized and their details open. Run `/zinn` to pick an active task. The command palette also offers **Zinn: task keys in this chat** and **Zinn: pick a task from the board**.",
      },
      {
        kind: "paragraph",
        text: "Task details show what `zinn task view` shows, in the same words: the task with its due date, claim and labels, the description, relations, comments, and the created and updated times. When the detail is taller than the dialog, it scrolls with the arrow keys, Page Up, Page Down, Home and End. A live claim carries `◆` when this conversation holds it, `◇` when another holder has it, and `?` while the conversation's sessions are not yet known. An expired claim says when it expired. A claim that records a session or thread shows it, live or expired and including this conversation's own claim. Select another OpenCode conversation's session ID to open that conversation. Task details need Zinn CLI 0.47.0 or newer, and with an older CLI the dialog names the version to install. When the detail is opened from a task key mentioned in this chat, it also says how many times that task was mentioned and shows a short excerpt of the latest mention. Select a related task to open it in the same dialog, then use back to return. Close the dialog with its close control or <kbd>Esc</kbd>. A mentioned key that does not exist is listed as unknown when its project prefix appears among the loaded tasks or the project list, even if the project has no tasks yet. Deleted tasks mentioned in the chat get their own line, separate from unknown keys. Select the line to see which tasks were deleted. Select the ZINN heading to refresh task and label data.",
      },
      {
        kind: "paragraph",
        text: "An active task's detail can move or archive the task. Choose **Move…** in the detail or press <kbd>m</kbd> and pick the new column. The task moves as soon as a column is picked, and can be moved back from the same detail. Choose **Archive** or press <kbd>a</kbd> and confirm. The archive confirmation names the task and its column before anything is written. A move lists the project's columns in their order, including empty ones. A move carries the column the detail shows, so a task that changed columns since the detail loaded is refused and the dialog shows the CLI's reason. A successful move shows the task in its new column. An archived task's detail offers neither action.",
      },
      {
        kind: "paragraph",
        text: "Any task's detail, including an archived task, also offers **Edit…** and <kbd>e</kbd>. Editing uses native dialogs. A select menu lists Title, Description, Priority, Save and Cancel. Title opens the host prompt. Description opens a multiline editor where <kbd>Enter</kbd> adds a line, <kbd>Ctrl+Enter</kbd> or <kbd>Ctrl+S</kbd> saves, and <kbd>Esc</kbd> cancels. The Priority choice comes from the CLI's `task edit` capability, including clearing the priority. Save is available only after a change, and sends only the changed fields, each carrying the value the detail showed. A successful save refreshes the detail and board and confirms with a toast. A field that changed elsewhere refuses the save, keeps the draft, shows the CLI's message and changed fields, re-reads the task and offers to review the current values or discard the draft. Any other error keeps the draft and re-reads the task before another save. Cancelling with unsaved changes asks for confirmation. The editor makes no CLI call until Save, and each edit records the human actor with the inspector's [client chain](/docs/cli/identity#client-chains).",
      },
      {
        kind: "paragraph",
        text: "A board read made while the plugin's RPC is still starting retries for about two seconds before it counts as failed. A board read that fails says its reason once as a toast, and further failing reads stay quiet until a read succeeds.",
      },
    ],
  },
  {
    heading: "Sidebar marks",
    id: "sidebar-marks",
    blocks: [
      {
        kind: "paragraph",
        text: 'The TUI sidebar marks each mentioned task at the left of its row. The one-row layout draws the column state as a glyph. The two-row layout writes the column name out in the second row instead, so it draws no column glyph. Backlog and TODO keep the plain rail in both layouts. A task in a Done column keeps the rail too, colored green. Column names and counts are colored by column category as in the `zinn` CLI, in the TUI and OpenCode Desktop. With `current` set to `"glyph"`, the rail can also carry this conversation\'s activity and claim marks ahead of the column state.',
      },
      {
        kind: "table",
        columns: ["Mark", "Meaning"],
        rows: [
          ["◐", "The column category is `in progress`."],
          ["◑", "The column category is `review`."],
          ["✕", "The column category is `cancelled`."],
          ["⊘", "A Blocked column with no category."],
          ["▪", "The task is archived."],
          ["·", "A column or category the inspector does not recognize."],
          ["+", "The task was created this session."],
          [
            "⚠",
            "The key is not in the store. Unknown keys sit under their own heading, separate from deleted keys.",
          ],
          [
            "+N deleted",
            "Mentioned task keys that were deleted from the store, on their own line. Selecting the line opens the picker with every deleted key in this chat.",
          ],
          [
            "⧗",
            "Recorded activity from this conversation. See [Conversation marks](/integrations/opencode/inspector#conversation-marks).",
          ],
          [
            "◆",
            "The CLI's mark for a live claim held by this conversation, and the fallback when the CLI publishes no claim mark. See [Claims](/docs/cli/next#claim-tasks).",
          ],
          [
            "◇",
            "The CLI's mark for a live claim held by another holder, and the fallback when the CLI publishes no claim mark.",
          ],
          ["■ □ ▪ ▫", "These frames cycle in place of `⧗` while this conversation is busy."],
          [
            "+N more",
            "More mentioned tasks are not shown. Selecting the line opens the picker with every key in this chat.",
          ],
        ],
      },
      {
        kind: "paragraph",
        text: 'With `current` set to `"glyph"`, a conversation activity or claim mark takes the rail slot ahead of the created `+`. The `+` then sits after the key, or at the left of the second row in the two-row layout.',
      },
      {
        kind: "paragraph",
        text: "The claim marks come from the CLI's views description when it publishes them: `views.glyphs.claimHolder` in `zinn capabilities --json`, with `thisSession` for a claim this conversation holds and `otherHolder` for another holder. When the CLI has no views description or an incompatible one, or the entry for a mark is missing or malformed, the sidebar falls back per mark to `◆` for this conversation and `◇` for another holder. The colors do not change: accent for this conversation and warning for another holder. A failed or incompatible read logs one debug line and shows no toast.",
      },
    ],
  },
  {
    heading: "Desktop board summary",
    blocks: [
      {
        kind: "paragraph",
        text: "OpenCode Desktop shows an experimental board summary in the bottom slot. It reads the default project's board in the current session's directory. A successful read stamps `synced HH:MM`. A read that arrives while the plugin's RPC is still starting retries for about two seconds before it counts as failed. A failed read keeps the last counts and stamps `no read`, with the error on hover. A failed read also says its reason once as a toast, and further failing reads stay quiet until a read succeeds. With no routed session it says `no session`, and Home and drafts make no reads.",
      },
      {
        kind: "paragraph",
        text: "The Zinn settings page turns the strip on or off and sets the refresh interval to 30 seconds, 1 minute, 5 minutes or 15 minutes. The default is 1 minute: one read when a session opens, then one per interval, at most 60 per hour, and one when the interval changes. A measured 31 minute run made 32 reads.",
      },
      { kind: "figure", figure: desktopBottomSlot },
    ],
  },
  {
    heading: "Desktop board",
    id: "desktop-board",
    blocks: [
      {
        kind: "paragraph",
        text: "Open the side panel's + menu and choose **Zinn board**, or run **Zinn: open the board** from the command palette.",
      },
      {
        kind: "paragraph",
        text: "The tab lists the board, with each column in the CLI's order and its tasks in the board's order. Each task shows its key, title and priority in the CLI's words, how long since it last changed (`5 min ago`, `2 d ago`), and a claim mark: `◆` for a claim held in the session shown, `◇` for another holder, and none for no claim or an expired one.",
      },
      {
        kind: "paragraph",
        text: "Hovering or focusing a task row shows its actions. **Move to…** lists the board's other columns in board order, and **Archive** takes the task off the board.",
      },
      {
        kind: "paragraph",
        text: "Both actions ask for confirmation, which names the task's key and title and, for a move, the destination. A move carries the column the row was drawn in, so a task that changed columns since the read fails and the dialog says what the CLI said. A successful write refreshes the board at once, so the row and the counts follow. A refused write leaves the task unchanged, and the board is re-read so it shows where the CLI says the task is.",
      },
      {
        kind: "paragraph",
        text: "Above the columns, a filter bar narrows the list. The text field matches a task key or title anywhere in either, ignoring case. The label choice matches one stored label, and the priority choice matches one priority in the CLI's words. Each choice lists only the values the board has, with an option for any. A task's description is not searched.",
      },
      {
        kind: "paragraph",
        text: "Every column count and the tab's task total follow the filters. Selecting a column header collapses the column, and selecting it again expands it. A collapsed column keeps its name and the count of its matching tasks. When no task matches the filters, the tab says `No tasks match the filters.` and offers **Clear filters**. The filters belong to the open tab. They clear when the tab closes and are not stored in settings.",
      },
      {
        kind: "paragraph",
        text: "Selecting a task opens the same detail dialog as `/detail`.",
      },
      {
        kind: "paragraph",
        text: "The tab reads nothing of its own. It draws on the board read the summary strip and the session activity tab already use, reads while the tab is on screen at the refresh interval set in the Zinn settings page, and keeps that read running when the summary strip is turned off. A closed tab makes no board read. The words for priorities and claim marks come from the CLI's views description, which the plugin reads once per server process, the same read the task detail dialog uses.",
      },
      {
        kind: "paragraph",
        text: "Until the read lands the header says `reading…`. A read that arrives while the plugin's RPC is still starting retries for about two seconds before it counts as failed. A failed read shows what the CLI said, above the last board it read, and says the reason once as a toast. A read that finds no tasks says `The board has no tasks.`",
      },
    ],
  },
  {
    heading: "Desktop task key",
    id: "desktop-task-key",
    blocks: [
      {
        kind: "paragraph",
        text: "Run **Zinn: insert a task key** from the command palette, or `/task` in the composer, to pick a task from the board. The picker lists active tasks, the most recently updated first, with each task's key, title and column. Typing filters the list by key and title. <kbd>Enter</kbd> inserts `::KEY ` at the composer and closes the picker, and <kbd>Esc</kbd> closes it without inserting. With no open session composer, such as on Home, the command says so and inserts nothing. It uses the board read the summary strip already makes, and reads the board once through the same cached read when the strip holds none.",
      },
    ],
  },
  {
    heading: "Desktop task detail",
    id: "desktop-task-detail",
    blocks: [
      {
        kind: "paragraph",
        text: "Run **Zinn: open a task's detail** from the command palette, or `/detail` in the composer, to pick a task and read it in a dialog. It shows what `zinn task view` shows, in the same words: the task with its column, priority, due date, claim and labels, the description, relations, comments, and the created and updated times. A key the board no longer has says so, and a Zinn CLI older than 0.47.0 names the version to install. A task row in either desktop key card, and the composer pill's **Open task** row, open the same dialog for a named task without the picker.",
      },
      {
        kind: "paragraph",
        text: "The dialog reads once when it opens: one `task view` for that key, plus the CLI's views description, read once per process and shared with the TUI sidebar or the desktop board tab. A failed or incompatible views read tries again the next time a detail opens. It reads nothing while it is closed, does not poll, and keeps the detail it opened with when the board refreshes.",
      },
    ],
  },
  {
    heading: "Desktop composer pill",
    id: "desktop-composer-pill",
    blocks: [
      {
        kind: "paragraph",
        text: "OpenCode Desktop shows a quiet pill above the composer for the routed session's current task. It shows only the task key, such as `DEMO-2`, and its accessible name carries the key with the task title.",
      },
      {
        kind: "paragraph",
        text: "Clicking the pill opens a menu with five rows: **Open task**, pick a task, copy the task key, pin or unpin the current task, and why that task is current. **Open task** opens the same dialog as `/detail` for the current task. The reason row names which of these makes the task current: a pin, a live claim, a tool call, a mention, the session title or the prompt. Picking a task opens the same picker as **Zinn: insert a task key** and `/task`, and inserts `::KEY ` at the composer. Copy puts the bare key on the clipboard and confirms with a short toast. The pin row says **Pin task** or **Unpin task** and confirms with a short toast.",
      },
      {
        kind: "paragraph",
        text: "The current task is the best-ranked of the keys the session has touched, by that order. The pill shows nothing when the session has no current task, and nothing for a session that is not the one routed in the window. It starts no read of its own and uses the key list the plugin already reads for the routed session every 2 seconds, the same read the desktop strip and session header use.",
      },
      {
        kind: "paragraph",
        text: "Pinning marks the task as pinned for the session and puts it first in the desktop strip's key cell, ahead of any live claim. Unpinning removes the pin. The task stays in the cell when a live claim also handles it and leaves the cell when nothing else does.",
      },
    ],
  },
  {
    heading: "Desktop session keys",
    id: "desktop-session-keys",
    blocks: [
      {
        kind: "paragraph",
        text: "The desktop strip also shows, in one cell, only the task keys the active session handles: the keys the session, its parent or its children hold a live claim on, and any keys the session has pinned. Pins come first, then claims, each group newest first. With one key the cell shows it, and hovering or focusing it opens the card with the task title, its column and priority, when the session last touched it, and whether it is pinned or comes from a live claim. With several keys the cell shows the first key and a `+N` count, and hovering or focusing it opens one list of those keys, in the same order. Each row of the list gives the key, its task title, its column and when the session last touched it. Clicking a row opens that task's detail, as `/detail` does. The card closes before the dialog opens, so it does not sit over it. When the list is longer than the space above the bar, the first rows show and a final row counts the rest. A card or list row says `not on the board` when the board no longer has the key.",
      },
      {
        kind: "paragraph",
        text: "The session header lists every task key the active session has touched. The strip shows only the keys it handles, so a mentioned key that is neither claimed nor pinned stays in the header. The header shows one count, `Mentions: N`, in the same monospace and muted styling. Hovering or focusing it opens the same card and list shape: one key keeps the card with the reason the session has it, and several keys list newest first with each task's title, column and last touch. The list clamps to the room below the header, with a final row counting the keys that do not fit. The count's accessible label names the touched keys, newest first. In the single-key card the Task row opens the detail, and in the list card every key row does. The single-key card's Last and Why rows open nothing, the `+N more` row opens nothing, and the key cell itself opens nothing. Rows are click-only because OpenCode Desktop's hover cards have no keyboard focus.",
      },
      {
        kind: "paragraph",
        text: "The keys come from the session's attribution file, which the plugin server entry writes. The attribution file records every task key the session touches, including those mentioned in a prompt or seen in a tool call, but only live claims and pins reach the cell. Prompt prose is off by default. The server entry option `promptKeys` in `opencode.json` turns it on.",
      },
      {
        kind: "paragraph",
        text: "While a session is routed, the key list reads the active session's attribution file every 2 seconds, at most 1,800 reads per session hour, whether or not the board summary is shown. That is a local file read in the plugin server, not a CLI call, and it does not read the database. The `promptKeys` option adds no CLI call, because scanning happens on the prompt the session already received, and the server's board reads are unchanged. Home and drafts make no reads. The session header shares this read and adds none.",
      },
    ],
  },
  {
    heading: "Desktop session activity",
    id: "desktop-session-activity",
    blocks: [
      {
        kind: "paragraph",
        text: "Open the side panel's + menu and choose **Zinn activity**, or run **Zinn: this session's activity** from the command palette. The tab lists the task changes this conversation recorded, newest first, grouped by task. A group states the task key, title and column once, and each line gives the time and a short description such as `moved Backlog → Done`, `commented` or `+bug`. Recorded project, column and label rows are left out, so the count is task changes.",
      },
      {
        kind: "paragraph",
        text: "The tab reads a main session's activity with one CLI call per refresh on Zinn CLI 0.50.0 or newer, using the CLI's wider session match. A subagent session, or an older CLI, reads the session and the thread with two calls, because OpenCode records a command the conversation ran in its shell under a thread ID. The tab joins each change to the board by stored task ID, so a reused key cannot borrow another task's name. A task the board does not hold keeps its recorded key and says `not on the board`. At most the newest 25 changes show, and a final line says `+N more` for the rest. A successful read that finds nothing says the conversation has not changed a task. A failed read says it could not read the activity and shows the error. The synced stamp reads the activity again.",
      },
      {
        kind: "paragraph",
        text: "A closed tab makes no calls. While the tab is open and selected, it reads activity when it opens, at most once a minute, and on each stamp click. On Zinn CLI 0.50.0 or newer, a main session makes one `activity list` call per refresh after one `capabilities` check per server process. Subagent sessions and older CLIs make two calls per refresh. While the tab is open it also reads the board at that cadence for task titles and columns, through the same cached read the board summary strip uses, so the two share a read at the shorter of their intervals.",
      },
    ],
  },
  {
    heading: "Options",
    id: "options",
    blocks: [
      {
        kind: "table",
        columns: ["Option", "Default", "Behavior"],
        rows: opencodeInspector.options.map((option) => [
          `\`${option.name}\``,
          `\`${option.default}\``,
          option.behavior,
        ]),
      },
      {
        kind: "paragraph",
        text: "Change these from the command palette with `Zinn: settings`. The menu applies a choice immediately, and a value set there overrides the same value in `cli.json` and survives restarts. Reset in the same menu returns to the file's values. The menu changes the TUI options locally and changes `heldTaskNotes` through the server. Reset to cli.json clears only the TUI values and leaves `heldTaskNotes` as set on the server. `heldTaskNotes` needs Zinn CLI 0.49.0 or newer. With an older CLI the notes stay off: no notes arrive, and the plugin makes no repeated failing calls.",
      },
    ],
  },
  {
    heading: "Conversation marks",
    blocks: [
      {
        kind: "paragraph",
        text: "A conversation mark means a task has recorded activity whose session or thread ID matches the current conversation, its root or one of its children. A mention alone does not create a mark. The mark records activity, rather than an assignment or ownership claim.",
      },
      {
        kind: "paragraph",
        text: "OpenCode's native shell session ID is recorded by Zinn as a thread ID. An explicit `ZINN_SESSION_ID` and `ZINN_THREAD_ID` pair takes precedence. The inspector recognizes both routes. See [actor identity](/docs/cli/identity#who-am-i) for the CLI contract. `ZINN_SESSION_DIR` chooses the folder where the plugin reads and writes the session files that record which tasks each session touched. Without it, the folder is `sessions` inside `ZINN_DIR`, or `~/.zinn/sessions` when `ZINN_DIR` is not set.",
      },
      {
        kind: "paragraph",
        text: "The mark animates while OpenCode reports that conversation as busy. Busy state comes from the host independently of the task's recorded activity. Tasks in Done keep their green treatment.",
      },
    ],
  },
  {
    heading: "Claim renewal",
    blocks: [
      {
        kind: "paragraph",
        text: "After a turn that runs at least one tool, the inspector renews every live [claim](/docs/cli/next#claim-tasks) held by the conversation it shows, including claims held by its subagents, whether or not the chat mentions the task. It runs `zinn task heartbeat` as the [claim's holder](/docs/cli/identity#who-am-i). A turn that only writes text does not renew, and opening the panel does not renew.",
      },
      {
        kind: "paragraph",
        text: "A claim renews once at least half its lease has passed since its last renewal, so a claim receives at most two heartbeats per lease, about four calls per hour per held claim on a 30 minute lease. An expired claim is not renewed, so a lapse stays visible, and a claim is also not renewed when another holder has taken it or when 24 hours pass without a change to the task. There is no timer, so an idle conversation makes no calls, and renewal adds no board read: it uses the task list the inspector already loaded. Renewal runs only while the conversation is shown in the TUI inspector's sidebar. A conversation in another tab, OpenCode Desktop or `opencode run` does not renew.",
      },
    ],
  },
  {
    heading: "Task change notes",
    blocks: [
      {
        kind: "paragraph",
        text: "`heldTaskNotes` is off by default, because a note reaches the model as conversation input. It accepts `off`, `next-turn` and `wake`. A note goes to the conversation's main session, including when a family subagent holds the claim. It needs Zinn CLI 0.49.0 or newer. With an older CLI the notes stay off: no notes arrive, the plugin stops after one `capabilities` check, and it makes no repeated failing calls.",
      },
      {
        kind: "paragraph",
        text: "The inspector reports every change to a held task by someone outside the conversation family, including a person working in another terminal. Changes made by the conversation, its subagents and claim heartbeats are skipped. A note names the task, the actor, the kind of change and a short activity ID, leaves out comment and description text, and names the `zinn task view KEY` command to read the task. When someone else releases or takes over the claim, the note names the task as one you held. Several changes become one note, and a change is reported once.",
      },
      {
        kind: "paragraph",
        text: "`next-turn` adds the note at the next step or turn and does not start an idle agent. A change made while the agent is idle is included at the next turn. `wake` also starts an idle session. On OpenCode 2.6.7, while a session has a staged revert, OpenCode admits the wake note but starts the session only after the revert is cleared.",
      },
      {
        kind: "paragraph",
        text: "Nothing is read while the session holds no task. With `wake`, or with `next-turn` while a turn is active, the inspector keeps one `activity wait` per held task and runs one `task view` claim recheck at claim expiry, then starts a new wait if the claim is still held. The wait covers the rest of the claim, rounded up to whole minutes, from 1 minute to 24 hours, and 9 minutes when the expiry is unknown. With Zinn CLI older than 0.49.0, the notes stay off and no wait starts. When a watch has no saved cursor, the inspector first reads `activity list --task KEY --limit 1` for the newest activity to seed the cursor, and reads `activity list --task KEY --since <heldSince>` when newer activity exists to include the changes made since the watch started. A `next-turn` watcher that starts after an idle period uses the saved cursor, so a change made while the agent was idle is included at the next turn. Measured on a 2 minute lease, the wait and claim recheck for one held task made 6 calls in a 6.25 minute window, 57.6 calls per held task per session-hour, with each wait lasting about 120 seconds and each recheck about 50 ms. The baseline and catch-up reads add one or two calls when a claim is first watched, not per turn. The first watcher in a server process also makes one `capabilities` call. Offline token counts made with tiktoken 0.12.0 give a single-change note about 50 tokens, 42 to 60 with `o200k_base` and 45 to 60 with `cl100k_base`, and a three-task note 121 tokens with both tokenizers.",
      },
    ],
  },
  {
    heading: "Background calls",
    blocks: [
      {
        kind: "paragraph",
        text: "The inspector reads the board and recorded activity through the local Zinn CLI. These are the rates to expect while a session is open.",
      },
      {
        kind: "table",
        columns: ["Surface", "While in use", "While idle"],
        rows: [
          [
            "Desktop board summary",
            "One `task list` when a session opens, then one per refresh interval, at most 60 per hour at the default 1 minute, and one when the interval changes. A measured 31 minute run made 32 reads.",
            "0 on Home and drafts. An open session keeps reading every interval.",
          ],
          [
            "Desktop board",
            "No read of its own. While the tab is on screen it shares the board read the summary strip and the session activity tab use, at the refresh interval, and keeps it running when the summary strip is off. One `capabilities` per server process for priority and claim words, shared with the task detail dialog. A confirmed move or archive writes once and forces one board read.",
            "0 while the tab is closed.",
          ],
          [
            "Desktop task key",
            "No read while the strip holds board data. Otherwise one cached board read when the picker opens, at most one per command.",
            "0. Home and drafts make no reads.",
          ],
          [
            "Desktop task detail",
            "One `task view` per dialog open, plus one `capabilities` per process for the CLI's views description, shared with the desktop board tab. A failed or incompatible read tries again the next time a detail opens.",
            "0 while closed.",
          ],
          [
            "Desktop session keys",
            "Reads the active session's attribution file every 2 seconds while a session is routed, whether or not the board summary is shown, at most 1,800 reads per session hour. This is a local file read in the plugin server, not a CLI call, and it does not read the database.",
            "0 on Home and drafts. A routed session keeps reading every 2 seconds, with the board summary on or off.",
          ],
          [
            "Desktop session activity",
            "On Zinn CLI 0.50.0 or newer, a main session makes one `activity list` call per refresh after one `capabilities` check per server process. Subagent sessions and older CLIs make two calls, one for the session and one for its thread. It reads when the tab opens, at most once a minute while the tab is open and selected, and on each stamp click, so at most 60 refreshes per session-hour, or 120 activity calls per hour with two calls per refresh. It also reads the board at that cadence for task titles and columns, through the same cached read the summary strip uses, so the two share a read at the shorter of their intervals.",
            "0 while the tab is closed. Home and drafts make no reads.",
          ],
          [
            "TUI inspector",
            'A board read on mount, on a header click, and at a turn end after a Zinn command or 60 seconds. There is no timer, so an idle sidebar makes 0 board reads. One `activity list --since` probe covers every mentioned key that needs a mark. It runs when a new key appears, on a header click, on a turn end after a Zinn command, and otherwise at most once every 10 minutes, so at most 6 untriggered probes per session-hour plus one when a new key needs a mark. Opening a task detail reads `task view` once, and an open detail reads it again at each turn end. A move reads `project column list` once before its picker opens. A confirmed move, archive or edit writes once, forces one board read, and reads the reopened detail once. With `current` set to `"glyph"`, the sidebar shares one `capabilities` call per process with the task detail dialog, made the first time either needs the CLI\'s views description, and makes 0 with `"off"`. A failed or incompatible read tries again the next time a glyph sidebar opens, settings switch to `"glyph"` or a task detail opens.',
            "0. No timer runs, and the 30 second mark clock makes no CLI call.",
          ],
          [
            "TUI project and label lists",
            "The sidebar reads `project list` and `label list` with its board reads. Each is cached for 5 minutes, so each makes at most 12 untriggered reads per hour. A header click reads both again, and a turn end after a Zinn command reads the project list again.",
            "0. No timer.",
          ],
          [
            "TUI deleted-key lookup",
            "One `activity list --task KEY --show-deleted --action delete --json` for each unknown key mentioned in the chat. A key is checked once per sidebar mount while it stays unknown, at most one call per distinct unknown key per mount, and again only if it leaves the scan and returns. A failed lookup tries again on the next scan change. The rate follows the number of unknown keys, with no timer.",
            "0.",
          ],
          [
            "Claim renewal",
            "At most two heartbeats per claim per lease, about four per hour per held claim on a 30 minute lease, and only after a turn that ran a tool.",
            "0. There is no timer.",
          ],
          [
            "Task change notes",
            "With a held task and `heldTaskNotes` set to `next-turn` or `wake`, keeps one `activity wait` per held task, then runs one `task view` claim recheck at claim expiry and restarts the wait while the claim is still held. When a watch has no saved cursor, it first reads `activity list --task KEY --limit 1` to seed the cursor, and reads `activity list --task KEY --since <heldSince>` when newer activity exists, so one or two extra calls when a claim is first watched, not per turn. A measured 6.25 minute window on a 2 minute lease made 6 calls for one held task, 57.6 per held task per session-hour, plus one `capabilities` call the first time a watcher starts in a server process. 0 with `off` or no held task. Needs Zinn CLI 0.49.0 or newer. With an older CLI the notes stay off, the plugin stops after one `capabilities` check, and it makes 0 watcher calls.",
            "`wake` keeps the same rate while idle. `next-turn` makes 0 calls while idle. 0 with `off`, no held task or a CLI older than 0.49.0.",
          ],
        ],
      },
      {
        kind: "paragraph",
        text: "The desktop interval is set in the Zinn settings page. The conversation mark uses the same activity reads and adds no call of its own.",
      },
    ],
  },
  {
    heading: "Compatibility",
    blocks: [
      {
        kind: "paragraph",
        text: `Version ${opencodeInspector.version} targets OpenCode ${opencodeInspector.openCodeRange}, verified on ${opencodeInspector.verifiedVersion}, and its OpenTUI ${opencodeInspector.openTuiVersion} runtime. The \`${opencodeInspector.installRange}\` entry installs ${opencodeInspector.installLine} patches. Move to a new inspector minor only when its release notes name the OpenCode version it supports.`,
      },
    ],
  },
  {
    heading: "Update",
    blocks: [
      {
        kind: "paragraph",
        text: "OpenCode updates the package from the `opencode.json` entry. In OpenCode Desktop, open Settings › Extensions › Plugins, select Check for updates, then Update on the package. In the terminal, run `opencode plugin check` and `opencode plugin update`.",
      },
      {
        kind: "paragraph",
        text: `Both entries use the same spec, so an update installs the new ${opencodeInspector.installLine} package for both. Restart OpenCode to load the new TUI inspector and desktop entry. An exact version is skipped by the update check, so keep the \`${opencodeInspector.installRange}\` range.`,
      },
    ],
  },
  {
    heading: "Remove",
    blocks: [
      {
        kind: "paragraph",
        text: "Remove the package entry from each configuration file where you added it, then start OpenCode again. Your Zinn projects, tasks and activity remain in the database.",
      },
    ],
  },
];
