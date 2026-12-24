---
name: zinn
description: >-
  Work a Zinn project board alongside coding work. Use before substantial work,
  when resuming work, when recording follow-up tasks, and when finishing a
  reviewable handoff, where the user or repository uses Zinn: the user requests
  it, repository instructions mention it, zinn.local.json exists, or a Zinn task
  key is referenced.
metadata:
  zinn-cli-reviewed-version: "0.50.0"
---

# Work with a Zinn board

Use the user's existing project and workflow. Repository and user instructions determine what work is authorized. Tracking a task does not authorize implementation, commits, publication, or unrelated changes.

## Find the work

1. Before substantial work, resolve the project. Use `zinn info --json` for the configured default project and selected database. If the project remains unidentified, use the user or repository's project setting and `zinn project list --json` to identify it. Ask when the project is ambiguous; do not create a project just to proceed. Result: one identified project in the intended store.
2. Read an explicitly referenced task with `zinn task view <task-key> --json`. Otherwise inspect the project's tasks and find an existing task matching the requested work. When asked to pick up the next work without a particular task, run `zinn task next <project-key> --json`. It returns a ready task from the project's todo columns, or its backlog columns when no todo task is ready, or `null` when none is ready. Fetch any task you choose with `zinn task view <task-key> --json` before changing it. A list, search or next result does not include the task's comments and relations. Read the full task even when its title and description already match. On resuming, refresh that task instead of creating another. If substantial authorized work has no task, create one describing its scope and completion criteria. Result: a matching task with its description, comments, and relations read.
3. Read the project's columns with `zinn project column list <project-key> --json`. Each column's `category` says what it holds, whatever the column is called. Follow the project's workflow rather than assuming default column names. Check the task's current column before taking it: another agent may already be working on it. Before the first implementation edit, take the task by moving it to the working column, the one with the `in_progress` category, with `--from` naming the column you saw it in: `zinn task move <task-key> '<working column>' --from '<current column>' --json`. If that move fails with a `conflict` error, someone else moved the task first: leave it, and pick again. After the move succeeds, claim the task so others can see that the work is alive: `zinn task claim <task-key> --lease 30m --json`. If the claim fails with a `conflict` error whose reason is `claimed`, someone else holds the task, even though your move succeeded: leave it where it is, and pick again. Pick again only when you chose the task yourself. When the user asked for it, tell them who holds it and until when, and ask how to proceed. Never pass `--force` unless the user tells you to. A request to work on or continue the task is not permission to take over its claim. Every change you make to the task, such as a comment, an edit or a move, renews the claim. Before a long stretch without such a change, run `zinn task heartbeat <task-key>`. A heartbeat renews the lease, not the 24-hour limit since your last change to the task. If it fails, the claim is not yours to continue: `claimed` means someone else took it over, `not_claimed` means it is gone, and `claim_limit` means it expired 24 hours after your last change. Leave it, and pick again. A claim refuses nobody else's writes, so keep guarding your own: `--from` on moves, and the `--expect-*` flags of `task edit` for values you read before editing. Ask when the workflow or ownership is unclear. Result: the task is visibly in progress and claimed before implementation begins.

## Keep context useful

Record meaningful progress, decisions, verification results, and blockers in short task comments. On interrupted work, leave enough context for a later session to resume. Avoid a comment for every command or file read.

These field roles are recommendations the user may adopt:

- Description: the current specification, updated when requirements change.
- Comments: short dated updates containing outcomes, decisions and who made them, measurements, open items, and references. Put bulky evidence in a linked document or PR.
- Columns, relations, and labels: status and structure, rather than repeating that metadata in prose.

When follow-up work appears, search for an existing task before creating one. Record a new task's problem and scope, and link it to the current work. A dependency points from the task that needs something to the task it needs; use a related relation when neither must precede the other. Recording follow-up work does not authorize doing it now. Result: follow-up work has a task and a useful link.

## Wait for other agents

