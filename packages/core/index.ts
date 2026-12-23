export type { ProjectCreateInput, ProjectEditInput } from "./src/schemas/project.js";
export type {
  ColumnCategory,
  ColumnCreateInput,
  ColumnEditInput,
  ColumnDeleteInput,
  ColumnOrderInput,
  ColumnInspectionInput,
} from "./src/schemas/column.js";
export type {
  TaskCreateInput,
  TaskEditInput,
  TaskListInput,
  TaskNextInput,
  TaskPageInput,
  TaskSearchInput,
  TaskStateFilter,
  TaskOrderManyInput,
  TaskClaimInput,
} from "./src/schemas/task.js";
export type {
  TaskWithKey,
  TaskChange,
  TaskClaimChange,
  TaskClaim,
  NearbyClaim,
  OthersClaim,
  TaskAttribution,
  TaskBlamedValue,
  TaskBlame,
  ColumnChange,
  ProjectChange,
  LabelChange,
  CommentChange,
  TaskPriority,
  TaskRelationType,
  Label,
  LabelColor,
  Actor,
  ActorKind,
  Activity,
  ActivityAction,
  ActivityEntityType,
  Comment,
  CommentWithKey,
} from "./src/types.js";
export type {
  LabelCreateInput,
  LabelDeleteInput,
  LabelEditInput,
  TaskLabelInput,
} from "./src/schemas/label.js";
export type { RelationCreateInput, RelationDeleteInput } from "./src/schemas/relation.js";
export type {
  CommentCreateInput,
  CommentDeleteInput,
  CommentEditInput,
} from "./src/schemas/comment.js";
export type { TextEdit } from "./src/schemas/text-edit.js";
export type { ActivityTextMatch, TaskSearchMatch } from "./src/operations/search.js";
export type { ActivityChangedField, ActivityListInput } from "./src/schemas/activity.js";
export type {
  ActivityFollower,
  ActivityFollowInput,
  ActivityFollowStop,
  ActivityTaskIdentity,
} from "./src/operations/activity.js";
export type { BackupCreateInput, BackupRestoreInput } from "./src/operations/backup.js";
export type { MigrateResult } from "./src/migrations/migrate.js";
export type { RestoreResult } from "./src/migrations/restore.js";
export type { ReindexResult } from "./src/migrations/reindex.js";
export type { LockWait, UpgradeResult } from "./src/migrations/upgrade.js";
export type { OpenPolicy, ReadOnlyReason } from "./src/migrations/open-policy.js";
export type { ReleaseMode } from "./src/release.js";
export type { NearbySessions, Settings, TelemetryMode } from "./src/schemas/settings.js";
export type {
  ResolvedSettings,
  ResolvedTelemetry,
  SettingsFile,
  SettingsInputs,
  TelemetrySource,
} from "./src/settings.js";
export type { SettingsFileInspection, SettingsInspection } from "./src/settings.js";
export type { StoreInfo } from "./src/operations/info.js";
export type { DoctorCheck, DoctorStatus } from "./src/operations/doctor.js";
export type { FailureKind, FailureFacts, ValidationIssue } from "./src/errors.js";
export type { SqliteCode, SqlitePrimaryCode } from "./src/sqlite/database.js";
export type { BackupStorage, ConfiguredStorage, Storage } from "./src/storage.js";
export type { ClaimHolderMatch } from "./src/operations/shared.js";

