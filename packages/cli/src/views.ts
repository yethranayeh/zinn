/** Task item naming the claim holder's recorded session or thread */
export const claimSessionItem = {
  role: "claimSession",
  rank: 3,
  label: "Holder's session",
} as const;

export const views = {
  version: "1.2",
  taskDetail: {
    sections: [
      {
        id: "task",
        rank: 0,
        items: [
          { role: "key", rank: 0 },
          { role: "status", rank: 0 },
          { role: "column", rank: 0 },
          { role: "priority", rank: 1 },
          { role: "title", rank: 0 },
          { role: "due", rank: 2 },
          { role: "claim", rank: 1 },
          claimSessionItem,
          { role: "labels", rank: 1 },
        ],
      },
      { id: "description", rank: 1, heading: "Description", short: "firstParagraph" },
      { id: "relations", rank: 1, heading: "Relations", short: "keys" },
      { id: "comments", rank: 2, heading: "Comments", short: "countAndLatest" },
      { id: "history", rank: 3, heading: "History", onRequest: true },
      {
        id: "times",
        rank: 3,
        items: [
          { role: "createdAt", rank: 3, label: "Task created at" },
          { role: "updatedAt", rank: 3, label: "Task updated at" },
        ],
      },
    ],
  },
  taskRow: {
    items: [
      { role: "key", rank: 0 },
      { role: "status", rank: 0 },
      { role: "column", rank: 1 },
      { role: "priority", rank: 1 },
      { role: "title", rank: 0 },
      { role: "due", rank: 2 },
      { role: "claim", rank: 1 },
      { role: "labels", rank: 2 },
    ],
  },
  words: {
    relations: {
      dependency: { outgoing: "Depends on", incoming: "Depended on by" },
      subtask: { outgoing: "Parent", incoming: "Subtask" },
      duplicate: { outgoing: "Duplicate of", incoming: "Duplicated by" },
      related: "Related to",
    },
    priorities: {
      urgent: { word: "Urgent", initial: "U" },
      high: { word: "High", initial: "H" },
      medium: { word: "Medium", initial: "M" },
      low: { word: "Low", initial: "L" },
    },
  },
  glyphs: {
    claimHolder: {
      thisSession: { glyph: "◆", words: "this session" },
      otherHolder: { glyph: "◇", words: "another holder" },
      unknownOwnership: { glyph: "?", words: "Claimed" },
    },
  },
} as const;
