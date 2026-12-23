/** Preloaded into a CLI process on Windows, so output sent to a pipe is written as for a terminal. */
const columns = Number(process.env.ZINN_TEST_TERMINAL_COLUMNS);
const streams =
  process.env.ZINN_TEST_STDERR_REDIRECTED === "1"
    ? [process.stdout]
    : [process.stdout, process.stderr];

for (const stream of streams) {
  Object.defineProperty(stream, "isTTY", { value: true });
  Object.defineProperty(stream, "columns", { value: columns });
}

export {};