export {
  labelCreateSchema,
  labelColorSchema,
  labelDeleteSchema,
  labelEditSchema,
  taskLabelSchema,
} from "./src/schemas/label.js";
export { projectCreateSchema, projectEditSchema } from "./src/schemas/project.js";
export {
  columnCategorySchema,
  columnCreateSchema,
  columnEditSchema,
  columnDeleteSchema,
  columnOrderSchema,
  columnInspectionSchema,
} from "./src/schemas/column.js";
export {
  taskCreateSchema,
  taskPrioritySchema,
  taskEditSchema,
  taskListSchema,
  taskPageSchema,
  taskSortSchema,
  taskStateFilterSchema,
  taskSearchSchema,
  taskOrderManySchema,
  taskDeleteManySchema,
  taskClaimSchema,
  MIN_CLAIM_LEASE_MS,
  CLAIM_WORK_LIMIT_MS,
  positiveIntegerPattern,
  searchLimitMessage,
  parseTaskKey,
} from "./src/schemas/task.js";
export {
  relationCreateSchema,
  relationDeleteSchema,
  relationTypeSchema,
} from "./src/schemas/relation.js";
export { textEditSchema } from "./src/schemas/text-edit.js";
export { MAX_TEXT_BYTES } from "./src/schemas/text.js";
export { timestampSchema } from "./src/schemas/timestamp.js";
export { actorSchema, actorKindSchema, parseClientChain } from "./src/schemas/actor.js";
export {
  activityActionSchema,
  activityEntityTypeSchema,
  activityChangedFieldSchema,
  activityChangedFieldsWithOptionalValue,
  activityChangedFieldsWithoutValue,
  activityChangedSchema,
  activityIdSchema,
  activityIdSuffixLength,
  activityIdSuffixMark,
  activityListSchema,
  activityTimestampSchema,
  activityTaskKeySchema,
  activityTaskIdSchema,
  activityProjectKeySchema,
  activityProjectIdSchema,
  activityLimitMessage,
  minimumActivityIdLength,
} from "./src/schemas/activity.js";
export {
  commentCreateSchema,
  commentDeleteSchema,
  commentEditSchema,
} from "./src/schemas/comment.js";
export { SETTINGS_VERSION, settingsSchema, telemetryModeSchema } from "./src/schemas/settings.js";
export {
  BYTES_PER_MEGABYTE,
  chooseDefaultProject,
  resolveClaimedTasksHint,
  resolveNearbySessions,
  resolveSettings,
  resolveTelemetry,
  settingsFileSourceSchema,
  settingsFileStateSchema,
  telemetrySourceSchema,
} from "./src/settings.js";
export { project } from "./src/operations/project.js";
export { column } from "./src/operations/column.js";
export { task } from "./src/operations/task.js";
export { activity } from "./src/operations/activity.js";
export { comment } from "./src/operations/comment.js";
export { relation } from "./src/operations/relation.js";
export { label } from "./src/operations/label.js";
export { backup } from "./src/operations/backup.js";
export { migrate } from "./src/operations/migrate.js";
export { reindex } from "./src/operations/reindex.js";
export { TextEditMatchError, matchClaimHolder } from "./src/operations/shared.js";
export { MigrationRefusedError } from "./src/migrations/migrate.js";
export { RestoreRefusedError } from "./src/migrations/restore.js";
export { assertWritable, configureDatabase, readSnapshot } from "./src/db.js";
export { ReadOnlyDatabaseError, UnmarkedDatabaseError } from "./src/migrations/open-policy.js";
export { AutomaticUpgradePausedError } from "./src/migrations/pause.js";
export { getFailedUpgradeBackupPath } from "./src/migrations/upgrade.js";
export {
  getBackupStorage,
  getConfiguredStorage,
  getProcessSettings,
  getStorage,
  storageSourceSchema,
} from "./src/storage.js";
export { TELEMETRY_FOLDER_NAME } from "./src/constant.js";
export { createOutputFileName, readOutputFileName } from "./src/output-file-name.js";
export { databaseStateSchema, readSchemaVersionWithoutWaiting } from "./src/migrations/classify.js";
export { info, infoDatabaseStateSchema } from "./src/operations/info.js";
export { doctor, doctorCheckIdSchema, doctorStatusSchema } from "./src/operations/doctor.js";
export {
  CoreError,
  DatabaseChangeAppliedError,
  InputValidationError,
  isMissingFileError,
} from "./src/errors.js";
export { SqliteError, isSqliteErrorCode, isSqliteErrorFamily } from "./src/sqlite/database.js";
export {
  MAX_LIST_LIMIT,
  listLimitSchema,
  listLimitMessage,
  listLimitPattern,
} from "./src/schemas/integer.js";
