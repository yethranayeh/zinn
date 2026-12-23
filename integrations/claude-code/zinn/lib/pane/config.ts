// The pane's options. Pure.

export type Config = { enabled: boolean };

export function parseConfig(options: Readonly<Record<string, unknown>>): Config {
  return { enabled: options["pane"] !== false };
}
