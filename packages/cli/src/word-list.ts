/** Joins words as "a, b and c", with no comma before "and". */
export function joinWithAnd(words: Readonly<Array<string>>) {
  return words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}
