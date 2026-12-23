# Zinn for Claude Code

Experimental. Three Claude Code plugins that bring Zinn into a Claude Code session. `zinn` and
`zinn-identity` add no tool, prompt section or model turn, so they cost no tokens. `zinn-tools` gives the
model a tool, a command or notes only when you turn them on.

- **`zinn`**: under each reply, a status mark and a short title for every Zinn task key the reply mentions,
  with a key the store does not have flagged as `✗ not in Zinn`. A task under a live claim says until when it
  is held, in local time: `yours until 14:30` for this session's claim, `held until 14:30` for another's.
  `/zinn-show` opens a pane on a task, a board or the list of boards, and can move or archive the task it shows.
  A dim `zinn` in the prompt footer says the plugin is loaded, and names the task this session holds:
  `zinn ◆ ABC-7`.
- **`zinn-identity`**: declares the session, subagent, model and effort to Zinn in each shell Claude Code
  starts, so Zinn's activity log tells sessions apart. See [actor identity](https://zinn.sh/docs/cli/identity).
- **`zinn-tools`**: a `task` tool the model can call to look up a Zinn task by key, and a `/zinn-task KEY [request]`
  command (short form `/zt`) that puts a task's JSON in front of the model. Each is off until you turn on its
  option, `taskLookup` or `taskCommand`. The tool's definition is sent with every request, about 230 tokens.
  Each command run adds the task's size to the conversation, about 4,000 tokens for a task with a long
  description and four comments (measured on Claude Code 2.1.346). A request given to the command is read by the model with your next message.
  The `taskCommandSubmit` option, also off by default, sends it right away instead, which starts one model turn.
  The `heldTaskNotes` option tells the agent when someone else changes a task it has claimed. With `next-turn`, the
  agent reads the note at its next step, or with your next message if it is idle. With `wake`, an idle agent starts a
  turn to read it. The default is `off`. A note costs about 100 tokens (measured on Claude Code 2.1.357). The
  [guide](https://zinn.sh/integrations/claude-code#notes-about-claimed-tasks) says how often the plugin checks for changes.

## Requirements

- Claude Code with mods (plugins with a hooks module): 2.1.352 or newer for `zinn`, 2.1.357 for `zinn-tools` and
  2.1.327 for `zinn-identity`.
- The Zinn CLI on `PATH` as `zinn`. The plugins read the database through it. The `zinn` plugin needs 0.48.0 or
  newer: it loads its task list with `--fields`, which keeps the output under Claude Code's 4 MiB limit. With an
  older CLI it names the version to update to and marks no task keys. The `heldTaskNotes` option of `zinn-tools`
  needs 0.50.0 or newer. With an older CLI the agent gets no notes.

## Install

```sh
claude plugin marketplace add yethranayeh/zinn --sparse .claude-plugin
claude plugin install zinn@zinn
claude plugin install zinn-identity@zinn
claude plugin install zinn-tools@zinn
```

Always add the marketplace with `--sparse .claude-plugin`. Each plugin is fetched from its own folder at the
commit of its release, so the marketplace needs only that one folder of the repository. Start a new session
afterwards.

The two plugins install separately so that `zinn-identity` keeps working when a Claude Code update refuses the `zinn` plugin's module.

## Update

Updates are manual. To get a new release:

```sh
claude plugin marketplace update zinn
claude plugin update zinn@zinn
claude plugin update zinn-identity@zinn
claude plugin update zinn-tools@zinn
```

## Use

`/zinn-show ZCC-20` opens a task in a pane, and `/zinn` shows what is loaded. The [Claude Code guide](https://zinn.sh/integrations/claude-code) covers the pane, every option, the identity variables, updates and removal.

## Development

`bun run claude-code:check` runs each plugin's checks: the manifest, `claude plugin validate`,
`claude plugin test` and a type check against the running Claude Code's declarations. Claude Code writes
those declarations when a session loads its plugin-authoring skill, so load that skill once after a Claude
Code update. A running session hot-reloads a plugin loaded with `--plugin-dir` when its files change.

To use the plugins from a clone, as they are on your branch:

```sh
claude plugin marketplace add ./integrations/claude-code
claude plugin install zinn@zinn-dev
claude plugin install zinn-identity@zinn-dev
claude plugin install zinn-tools@zinn-dev
```

To try a plugin for one session without installing it:

```sh
claude --plugin-dir ./integrations/claude-code/zinn
```
