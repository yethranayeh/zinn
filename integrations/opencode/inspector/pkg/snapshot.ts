import type { BoardSummary, Snapshot, TaskEntry } from "./rpc.ts";

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

import packageJson from "../package.json" with { type: "json" };
import {
  asFiniteNumber,
  asString,
  asStringArray,
  errorText,
  isRecord,
  parseClaim,
} from "./parse.ts";
import { BOARD_TTL_MS } from "./rpc.ts";

export type ZinnCli = {
  file: string;
  prefix: Array<string>;
};

/** A failed CLI run. `stderr` keeps the child's raw error output for a caller that reads the envelope. */
export class ZinnRunError extends Error {
  readonly stderr: string;
  constructor(message: string, stderr: string) {
    super(message);
    this.name = "ZinnRunError";
    this.stderr = stderr;
  }
}

/** The first existing file named by `names`, searched along PATH. */
const onPath = (names: ReadonlyArray<string>): string => {
  for (const directory of (process.env.PATH ?? "").split(delimiter)) {
    if (!directory) {
      continue;
    }

    for (const name of names) {
      const candidate = join(directory, name);
      if (existsSync(candidate)) {
        return candidate;
      }
    }
  }

  return "";
};

/**
 * Where the CLI's entry file can be for a desktop app whose PATH lacks the shell context
 */
const cliRoots = (): Array<string> =>
  [
    join(homedir(), ".bun", "install", "global", "node_modules", "@zinn-dev", "cli", "index.js"),
    process.env.APPDATA
      ? join(process.env.APPDATA, "npm", "node_modules", "@zinn-dev", "cli", "index.js")
      : "",
    join(homedir(), ".npm-global", "lib", "node_modules", "@zinn-dev", "cli", "index.js"),
    "/usr/local/lib/node_modules/@zinn-dev/cli/index.js",
    "/usr/lib/node_modules/@zinn-dev/cli/index.js",
  ].filter(Boolean);

/**
 * A `zinn` executable wins because it needs no node.
 * Then node plus the CLI's entry file.
 * A `.cmd`/`.bat` cannot be started by `execFile` without a shell,
 *  so Windows accepts only `zinn.exe`
 */
export const resolveZinn = (): ZinnCli => {
  if (process.env.ZINN_BIN) {
    return { file: process.env.ZINN_BIN, prefix: [] };
  }

  const bin = onPath(process.platform === "win32" ? ["zinn.exe"] : ["zinn"]);
  if (bin) {
    return { file: bin, prefix: [] };
  }

  const node =
    process.env.ZINN_NODE ?? onPath(process.platform === "win32" ? ["node.exe"] : ["node"]);
  const cli = process.env.ZINN_CLI ?? cliRoots().find((candidate) => existsSync(candidate)) ?? "";
  if (!node || !cli) {
    return { file: "", prefix: [] };
  }

  return { file: node, prefix: [cli] };
};

/** The server's client token, appended to any inherited client chain. */
export const zinnClientName = (): string => {
  const inherited = process.env.ZINN_CLIENT?.trim() ?? "";
  return inherited.length === 0
    ? `zinn-opencode:inspector-server/${packageJson.version}`
    : `${inherited} zinn-opencode:inspector-server/${packageJson.version}`;
};

/** The environment for a Zinn child process, carrying the server client token. */
export const zinnChildEnvironment = (): Record<string, string | undefined> => ({
  ...process.env,
  ZINN_CLIENT: zinnClientName(),
});

export const runZinn = (zinn: ZinnCli, argv: Array<string>, cwd: string): Promise<string> =>
  new Promise((resolve, reject) => {
    if (!zinn.file) {
      reject(
        new Error(
          "Zinn CLI not found. Set ZINN_BIN to the zinn executable, or ZINN_NODE and ZINN_CLI to the CLI's index.js.",
        ),
      );
      return;
    }

    execFile(
      zinn.file,
      [...zinn.prefix, ...argv],
      {
        cwd: cwd || undefined,
        env: zinnChildEnvironment(),
        encoding: "utf8",
        timeout: 15_000,
        windowsHide: true,
        maxBuffer: 16 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        if (error) {
          const detail = stderr.trim() ? `${error.message}\n${stderr.trim()}` : error.message;
          reject(new ZinnRunError(detail, stderr));
          return;
        }
        resolve(stdout);
      },
    );
  });

export const parseBoard = (raw: string): Array<Record<string, unknown>> => {
  const start = raw.indexOf("[");
  if (start < 0) {
    throw new Error("zinn task list returned no JSON");
  }

  return JSON.parse(raw.slice(start)) as Array<Record<string, unknown>>;
};

