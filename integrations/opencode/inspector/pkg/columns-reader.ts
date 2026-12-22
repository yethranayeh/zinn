import type { DetailRunner } from "./detail-reader.ts";
import type { Loaded } from "./types.ts";

import { runWithCli } from "./detail-reader.ts";
import { asString, errorText, isRecord } from "./parse.ts";

export type ColumnsRead =
  | { kind: "ready"; error: string; columns: Array<string> }
  | { kind: "error"; error: string; columns: Array<string> };

export type ColumnsReaderOptions = { run?: DetailRunner };

export type ColumnsReader = {
  columns(directory: string, key: string): Promise<ColumnsRead>;
};

/** The project a task key belongs to: everything before the final `-<number>`. */
export function projectKeyOf(key: string): string | undefined {
  const match = /^(.+)-\d+$/.exec(key);
  return match?.[1];
}

/** The column names in a `project column list --json` result, in the order given. */
export function parseColumnNames(raw: string): Loaded<Array<string>> {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    return { ok: false, error: `bad zinn json: ${errorText(error)}` };
  }
  if (!Array.isArray(data)) {
    return { ok: false, error: "unexpected zinn column list shape" };
  }
  const names: Array<string> = [];
  for (const item of data) {
    if (!isRecord(item)) {
      continue;
    }
    const name = asString(item["name"]);
    if (name !== undefined && name !== "") {
      names.push(name);
    }
  }
  return { ok: true, value: names };
}

/**
 * Reads one project's columns for a task key. A move picker reads this when it opens,
 * so an empty column is listed and no read runs while nobody acts.
 */
export function createColumnsReader(options: ColumnsReaderOptions = {}): ColumnsReader {
  const run = options.run ?? runWithCli;

  const columns = async (directory: string, key: string): Promise<ColumnsRead> => {
    const project = projectKeyOf(key);
    if (project === undefined) {
      return { kind: "error", error: `${key} is not a task key`, columns: [] };
    }
    const result = await run(directory, ["project", "column", "list", project, "--json"]);
    if (!result.ok) {
      return { kind: "error", error: result.error, columns: [] };
    }
    const parsed = parseColumnNames(result.value);
    if (!parsed.ok) {
      return { kind: "error", error: parsed.error, columns: [] };
    }
    return { kind: "ready", error: "", columns: parsed.value };
  };

  return { columns };
}
