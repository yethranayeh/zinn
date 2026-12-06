import { views } from "../../../../packages/cli/src/views";

// Constants printable on a docs page, keyed by their `JsonValue` tag name
const values = { views };
const maximumInlineWidth = 100;
const indentUnit = "  ";

export type JsonValueName = keyof typeof values;

export function jsonValue(name: JsonValueName) {
  if (!Object.hasOwn(values, name)) {
    throw new Error(`JsonValue has no value named ${name}`);
  }

  return printJson(values[name]);
}

// Keeps an object or array without nested ones on one line when it fits
function printJson(value: unknown, indent = "", keyWidth = 0): string {
  if (!isNested(value)) {
    return JSON.stringify(value);
  }

  const isArray = Array.isArray(value);
  const members = isArray
    ? value.map((item) => ({ key: "", item }))
    : Object.entries(value).map(([key, item]) => ({ key: `${JSON.stringify(key)}: `, item }));

  if (!members.some(({ item }) => isNested(item))) {
    const content = members.map(({ key, item }) => key + JSON.stringify(item)).join(", ");
    const inline = isArray ? `[${content}]` : `{ ${content} }`;
    if (indent.length + keyWidth + inline.length <= maximumInlineWidth) {
      return inline;
    }
  }

  const inner = indent + indentUnit;
  const lines = members.map(({ key, item }) => inner + key + printJson(item, inner, key.length));
  const [open, close] = isArray ? ["[", "]"] : ["{", "}"];
  return `${open}\n${lines.join(",\n")}\n${indent}${close}`;
}

function isNested(value: unknown): value is object {
  return typeof value === "object" && value !== null;
}
