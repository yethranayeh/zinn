# Zinn for Claude Code

Experimental. Three Claude Code plugins that bring Zinn into a Claude Code session. `zinn` and
`zinn-identity` add no tool, prompt section or model turn, so they cost no tokens. `zinn-tools` gives the
model a tool or a command only when you turn it on.

- **`zinn`**: under each reply, a status mark and a short title for every Zinn task key the reply mentions,
  with a key the store does not have flagged as `✗ not in Zinn`. A task under a live claim says until when it
  is held, in local time: `yours until 14:30` for this session's claim, `held until 14:30` for another's.
  `/zinn-show` opens a pane on a task, a board or the list of boards. A dim `zinn` in the prompt footer says
  the plugin is loaded, and names the task this session holds: `zinn ◆ ABC-7`.
- **`zinn-identity`**: declares the session, subagent, model and effort to Zinn in each shell Claude Code
  starts, so Zinn's activity log tells sessions apart. See [actor identity](https://zinn.sh/docs/cli/identity).
- **`zinn-tools`**: a `task` tool the model can call to look up a Zinn task by key, and a `/zinn-task KEY [request]`
  command (short form `/zt`) that puts a task's JSON in front of the model. Each is off until you turn on its
  option, `taskLookup` or `taskCommand`. The tool's definition is sent with every request, about 230 tokens.
  Each command run adds the task's size to the conversation, about 4,000 tokens for a task with a long
  description and four comments (measured on Claude Code 2.1.346). A request given to the command is read by the model with your next message.
  The `taskCommandSubmit` option, also off by default, sends it right away instead, which starts one model turn.

## Requirements

- Claude Code 2.1.327 or newer, with mods (plugins with a hooks module). `zinn-tools` needs 2.1.346 or newer, and
  the `zinn` plugin 0.4.0 needs 2.1.352 or newer.
- The Zinn CLI on `PATH` as `zinn`. Tested with 0.48.0. The plugins read the database through it. The `zinn` plugin
  0.4.0 needs 0.48.0 or newer: it loads its task list with `--fields`, which keeps the output under Claude Code's
  4 MiB limit. With an older CLI it names the version to update to and marks no task keys. Before 0.4.0, marks
  follow each column's category and claims show, both from 0.45.0, and with an older CLI marks follow the
  column's name or its place on the board. The pane and the footer's claim mark need 0.47.0 or newer. With an
  older CLI, `/zinn-show` names the side to update instead of drawing a task or board.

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
