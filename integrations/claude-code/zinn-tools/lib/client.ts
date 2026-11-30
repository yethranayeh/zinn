// The client chain a `zinn` run declares in ZINN_CLIENT (https://zinn.sh/docs/core#client-chain-convention)
// A copy of the zinn plugin's lib/client.ts: each plugin installs on its own, so neither can import the other.

export function clientToken(part: string, version: string): string {
  return `zinn-claude-code:${part}/${version}`;
}

/**
 * The inherited chain, trimmed, then the token, one space between.
 * A blank inherited chain leaves the token.
 */
export function clientChain(inherited: string | null | undefined, token: string): string {
  const kept = inherited?.trim() ?? "";
  return kept === "" ? token : `${kept} ${token}`;
}
