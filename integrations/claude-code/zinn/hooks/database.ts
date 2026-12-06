// The Zinn database this session reads: its ZINN_DIR, null for the default. hooks/mentions.tsx reads the
// environment once at session start and sets it. hooks/pane.tsx reads it when a press runs.
let database: string | null = null;

export function setSessionDatabase(value: string | null): void {
  database = value;
}

export function sessionDatabase(): string | null {
  return database;
}
