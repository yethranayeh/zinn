/** Whether a session is a main session, a subagent, or not yet known. */
export type ActivityScope = "main" | "subagent" | "unknown";

/** A main session has no parent ID. A non-empty parent ID marks a subagent. */
export const sessionActivityScope = (
  info: { parentID?: unknown } | null | undefined,
): ActivityScope => {
  if (info === null || info === undefined) {
    return "unknown";
  }
  const parentID = info.parentID;
  if (parentID === undefined || parentID === null || parentID === "") {
    return "main";
  }
  if (typeof parentID === "string") {
    return "subagent";
  }
  return "unknown";
};
