/** A hook for tests that records how it was run. Hooks run in cmd.exe on Windows, so it avoids shell syntax. */
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";

const STDIN_FD = 0;

/** The command of a hook that appends its stdin, working folder and ZINN_HOOKS to `<name>.*` files in `folder`, and its name to `order`. */
export function recordingHookCommand(folder: string, name: string) {
  return `"${process.execPath}" "${import.meta.path}" "${folder}" ${name}`;
}

if (import.meta.main) {
  const [folder, name] = process.argv.slice(2) as [string, string];
  appendFileSync(join(folder, `${name}.stdin`), readFileSync(STDIN_FD));
  appendFileSync(join(folder, `${name}.cwd`), `${process.cwd()}\n`);
  appendFileSync(join(folder, `${name}.env`), `${process.env.ZINN_HOOKS}\n`);
  appendFileSync(join(folder, "order"), `${name}\n`);
}
