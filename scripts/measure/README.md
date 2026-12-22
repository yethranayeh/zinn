# Measurement harness

Measures a published `@zinn-dev/cli` release, or a local build of the work tree: time, peak memory and output per command, where a command spends its time, database size on disk, and processor energy. Every run writes a dated record folder. Records are kept, never overwritten.

Development only. Requires macOS, Node and [hyperfine](https://github.com/sharkdp/hyperfine) 2.x on `PATH`. Energy mode and quiet sessions also need [benchdown](https://github.com/yethranayeh/benchdown), at the version pinned in `zinn/energy.ts`. Energy mode needs `sudo` for `powermetrics`.

```sh
cargo install benchdown --version 0.1.1 --locked
```

## Check existing records first

Results live in `.measure/results/`, one folder per run:

```
.measure/results/<yyyymmdd-hhmmss>-<mode>-<version>/
```

If a record for the same mode, version, sizes and commands exists and its load was low, use it instead of measuring again. `meta.json` in each folder says how the run was made.

## Modes

```sh
bun run measure time <version|local> [--sizes 100,1000,10000] [--runs 30] [--warmup 3] [--commands list,view,...] [--compile-cache off|warm|cold|disabled]
bun run measure profile <version|local> [--sizes 100] [--runs 10] [--warmup 3] [--commands list,view,...]
bun run measure disk <version|local>
bun run measure energy <version|local> [--rounds 5] [--check] [--sizes 100,10000] [--commands list,view,...]
```

`local` takes the place of the version and measures the work tree as it is now (see Local builds).

Commands: `list`, `list-json`, `list-all-json`, `view`, `create`, `move`, `search`, `backup`. Each runs against task `BNCH-50` or project `BNCH` in the fixture, except `list-all-json`, which lists every task with no project key, archived ones included (`zinn/commands.ts`).

- **time** runs every selected command at every size through hyperfine. Each run starts from a fresh copy of the fixture. It also times commands that read no store: `node -e 0`, `zinn --version`, `zinn --help`, `zinn task list --help` and `zinn capabilities --json`. Records: `t<size>.json` (hyperfine exports with peak memory), `startup.json`, `outputs.json` (stdout bytes, exit code, database size and files left per command).
- **time --compile-cache** runs every measured command with Node's compile cache (`NODE_COMPILE_CACHE`) in `runs/compile-cache/` of the build's cache folder. Without it, or with `off`, the harness sets no cache and the build decides: a build that keeps its own cache in the Zinn folder keeps it in the run's scratch folder. `disabled` sets `NODE_DISABLE_COMPILE_CACHE=1`, which turns every compile cache off, the build's own included. Compare `off` with `disabled` to time a build's own cache. `warm` empties the folder once before timing and lets the single output runs and the warmup runs fill it, so it needs `--warmup` of 1 or more. `cold` also removes the folder in hyperfine's prepare step before every run, so each run compiles every module and writes the cache, as the first call after an install or a Node update does. The folder is checked to lie inside the build's `runs/` folder before anything is removed. `meta.json` records the mode and the folder, and `outputs.json` the files the cache held at the end.
- **profile** runs every selected command under Node's CPU profiler (`node --cpu-prof`, one sample every 0.1 ms) and sorts the samples into stages. Each profiled run follows a plain run of the same command, so the record shows what profiling adds. Records: `profile.json` (wall times, stage times per run and each stage's share) and `profiles/`, with one `.cpuprofile` of about 230 KB per run, which Chrome DevTools opens. See Profile stages.
- **disk** builds fixtures with and without comments and writes the bytes an empty database, a task and a comment take (`disk.json`).
- **energy** runs the selected commands through `benchdown run`, which alternates idle and work blocks while `powermetrics` samples processor power, and reports energy per command above idle. Each block starts from a fresh copy of the fixture. Without `--commands` or `--sizes` it measures the fixed set: `node -e 0`, `list`, `list-json`, `view` and `create` at 100 tasks, and `list` at 10,000. `--check` is a short smoke run (one round of 5-second blocks). Records: `benchdown/`, with benchdown's `power.plist` (raw samples, about 65 MB for a full run), `blocks.tsv`, `analysis.json` and `meta.json`.

To analyze a saved run again, use `benchdown analyze <power.plist> <blocks.tsv> [samples.tsv]`. Energy records made before benchdown keep those files in the record folder itself. Their `analysis.json` is 2 to 6% low, so analyze them again before comparing.

A full energy run takes about 25 minutes and a full time run about 6.

## Profile stages

| Stage | Time in |
| --- | --- |
| `node` | Node's own code before and around the command |
| `modules` | loading files and running their setup code |
| `cli`, `core`, `libraries` | the CLI, core and the packages they use |
| `sqlite` | core's SQLite driver file: SQLite itself, disk access and turning rows into objects |
| `subprocess` | starting another program, such as `git`, and waiting for it |
| `gc` | garbage collection |
| `idle` | waiting with nothing to run |
| `native` | native code the profiler cannot attribute |

