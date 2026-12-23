/**
 * A clip-path with uneven edges, as if cut from clay. Columns and rows set how many points an edge has,
 * depth how far it wears away in pixels. The same seed always gives the same shape.
 */
export function clayEdge(seed: number, columns: number, rows: number, depth: number): string {
  let state = seed;
  // The Lehmer generator, which spreads the wear evenly between 0 and 1
  const wear = () => {
    state = (state * 48271) % 2147483647;
    return Math.round((state / 2147483647) ** 2 * depth * 10) / 10;
  };
  const along = (index: number, count: number) => `${Math.round((index / count) * 1000) / 10}%`;
  const inFromEnd = () => `calc(100% - ${wear()}px)`;

  const top = Array.from({ length: columns }, (_, index) => `${along(index, columns)} ${wear()}px`);
  const right = Array.from({ length: rows }, (_, index) => `${inFromEnd()} ${along(index, rows)}`);
  const bottom = Array.from(
    { length: columns },
    (_, index) => `${along(columns - index, columns)} ${inFromEnd()}`,
  );
  const left = Array.from(
    { length: rows },
    (_, index) => `${wear()}px ${along(rows - index, rows)}`,
  );

  return `polygon(${[...top, ...right, ...bottom, ...left].join(",")})`;
}
