/** Facts about an expected failure, independent of a client's output format. */
export type FailureKind = "input" | "missing" | "conflict" | "storage";

export type FailureFacts = {
  entity?:
    | "project"
    | "task"
    | "comment"
    | "label"
    | "column"
    | "relation"
    | "activity"
    | "database"
    | "backup";
  key?: string;
  field?: Array<string | number>;
  reason?:
    | "invalid_json"
    | "invalid_settings"
    | "invalid_storage"
    | "already_exists"
    | "archived"
    | "parent_exists"
    | "relation_changed"
    | "column_changed"
    | "value_changed"
    | "cycle"
    | "different_project"
    | "different_column"
    | "ambiguous_reference"
    | "invalid_cursor"
    | "cursor_version"
    | "different_sort"
    | "task_id_cursor"
    | "text_match_count"
    | "no_columns"
    | "has_tasks"
    | "unmarked_database"
    | "newer_database"
    | "older_database"
    | "migration_paused"
    | "invalid_backup"
    | "busy"
    | "permission_denied"
    | "read_only"
    | "disk_full"
    | "corrupt"
    | "not_database"
    | "missing_index"
    | "claimed"
    | "not_claimed"
    | "claim_limit";
  matchCount?: number;
  candidateIds?: Array<string>;
  settingsPath?: string;
  path?: string;
  databasePath?: string;
  backupDirectory?: string;
  backupPath?: string;
  applied?: true;
  schemaVersion?: number;
  supportedSchemaVersion?: number;
  expectedColumn?: string;
  actualColumn?: string;
  changedFields?: Array<string>;
  /** When the task's current claim expires in epoch milliseconds */
  claimExpiresAt?: number;
};

export class CoreError extends Error {
  override name = "CoreError";
  readonly kind: FailureKind;
  readonly facts: FailureFacts;

  constructor(
    message: string,
    kind: FailureKind,
    facts: FailureFacts = {},
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.kind = kind;
    this.facts = facts;
  }
}

const MISSING_FILE_CODES = new Set(["ENOENT", "ENOTDIR"]);

/** Whether a file system call failed due to nonexistent file or folder */
export function isMissingFileError(error: unknown) {
  return error instanceof Error && "code" in error && MISSING_FILE_CODES.has(String(error.code));
}

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

type AppliedDatabaseChange = {
  databasePath: string;
  backupPath: string | null;
  previousVersion?: number;
  finalVersion?: number;
};

/** A database change committed before connection cleanup failed */
export class DatabaseChangeAppliedError extends CoreError {
  override name = "DatabaseChangeAppliedError";
  readonly result: AppliedDatabaseChange;

  constructor(
    operation: "upgrade" | "automatic upgrade" | "restore",
    result: AppliedDatabaseChange,
    schemaVersion: number,
    cause: unknown,
  ) {
    const { databasePath, backupPath, previousVersion } = result;
    const action = operation === "restore" ? "restored at" : "upgraded to";
    let outcome = `${action} schema version ${schemaVersion}`;
    if (operation === "automatic upgrade" && previousVersion !== undefined) {
      outcome = `upgraded from schema version ${previousVersion} to ${schemaVersion}`;
    }
    const snapshot =
      backupPath === null ? "" : `. The previous database was saved to ${backupPath}`;

    super(
      `The database at ${databasePath} was ${outcome}. Connection cleanup failed (${errorMessage(cause)})${snapshot}`,
      "storage",
      {
        entity: "database",
        databasePath,
        schemaVersion,
        applied: true,
        backupPath: backupPath ?? undefined,
      },
      { cause },
    );
    this.result = result;
  }
}

export type ValidationIssue = { code: string; path: Array<string | number>; message: string };

/** Keeps schema issue locations without retaining the submitted object. */
export class InputValidationError extends CoreError {
  override name = "InputValidationError";
  readonly issues: Array<ValidationIssue>;

  constructor(
    issues: ReadonlyArray<{ code: string; path: ReadonlyArray<PropertyKey>; message: string }>,
  ) {
    const safeIssues = issues.map(({ code, path, message }) => ({
      code,
      path: path.map((part) => (typeof part === "symbol" ? String(part) : part)),
      message,
    }));
    super(safeIssues.map((issue) => issue.message).join("\n"), "input", {
      field: safeIssues[0]?.path,
    });
    this.issues = safeIssues;
  }
}