When your work waits on another agent or a person, such as a worker's report comment or an answer to your question, wait for their activity with `zinn activity wait`. It takes the filters of `zinn activity list`, such as `zinn activity wait --task <task-key> --action comment_create --json`, prints the matching activity and exits. To watch a task while you change it yourself, add `--exclude-session @me`, which leaves out changes made in your session, including those of subagents that share it. Run the wait as a background shell call when your host notifies you once a background call ends, and keep working meanwhile. Wait in the foreground only when no next step can proceed without the event. Keep `--timeout` below your host's time limit for one tool call. It defaults to 9m. After a match, stderr gives the command that waits for the next one. A wait that runs out of time fails with the error code `timed_out`, and one that stops because the database was restored, migrated or replaced fails with `conflict`. Either error's help gives the command that continues. Run the given command for your next wait: its `--starting-after` keeps activity committed between waits from being missed. Result: you act on the event once it arrives, and no event is missed between waits.

## Finish or hand off

When implementation and appropriate verification are complete, add a concise outcome comment with checks and any remaining limitations, move the task to the project's review column, the one with the `review` category, and report its key with the reviewable result. The move releases your claim. Follow explicit user or repository completion rules when they differ. If work remains incomplete or blocked, record that state and the next step rather than moving it to review. Then, when you stop working on the task, such as after one phase of it or when you give up, release your claim with `zinn task release <task-key>` so that another session can claim it. Result: the board and final report agree about what is ready.

## Use the installed CLI

Discover exact commands and flags with `zinn --help` and `zinn <command> --help`. Follow the installed help if it differs from this skill. The skill and CLI can be updated separately. Use `--json` when consuming results programmatically. To read only some keys of a large result, such as a long task list, add `--fields` with the top-level key names: `zinn task list <project-key> --json --fields key,title,column,claim`. Check command exit status: errors go to stderr, and empty stdout from a failed command is not an empty successful result.

If the installed CLI lacks a command or option this skill uses, tell the user that this skill and their CLI differ, and that `zinn skill install` installs the skill that matches their CLI. For a copy inside the project, such as `.agents/skills/zinn`, they run `zinn skill install --project` in that project. Continue with what the installed help offers.

`ZINN_AGENT`, `ZINN_MODEL`, and `ZINN_EFFORT` can declare the agent, model, and effort of the execution making a change when automatic detection or host integration does not provide them. Use only known values; leave unknown values unset.

`task next` skips tasks with a live claim, but agents asking at the same moment can still receive the same task. Only a move with `--from` takes it, and of several agents moving one task from the same column, one succeeds. To find ready work already in progress, run `zinn task next <project-key> --column '<working column>' --json`. Claim it before continuing it. Coordinate parallel work with the user or host; task coordination does not isolate a shared working tree.

To see who is working on tasks, use `zinn task list --all-projects --claimed` or add `--claimed` to a task search. These select live claims and show remaining lease time in text output. Holder IDs may be abbreviated in task rows. Use `zinn task view <task-key> --json` to read the full stored identity and exact expiry.

To find your own live claims, use `zinn task list --all-projects --claimed-by @me` or add `--claimed-by @me` to a task search. To find another holder's live claims, pass the full stored session ID, or the full thread ID if the claim has no session. Add `--claimed` to include remaining lease time in text output.

To inspect all tasks in a working column without a live claim, use `zinn task list --all-projects --unclaimed --column '<working column>'`. This includes tasks with expired or absent claims, even when dependencies block pickup. Text output shows the elapsed time since an expired claim ended. Check task context before taking over work. `--unclaimed` is also available on task search and is exclusive with `--claimed` and `--claimed-by`.

For example, substitute the actual project, task, and observed column names:

```sh
zinn --help
zinn info --json
zinn project list --json
zinn task list APP --json
zinn task view APP-1 --json
zinn project column list APP --json
zinn task move APP-1 Doing --json
zinn task list APP --unclaimed --column Doing --json
zinn task claim APP-1 --lease 30m --json
zinn task list --all-projects --claimed --json --fields key,title,column,claim
zinn task list --all-projects --claimed-by @me --json --fields key,title,column,claim
zinn task comment create APP-1 --text 'Implementation verified; ready for review.' --json
zinn task move APP-1 Review --json
```
