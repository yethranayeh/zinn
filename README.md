# Zinn

[![One board for all your agents. Figures walk along a road on a thick clay board with ZINN on its edge.](https://res.cloudinary.com/drwbqceye/image/upload/f_auto,q_auto,w_1200/v1798030295/homepage-social-card_lq2mzh.png)](https://zinn.sh)

Task management for coding agents.

[![skills.sh](https://skills.sh/b/yethranayeh/zinn)](https://skills.sh/yethranayeh/zinn)

> [!IMPORTANT]
> Commands, output, and the database schema may change between releases.
> Save a backup before upgrading: `zinn backup`.

## Install

```sh
npm i -g @zinn-dev/cli
```

Requires [Node.js](https://nodejs.org/) 24.16.0 or newer. See [Install](https://zinn.sh/docs/installation) for setup options, upgrading, and uninstalling.

## Quick start

Create a project, add a task, and move it through the board:

```sh
zinn project create MDR --name 'Macrodata Refinement'
zinn task create MDR --title 'Refine 75% of the numbers'
zinn task list MDR
zinn task move MDR-1 Doing
```

See the [Quick start](https://zinn.sh/docs/quick-start) for a complete first workflow, the [CLI reference](https://zinn.sh/docs/cli) for commands and input rules, and [Install with coding agents](https://zinn.sh/docs/installation#use-with-coding-agents) for agent setup.

## Data and upgrades

By default, Zinn stores projects and tasks in `~/.zinn/data/zinn.sqlite`. See [Data and backups](https://zinn.sh/docs/data) and [Settings](https://zinn.sh/docs/settings) for storage and upgrade behavior.

## Development

Zinn uses [Bun](https://bun.sh), pnpm, Node.js, and Git. From the repository root:

```sh
bun install
bun run typecheck
bun run test
bun run test:timings
bun run test:node
bun run test:release
```

`bun run test:timings` runs the full suite and rewrites `scripts/test-timings.json`, which CI reads to balance its three test shards. Run it after adding, removing or substantially changing test files. `bun run test:release` runs the build and package checks, which need pnpm, Git, and Node.js 24.16.0 or newer on `PATH`. The [website](docs/README.md) has its own checks.

Seed and use the isolated `.zinn-dev` database:

```sh
bun run dev:seed
bun run dev -- task list
```

`dev:seed` deletes and recreates only `.zinn-dev` and its SQLite sidecar files. `dev` always uses that isolated database; ordinary `zinn` commands use your configured database.

## Packages

| Package                                     | Purpose                           |
| ------------------------------------------- | --------------------------------- |
| [`@zinn-dev/cli`](packages/cli/README.md)   | The `zinn` command-line interface |
| [`@zinn-dev/core`](packages/core/README.md) | Shared operations and storage     |
| [`@zinn-dev/tui`](packages/tui/README.md)   | Terminal interface stub           |

## Integrations

Plugins, actions and themes for Claude Code, Codex, OpenCode, Rex and Firefox. See [Integrations](https://zinn.sh/integrations) for setup and removal.

## License

The Zinn software is [MIT licensed](LICENSE).

The name, the logo and the artwork are not part of that license. See [TRADEMARK.md](TRADEMARK.md).
