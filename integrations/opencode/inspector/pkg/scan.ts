import type { Ctx, Excerpt, Mention, Scan, TaskSummary } from "./types.ts";

import { asString, isRecord, log } from "./data.ts";
import { excerptAround } from "./rows.ts";

const KEY_SHAPE = /\b[A-Z][A-Z0-9]{0,9}-\d{1,6}\b/g;

export function prefixOf(key: string): string {
  const dash = key.indexOf("-");
  return dash === -1 ? key : key.slice(0, dash);
}
export const SCAN_LOG_EVERY = 50;
export let scanCount = 0;
export const ZINN_INVOCATION =
  /(?:^|[\s;&|("'`])(?:[^\s;&|("'`]*\/)?zinn(?:\.exe)?(?=$|[\s;&|)"'`])/;
export type CachedMessage = {
  tokens: Array<string>;
  textParts: number;
  streamingParts: number;
  plan: Array<{
    content?: unknown;
  }> | null;
  zinnCommands: number;
};
export type ScanCache = {
  byID: Map<string, CachedMessage>;
  computes: number;
};
export type ScanMessage = {
  readonly id?: unknown;
  readonly type: string;
  readonly text?: unknown;
  readonly time?: {
    readonly completed?: unknown;
  };
  readonly content?: ReadonlyArray<unknown>;
};
export function isCacheableMessage(message: ScanMessage): boolean {
  if (message.type === "user") {
    return true;
  }
  return message.type === "assistant" && message.time?.completed !== undefined;
}
export function extractMessage(message: ScanMessage): CachedMessage {
  const tokens: Array<string> = [];
  let textParts = 0;
  let streamingParts = 0;
  let plan: Array<{
    content?: unknown;
  }> | null = null;
  let zinnCommands = 0;

  const take = (text: unknown) => {
    if (typeof text !== "string") {
      return;
    }
    KEY_SHAPE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = KEY_SHAPE.exec(text)) !== null) {
      tokens.push(match[0]);
    }
  };

  if (message.type === "user") {
    textParts += 1;
    take(message.text);
    return { tokens, textParts, streamingParts, plan, zinnCommands };
  }

  if (message.type !== "assistant") {
    return { tokens, textParts, streamingParts, plan, zinnCommands };
  }

  const streaming = message.time?.completed === undefined;
  for (const raw of message.content ?? []) {
    if (!isRecord(raw)) {
      continue;
    }

    if (raw["type"] === "text") {
      textParts += 1;
      if (streaming) {
        streamingParts += 1;
        continue;
      }
      take(raw["text"]);
      continue;
    }

    if (raw["type"] !== "tool") {
      continue;
    }
    const state = isRecord(raw["state"]) ? raw["state"] : undefined;
    const input = isRecord(state?.["input"]) ? state["input"] : undefined;
    const command = input?.["command"];

    if (typeof command === "string" && ZINN_INVOCATION.test(command)) {
      zinnCommands += 1;
    }

    // Code Mode records the program's calls in the execute part's metadata.
    const toolCalls = isRecord(state?.["metadata"]) ? state["metadata"]["toolCalls"] : undefined;
    if (Array.isArray(toolCalls)) {
      for (const call of toolCalls) {
        const callInput = isRecord(call) && isRecord(call["input"]) ? call["input"] : undefined;
        const callCommand = callInput?.["command"];
        if (typeof callCommand === "string" && ZINN_INVOCATION.test(callCommand)) {
          zinnCommands += 1;
        }
      }
    }

    const toolName = raw["name"] ?? raw["tool"];
    if (
      toolName === "todowrite" &&
      state?.["status"] === "completed" &&
      Array.isArray(input?.["todos"])
    ) {
      plan = input!["todos"] as Array<{
        content?: unknown;
      }>;
    }
  }
  return { tokens, textParts, streamingParts, plan, zinnCommands };
}
export function scanSession(
  ctx: Ctx,
  sessionID: string,
  map: Map<string, TaskSummary>,
  cache?: ScanCache,
  deletedKeys?: ReadonlySet<string>,
  projectKeys?: ReadonlySet<string>,
): Scan {
  const started = Date.now();
  const order: Array<string> = [];
  const counts = new Map<string, number>();
  const lastSeen = new Map<string, number>();
  const prefixes = new Set<string>();
  let textParts = 0;
  let streamingParts = 0;
  let zinnCommands = 0;
  let seq = 0;
  let plan: Array<{
    content?: unknown;
  }> = [];

  for (const existing of map.keys()) {
    prefixes.add(prefixOf(existing));
  }
  for (const project of projectKeys ?? []) {
    prefixes.add(project.toUpperCase());
  }

  const collect = (text: string) => {
    KEY_SHAPE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = KEY_SHAPE.exec(text)) !== null) {
      const token = match[0];
      if (!counts.has(token)) {
        order.push(token);
      }
      counts.set(token, (counts.get(token) ?? 0) + 1);
      lastSeen.set(token, seq++);
    }
  };
  const messages = ctx.data.session.message.list(sessionID);
  scanCount += 1;
  const sampled = scanCount === 1 || scanCount % SCAN_LOG_EVERY === 0;
  const facts: Array<CachedMessage> = [];
  const ids: Array<string> = [];
  let computes = 0;

  for (const message of messages) {
    const view = message as unknown as ScanMessage;
    const id = asString(view.id);
    if (id !== undefined) {
      ids.push(id);
    }

    const hit = id !== undefined && cache !== undefined ? cache.byID.get(id) : undefined;
    if (hit !== undefined) {
      facts.push(hit);
      continue;
    }

    const extracted = extractMessage(view);
    computes += 1;
    if (id !== undefined && cache !== undefined && isCacheableMessage(view)) {
      cache.byID.set(id, extracted);
    }
    facts.push(extracted);
  }

  for (const factsOfMessage of facts) {
    for (const token of factsOfMessage.tokens) {
      if (!counts.has(token)) {
        order.push(token);
      }
      counts.set(token, (counts.get(token) ?? 0) + 1);
      lastSeen.set(token, seq++);
    }
    textParts += factsOfMessage.textParts;
    streamingParts += factsOfMessage.streamingParts;
    zinnCommands += factsOfMessage.zinnCommands;
    if (factsOfMessage.plan !== null) {
      plan = factsOfMessage.plan;
    }
  }

  if (cache !== undefined) {
    const live = new Set(ids);
    for (const key of cache.byID.keys()) {
      if (!live.has(key)) {
        cache.byID.delete(key);
      }
    }
    cache.computes += computes;
  }

  if (sampled) {
    log(ctx, "scan input", {
      session: sessionID,
      messages: messages.length,
      computed: computes,
      cached: messages.length - computes,
      scan: scanCount,
    });
  }

  let planKeys = 0;
  for (const item of plan) {
    const content = item?.content;
    if (typeof content !== "string") {
      continue;
    }
    const before = order.length;
    collect(content);
    planKeys += order.length - before;
  }

  if (sampled) {
    log(ctx, "scan plan", {
      session: sessionID,
      items: plan.length,
      keys: planKeys,
      scan: scanCount,
    });
  }

  const byRecency = (keys: Array<string>): Array<string> =>
    [...keys].sort((a, b) => (lastSeen.get(b) ?? 0) - (lastSeen.get(a) ?? 0));
  const known: Array<Mention> = [];
  const unknown: Array<Mention> = [];
  const deleted: Array<Mention> = [];
  const isDeleted = (key: string) => deletedKeys?.has(key.toUpperCase()) === true;
  for (const key of byRecency(order)) {
    const mention = { key, count: counts.get(key) ?? 1 };
    if (map.has(key)) {
      known.push(mention);
    } else if (prefixes.has(prefixOf(key))) {
      if (isDeleted(key)) {
        deleted.push(mention);
      } else {
        unknown.push(mention);
      }
    }
  }

  return {
    known,
    unknown,
    deleted,
    tokens: order.length,
    textParts,
    streamingParts,
    zinnCommands,
    ms: Date.now() - started,
  };
}

export function newestIdleID(
  messages: ReadonlyArray<{
    id: string;
    type: string;
  }>,
): string | undefined {
  const last = messages[messages.length - 1];
  return last !== undefined && last.type === "idle" ? last.id : undefined;
}
export type TurnMessage = {
  readonly id: string;
  readonly type: string;
  readonly text?: unknown;
  readonly content?: ReadonlyArray<unknown>;
};
export type TurnEnd = {
  id: string;
  ranTool: boolean;
};
/** Whether the turn that `idleID` ends ran a tool. Only the messages after the previous idle belong to it. */
export function turnRanTool(messages: ReadonlyArray<TurnMessage>, idleID: string): boolean {
  let inTurn = false;

  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message === undefined) {
      continue;
    }

    if (message.type === "idle") {
      if (message.id === idleID) {
        inTurn = true;
        continue;
      }
      if (inTurn) {
        break;
      }
      continue;
    }

    if (!inTurn || message.type !== "assistant") {
      continue;
    }

    for (const part of message.content ?? []) {
      if (isRecord(part) && part["type"] === "tool") {
        return true;
      }
    }
  }

  return false;
}
/**
 * The turn that ended since `previousIdleID`, or undefined when no new idle message arrived.
 * A panel baseline passes the idle message it opened on, so mounting never reads as a turn.
 */
export function turnEnded(
  messages: ReadonlyArray<TurnMessage>,
  previousIdleID: string | undefined,
): TurnEnd | undefined {
  const id = newestIdleID(messages);
  if (id === undefined || id === previousIdleID) {
    return undefined;
  }
  return { id, ranTool: turnRanTool(messages, id) };
}

export function mentionCounts(mentions: ReadonlyArray<Mention>): ReadonlyMap<string, number> {
  return new Map(mentions.map((mention) => [mention.key, mention.count]));
}
/**
 * The last occurence of a key in the session in 1 line.
 * Cost is one scan of the tail starting from newest first,
 *  not of the whole conversation.
 * A key mentioned ten times still yields one row
 */
export function lastMentionExcerpt(ctx: Ctx, sessionID: string, key: string): Excerpt | undefined {
  const messages = ctx.data.session.message.list(sessionID) as unknown as Array<ScanMessage>;
  let seenPlan = false;

  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message === undefined) {
      continue;
    }

    if (message.type === "user" && typeof message.text === "string") {
      const excerpt = excerptAround(message.text, key);
      if (excerpt !== undefined) {
        return excerpt;
      }
    }
    if (message.type !== "assistant" || message.time?.completed === undefined) {
      continue;
    }

    const content = message.content ?? [];
    for (let j = content.length - 1; j >= 0; j--) {
      const raw = content[j];
      if (!isRecord(raw)) {
        continue;
      }

      if (raw["type"] === "text" && typeof raw["text"] === "string") {
        const excerpt = excerptAround(raw["text"], key);
        if (excerpt !== undefined) {
          return excerpt;
        }
        continue;
      }

      if (raw["type"] !== "tool") {
        continue;
      }
      const toolName = raw["name"] ?? raw["tool"];
      /**
       * `scanSession` counts keys only from the latest completed `todowrite` plan,
       *  so an older plan must not produce an excerpt the count does not include.
       */
      if (toolName !== "todowrite" || seenPlan) {
        continue;
      }
      const state = isRecord(raw["state"]) ? raw["state"] : undefined;
      if (state?.["status"] !== "completed") {
        continue;
      }
      const input = isRecord(state["input"]) ? state["input"] : undefined;
      const todos = input?.["todos"];
      if (!Array.isArray(todos)) {
        continue;
      }
      seenPlan = true;
      for (let k = todos.length - 1; k >= 0; k--) {
        const item = todos[k];
        if (!isRecord(item) || typeof item["content"] !== "string") {
          continue;
        }
        const excerpt = excerptAround(item["content"], key);
        if (excerpt !== undefined) {
          return excerpt;
        }
      }
    }
  }

  return undefined;
}