export const summarize = (tasks: ReadonlyArray<TaskEntry>, readAt: number): BoardSummary => {
  const counts = new Map<string, { count: number; category: string }>();
  let total = 0;

  for (const task of tasks) {
    // Archived tasks stay in a read but not in the board's counts.
    if (task.status === "Archived") {
      continue;
    }
    total += 1;
    if (!task.column) {
      continue;
    }

    const category = task.columnCategory ?? "";
    const entry = counts.get(task.column) ?? { count: 0, category: "" };
    entry.count += 1;
    if (!entry.category && category) {
      entry.category = category;
    }
    counts.set(task.column, entry);
  }

  return {
    total,
    columns: [...counts].map(([name, entry]) => ({
      name,
      count: entry.count,
      category: entry.category,
    })),
    readAt,
  };
};

export const parseTasks = (raw: string): Map<string, TaskEntry> => {
  const map = new Map<string, TaskEntry>();

  for (const item of parseBoard(raw)) {
    if (!isRecord(item)) {
      continue;
    }
    const key = asString(item["key"]);
    const title = asString(item["title"]);
    if (!key || !title) {
      continue;
    }
    map.set(key, {
      id: asString(item["id"]) ?? "",
      key,
      title,
      status: asString(item["status"]) ?? "",
      column: asString(item["column"]) ?? "",
      columnCategory: asString(item["column_category"]) ?? null,
      priority: asString(item["priority"]) ?? null,
      labels: asStringArray(item["labels"]),
      claim: parseClaim(item["claim"]),
      updatedAt: asFiniteNumber(item["updated_at"]) ?? 0,
    });
  }

  return map;
};

export type SnapshotReader = {
  snapshot(directory: string, force?: boolean): Promise<Snapshot>;
};

export type SnapshotReaderOptions = {
  readTasks?: (directory: string) => Promise<string>;
  now?: () => number;
};

type CacheEntry = {
  snapshot: Snapshot | undefined;
  /** The last good read, kept when a later read fails. */
  good: Snapshot | undefined;
  storedAt: number;
  inflight: Promise<Snapshot> | undefined;
};

const readTasksWithCli = (directory: string): Promise<string> =>
  runZinn(resolveZinn(), ["task", "list", "--all", "--json"], directory);

/**
 * One reader per directory. It is the plugin server's only board read, so the TUI and
 * the desktop strip see the same snapshot and read time.
 */
export function createSnapshotReader(options: SnapshotReaderOptions = {}): SnapshotReader {
  const readTasks = options.readTasks ?? readTasksWithCli;
  const now = options.now ?? (() => Date.now());
  const directories = new Map<string, CacheEntry>();

  const entryFor = (directory: string): CacheEntry => {
    let entry = directories.get(directory);
    if (!entry) {
      entry = { snapshot: undefined, good: undefined, storedAt: 0, inflight: undefined };
      directories.set(directory, entry);
    }
    return entry;
  };

  const failed = (entry: CacheEntry, error: string): Snapshot =>
    entry.good
      ? { ...entry.good, error }
      : { tasks: [], active: [], total: 0, columns: [], readAt: 0, error };

  const read = async (directory: string, entry: CacheEntry): Promise<Snapshot> => {
    try {
      const tasks = [...parseTasks(await readTasks(directory)).values()];
      const readAt = now();
      const summary = summarize(tasks, readAt);
      const snapshot: Snapshot = {
        tasks,
        active: tasks.filter((task) => task.status === "Active"),
        total: summary.total,
        columns: summary.columns,
        readAt,
        error: "",
      };
      entry.snapshot = snapshot;
      entry.good = snapshot;
      entry.storedAt = readAt;
      return snapshot;
    } catch (error) {
      const snapshot = failed(entry, errorText(error));
      entry.snapshot = snapshot;
      entry.storedAt = now();
      return snapshot;
    }
  };

  const start = (directory: string, entry: CacheEntry): Promise<Snapshot> => {
    const run = read(directory, entry).finally(() => {
      if (entry.inflight === run) {
        entry.inflight = undefined;
      }
    });
    entry.inflight = run;
    return run;
  };

  const snapshot = (directory: string, force = false): Promise<Snapshot> => {
    const entry = entryFor(directory);
    const fresh = entry.snapshot !== undefined && now() - entry.storedAt <= BOARD_TTL_MS;

    if (!force && fresh) {
      return Promise.resolve(entry.snapshot as Snapshot);
    }
    if (!force && entry.inflight) {
      return entry.inflight;
    }

    if (force) {
      // Wait for the current read, then start a new one. Chained per directory, so
      // two forced reads cannot cache an older snapshot last.
      const previous = entry.inflight ?? Promise.resolve();
      const run = previous.catch(() => undefined).then(() => start(directory, entry));
      entry.inflight = run;
      return run;
    }

    return start(directory, entry);
  };

  return { snapshot };
}
