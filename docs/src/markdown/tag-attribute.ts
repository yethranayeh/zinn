/** Reads a quoted attribute from an MDX tag for pages that are rendered without MDX */
export function tagAttribute(tag: string, name: string) {
  return tag.match(new RegExp(`\\b${name}=(["'])(.*?)\\1`))?.[2];
}
