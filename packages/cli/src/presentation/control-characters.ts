const CONTROL_CHARACTER_PATTERN = /\p{Cc}/gu;
// Every control character except tab, line feed and the carriage return of a CRLF line break
const CONTROL_CHARACTER_OUTSIDE_LAYOUT_PATTERN = /\r(?!\n)|[^\P{Cc}\t\n\r]/gu;

/**
 * Shows each stored control character as "?", as POSIX `ls -q` does for file names,
 * so the terminal never reads stored text as a command.
 * Each replacement is one character, so offsets into the text stay valid.
 * With `keepsLineBreaks`, tabs and line breaks stay as they are.
 */
export function replaceControlCharacters(text: string, { keepsLineBreaks = true } = {}) {
  const pattern = keepsLineBreaks
    ? CONTROL_CHARACTER_OUTSIDE_LAYOUT_PATTERN
    : CONTROL_CHARACTER_PATTERN;
  return text.replace(pattern, "?");
}