Node and native calls count for the packaged code that made them, so printing counts for `cli`. In a bundled CLI, the bundler's comment above each module tells which package a line came from.

The shares cover the profile, which starts after the Node process does and ends before it exits. The time outside it is in the wall times only. Profiling slows the command down, so use the shares and take milliseconds from **time** mode. Measured commands run without agent variables, so the CLI asks `git` who runs it.

## Installs and fixtures

Each version is installed once from npm into `~/Library/Caches/zinn-measure/<version>/` (`ZINN_MEASURE_HOME` moves it). A CLI that bundles core gets the core version it reports installed beside it. Fixtures are built there once with that version's own core and reused. Each task has a 40-character title, a 200-character description and, in `-c1` fixtures, one 200-character comment (`zinn/setup.ts`). Measured commands run with `ZINN_DIR` set to a scratch folder in the cache, so they never touch `~/.zinn`.

## Local builds

`local` measures a change before it ships. Every run first packs core and the CLI from the work tree, uncommitted changes included, the way `scripts/verify-installed.ts` does (`scripts/pack-work-tree.ts`). The packing happens in a temporary copy of the repository, which is removed afterwards, and the copy's package versions lose their `-dev` suffix so release preparation runs unchanged. The work tree's own files are never edited. The two packed files are installed with `file:` paths and a pnpm override, so a CLI that depends on core gets the packed core. Fixtures are built with that installed core, also when the CLI carries its own copy in a bundle.

A build is named by its checksum, not its version: SHA-256 of the CLI archive followed by the core archive, and its first 12 hex characters give `local-<checksum>`. That name replaces the version in the cache folder (`~/Library/Caches/zinn-measure/local-<checksum>/`, which also keeps the two archives) and in the record folder (`<stamp>-<mode>-local-<checksum>`). Packing an unchanged tree gives the same bytes, so a second run reuses the install and fixtures (`Reusing install`), and a changed tree gets a new folder. Cache folders are never invalidated.

`meta.json` of a local record has a `localBuild` entry: the full checksum, the work tree's CLI and core versions, and the release-form versions that were packed. Its `cli` and `core` fields hold the packed versions, which can equal a published release, so tell the two kinds apart by `localBuild` or by `-local-` in the folder name. Anything that publishes figures must skip local records.

## The record

Every folder has `meta.json`: mode, arguments, git commit and whether the tree was dirty, CLI, core, Node and hyperfine versions, macOS build and machine, load averages at start and end, and start and end times. Energy records add the benchdown version. The machine preflight, the `powermetrics` build check, the waits before blocks and the number of extra rounds are in `benchdown/meta.json`.

Compare a record's start load with other records from the same machine. Timings taken under much higher load are provisional.

## Energy method

benchdown owns the method: the block schedule, the wait for a quiet machine, which rounds are dropped and when a round is repeated. Its [documentation](https://www.aktasalper.com/benchdown/) describes it. The figure is whole-machine processor energy above idle, not energy of one process. A session can run past its estimate when rounds are repeated.

A new benchdown version can change the figures. Change the pinned version on purpose, and compare records only between versions known to agree.

## Quiet sessions

Long runs belong in one unattended quiet session, not a busy desktop. `measure:quiet` runs `benchdown session --out .measure`:

```sh
bun run measure:quiet --spotlight-off --wifi-off --jobs jobs.json
bun run measure:quiet --dry-run --wifi-off --jobs jobs.json
bun run measure:quiet --wifi-off -- bun run measure time 0.44.0
bun run measure:quiet restore
```

A jobs file is a JSON array of `{ "name", "command", "estimateMinutes" }`. Example:

```json
[
	{ "name": "energy", "command": "bun run measure energy 0.44.0", "estimateMinutes": 26 },
	{ "name": "timings", "command": "bun run measure time 0.44.0", "estimateMinutes": 9 }
]
```

The session asks for the password once, keeps the Mac awake, changes only the settings its flags name (`--spotlight-off`, `--time-machine-off`, `--wifi-off`) and restores them on exit, including a closed terminal or a killed wrapper. Before changing anything it writes a restore state file, so `restore` can undo a session lost to a crash or power cut. `--dry-run` prints the plan and changes nothing. With `--wifi-off`, every job must work offline: an install that is not cached yet fails. `--spotlight-off` leaves a volume whose index `mdutil` reports as read-only unchanged, such as the sealed system volume.

Each session writes `.measure/sessions/<id>/`: `session.log`, `status.txt` (one-line progress), `guard.log` (restores) and `samples.tsv` (load and the busiest processes every 5 seconds). Read `samples.tsv` beside a record to see what else ran during it. Jobs get its path in `BENCHDOWN_SESSION_SAMPLES`, which benchdown reads to drop rounds disturbed by background work.

## Layout

- `runner.ts`, `format.ts`: running commands and quoting them.
- `record.ts`: record folders and `meta.json` writing.
- `zinn/`: everything Zinn-specific. Installs, local builds, fixtures, command sets, modes and the entry point.

Tests: `bun run test scripts/measure`.
