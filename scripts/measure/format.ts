/** Shell quoting and record folder names shared by the harness modes. */

function pad2(value: number): string {
  return value.toString().padStart(2, "0");
}

export function formatSessionId(date: Date): string {
  const day = `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}`;
  return `${day}-${pad2(date.getHours())}${pad2(date.getMinutes())}${pad2(date.getSeconds())}`;
}

/** Quotes one shell word. */
export function shellQuote(word: string): string {
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(word)) {
    return word;
  }
  return `'${word.replace(/'/g, `'\\''`)}'`;
}

export function commandLine(argv: ReadonlyArray<string>): string {
  return argv.map(shellQuote).join(" ");
}
