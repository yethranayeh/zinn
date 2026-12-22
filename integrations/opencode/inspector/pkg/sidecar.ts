import type { SessionKey } from "./rpc.ts";

import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

export type SidecarSource = "pinned" | "claim" | "tool" | "explicit" | "title" | "prompt";
export type ObservedSource = Exclude<SidecarSource, "pinned">;

export type SidecarEntry = {
  key: string;
  source: SidecarSource;
  sources: Array<ObservedSource>;
  pinned: boolean;
  first_at: string;
  last_at: string;
  hits: number;
};

export type SidecarCurrent = {
  key: string;
  source: SidecarSource;
  pinned: boolean;
  at: string;
};

export type SessionSidecar = {
  v: 1;
  session_id: string;
  updated_at: string;
  current: SidecarCurrent | null;
  touched: Array<SidecarEntry>;
};

export type Observation = {
  key: string;
  source: ObservedSource;
  at: string;
};

export type BoardTask = {
  column: string;
  status: string;
  columnCategory: string | null;
};

export type Board = ReadonlyMap<string, BoardTask>;

export type ClaimFacts = {
  state: "live" | "expired";
  sessionId: string | null;
  threadId: string | null;
  renewedAt: number | null;
  expiresAt: number | null;
};

export const SIDECAR_LIMIT = 64;

/** Stronger sources have a higher rank. */
export const SOURCE_RANK: Record<SidecarSource, number> = {
  prompt: 1,
  title: 2,
  explicit: 3,
  tool: 4,
  claim: 5,
  pinned: 6,
};

const KEY_SHAPE = /^[A-Z][A-Z0-9]{0,15}-[0-9]{1,6}$/i;
const PROSE_KEY = /(?<![A-Za-z0-9_-])([A-Z][A-Z0-9]{0,15}-[0-9]{1,6})(?![A-Za-z0-9])/g;
const EXPLICIT_KEY = /::\s*([A-Z][A-Z0-9]{0,15}-[0-9]{1,6})\b/gi;
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const WRAPPERS = new Set(["command", "exec", "time", "nice", "nohup", "env"]);

export function keyShape(value: string): boolean {
  return KEY_SHAPE.test(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isObservedSource(value: string): value is ObservedSource {
  return value !== "pinned" && Object.hasOwn(SOURCE_RANK, value);
}

function isSidecarSource(value: string): value is SidecarSource {
  return Object.hasOwn(SOURCE_RANK, value);
}

/** Removes code fences, block quotes, inline code, quoted spans and checkpoint sections. */
export function stripScanNoise(text: string): string {
  const lines: Array<string> = [];
  let fence: string | null = null;
  let checkpointHeading = 0;
  let checkpointPlain = false;

  for (const raw of text.split(/\r?\n/)) {
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(raw);
    if (fence !== null) {
      if (
        fenceMatch !== null &&
        fenceMatch[1]![0] === fence[0] &&
        fenceMatch[1]!.length >= fence.length
      ) {
        fence = null;
      }
      continue;
    }
    if (fenceMatch !== null) {
      fence = fenceMatch[1]!;
      continue;
    }

    const heading = /^\s{0,6}(#{1,6})\s+(.+)$/.exec(raw);
    if (checkpointHeading > 0) {
      if (heading !== null && heading[1]!.length <= checkpointHeading) {
        checkpointHeading = 0;
      } else {
        continue;
      }
    }
    if (checkpointPlain) {
      if (raw.trim() === "") {
        checkpointPlain = false;
      }
      continue;
    }
    if (/^\s{0,3}>/.test(raw)) {
      continue;
    }
    if (heading !== null && /checkpoint/i.test(heading[2]!)) {
      checkpointHeading = heading[1]!.length;
      continue;
    }
    if (/\bcheckpoint\b/i.test(raw)) {
      checkpointPlain = true;
      continue;
    }

    lines.push(raw.replace(/`[^`\n]*`/g, " ").replace(/"[^"\n]*"/g, " "));
  }

  return lines.join("\n");
}

/** `::KEY` mentions, upper-cased, first occurrence order. */
export function explicitKeys(text: string): Array<string> {
  const keys: Array<string> = [];
  for (const match of stripScanNoise(text).matchAll(EXPLICIT_KEY)) {
    const key = match[1]!.toUpperCase();
    if (!keys.includes(key)) {
      keys.push(key);
    }
  }
  return keys;
}

/** Upper-case key-shaped tokens in prose, first occurrence order. */
export function proseKeys(text: string): Array<string> {
  const keys: Array<string> = [];
  for (const match of stripScanNoise(text).matchAll(PROSE_KEY)) {
    if (!keys.includes(match[1]!)) {
      keys.push(match[1]!);
    }
  }
  return keys;
}

function splitSegments(command: string): Array<Array<string>> {
  const segments: Array<Array<string>> = [];
  let words: Array<string> = [];
  let word = "";
  let inWord = false;

  const endWord = (): void => {
    if (inWord) {
      words.push(word);
    }
    word = "";
    inWord = false;
  };
  const endSegment = (): void => {
    endWord();
    if (words.length > 0) {
      segments.push(words);
    }
    words = [];
  };

  let index = 0;
  while (index < command.length) {
    const char = command[index]!;

    if (char === "\\" && index + 1 < command.length) {
      if (command[index + 1] === "\n") {
        index += 2;
        continue;
      }
      word += command[index + 1];
      inWord = true;
      index += 2;
      continue;
    }

    if (char === "'") {
      const end = command.indexOf("'", index + 1);
      const stop = end === -1 ? command.length : end;
      word += command.slice(index + 1, stop);
      inWord = true;
      index = stop + 1;
      continue;
    }

    if (char === '"') {
      index += 1;
      while (index < command.length && command[index] !== '"') {
        if (
          command[index] === "\\" &&
          index + 1 < command.length &&
          '"\\$`\n'.includes(command[index + 1]!)
        ) {
          word += command[index + 1];
          index += 2;
          continue;
        }
        word += command[index];
        index += 1;
      }
      index += 1;
      inWord = true;
      continue;
    }

    if (char === "#" && !inWord) {
      while (index < command.length && command[index] !== "\n") {
        index += 1;
      }
      continue;
    }

    if (char === "$" && command[index + 1] === "(") {
      endSegment();
      index += 2;
      continue;
    }

    if (";&|()`".includes(char)) {
      endSegment();
      index += 1;
      continue;
    }

    if (char === "\n") {
      endSegment();
      index += 1;
      continue;
    }

    if (char === " " || char === "\t" || char === "\r") {
      endWord();
      index += 1;
      continue;
    }

    word += char;
    inWord = true;
    index += 1;
  }

  endSegment();
  return segments;
}

function zinnHead(word: string): boolean {
  const cut = Math.max(word.lastIndexOf("/"), word.lastIndexOf("\\"));
  const name = (cut === -1 ? word : word.slice(cut + 1)).toLowerCase();
  return name === "zinn" || name === "zinn.exe";
}

/** The argv after the command word for every simple `zinn` invocation in a shell command. */
export function zinnInvocations(command: string): Array<Array<string>> {
  const invocations: Array<Array<string>> = [];

  for (const segment of splitSegments(command)) {
    let index = 0;
    while (index < segment.length) {
      const word = segment[index]!;
      if (ASSIGNMENT.test(word) || WRAPPERS.has(word)) {
        index += 1;
        continue;
      }
      break;
    }

    const head = segment[index];
    if (head !== undefined && zinnHead(head)) {
      invocations.push(segment.slice(index + 1));
    }
  }

  return invocations;
}

function argvKey(token: string): string | null {
  const bare = token.includes("#") ? token.slice(0, token.indexOf("#")) : token;
  if (!keyShape(bare)) {
    return null;
  }
  return bare.toUpperCase();
}

/** Task keys observed in a tool call, from `zinn_task` or from its shell command. */
export function toolObservations(
  tool: string,
  input: unknown,
): Array<{ key: string; source: "tool" }> {
  const observations: Array<{ key: string; source: "tool" }> = [];
  const seen = new Set<string>();

  const add = (key: string): void => {
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    observations.push({ key, source: "tool" });
  };

  if (tool === "zinn_task") {
    const key = isRecord(input) ? input["key"] : undefined;
    if (typeof key === "string" && keyShape(key)) {
      add(key.toUpperCase());
    }
    return observations;
  }

  const command = isRecord(input) ? input["command"] : undefined;
  if (typeof command !== "string") {
    return observations;
  }

  for (const argv of zinnInvocations(command)) {
    for (const token of argv) {
      const key = argvKey(token);
      if (key !== null) {
        add(key);
      }
    }
  }

  return observations;
}

/** A live, unexpired claim whose session, or failing that thread, belongs to the family. */
export function claimHeldBy(
  claim: ClaimFacts | null,
  family: ReadonlySet<string>,
  now: number,
): boolean {
  if (claim === null || claim.state !== "live") {
    return false;
  }
  if (claim.expiresAt !== null && claim.expiresAt <= now) {
    return false;
  }
  if (claim.sessionId !== null) {
    return family.has(claim.sessionId);
  }
  if (claim.threadId !== null) {
    return family.has(claim.threadId);
  }
  return false;
}

export function isActiveBoardTask(task: BoardTask): boolean {
  const values = [task.status, task.column, task.columnCategory];
  for (const value of values) {
    if (value === null) {
      continue;
    }
    const normalized = value.toLowerCase();
    if (normalized === "done" || normalized === "archived") {
      return false;
    }
  }
  return true;
}

/** Pinned wins, then the strongest recorded source, then the stored source. */
export function bestSource(
  entry: Pick<SidecarEntry, "pinned" | "sources" | "source">,
): SidecarSource {
  if (entry.pinned) {
    return "pinned";
  }

  let best: SidecarSource | null = null;
  for (const source of entry.sources) {
    if (best === null || SOURCE_RANK[source] > SOURCE_RANK[best]) {
      best = source;
    }
  }

  if (best !== null) {
    return best;
  }
  if (entry.source === "pinned") {
    return "prompt";
  }
  return entry.source;
}

function compareNewest(a: SidecarEntry, b: SidecarEntry): number {
  if (a.last_at !== b.last_at) {
    return a.last_at < b.last_at ? 1 : -1;
  }
  if (a.key === b.key) {
    return 0;
  }
  return a.key < b.key ? -1 : 1;
}

function liveOnBoard(key: string, board: Board): boolean {
  const task = board.get(key);
  return task !== undefined && isActiveBoardTask(task);
}

function foldObservations(
  observations: ReadonlyArray<Observation>,
  board: Board | null,
): Array<Observation> {
  const folded = new Map<string, Observation>();

  for (const observation of observations) {
    const key = observation.key.toUpperCase();
    if (!keyShape(key)) {
      continue;
    }

    const source = observation.source as SidecarSource;
    if (source !== "pinned" && board !== null && !liveOnBoard(key, board)) {
      continue;
    }

    const normalized: Observation = { key, source: observation.source, at: observation.at };
    const previous = folded.get(key);
    if (previous === undefined) {
      folded.set(key, normalized);
      continue;
    }

    const previousRank = SOURCE_RANK[previous.source as SidecarSource];
    if (SOURCE_RANK[source] > previousRank) {
      folded.set(key, normalized);
      continue;
    }
    if (SOURCE_RANK[source] === previousRank && observation.at > previous.at) {
      folded.set(key, normalized);
    }
  }

  return [...folded.values()];
}

function recomputeCurrent(sidecar: SessionSidecar): void {
  let best: SidecarEntry | null = null;

  for (const entry of sidecar.touched) {
    if (best === null) {
      best = entry;
      continue;
    }

    const rank = SOURCE_RANK[bestSource(entry)] - SOURCE_RANK[bestSource(best)];
    if (rank > 0) {
      best = entry;
      continue;
    }
    if (rank === 0) {
      if (entry.last_at > best.last_at) {
        best = entry;
        continue;
      }
      if (entry.last_at === best.last_at && entry.key < best.key) {
        best = entry;
      }
    }
  }

  sidecar.current =
    best === null
      ? null
      : {
          key: best.key,
          source: bestSource(best),
          pinned: best.pinned,
          at: best.last_at,
        };
}

export function emptySidecar(sessionID: string): SessionSidecar {
  return { v: 1, session_id: sessionID, updated_at: "", current: null, touched: [] };
}

/**
 * Removes the claim source from entries whose task is not held by a live claim.
 * A null key set means the board could not answer, so no entry is judged.
 */
export function withoutStaleClaims(
  sidecar: SessionSidecar | null,
  liveClaimKeys: ReadonlySet<string> | null,
): SessionSidecar | null {
  if (sidecar === null) {
    return null;
  }

  const copy: SessionSidecar = {
    v: 1,
    session_id: sidecar.session_id,
    updated_at: sidecar.updated_at,
    current: sidecar.current === null ? null : { ...sidecar.current },
    touched: sidecar.touched.map((entry) => ({ ...entry, sources: [...entry.sources] })),
  };

  if (liveClaimKeys !== null) {
    const kept: Array<SidecarEntry> = [];
    for (const entry of copy.touched) {
      if (liveClaimKeys.has(entry.key)) {
        kept.push(entry);
        continue;
      }

      entry.sources = entry.sources.filter((source) => source !== "claim");
      entry.source = bestSource(entry);
      if (!entry.pinned && entry.sources.length === 0) {
        continue;
      }
      kept.push(entry);
    }
    copy.touched = kept;
  }

  recomputeCurrent(copy);
  return copy;
}

/** Keeps every pinned entry and the newest non-pinned entries within the limit. */
function limitTouched(sidecar: SessionSidecar): void {
  if (sidecar.touched.length <= SIDECAR_LIMIT) {
    return;
  }

  const pinned = sidecar.touched.filter((entry) => entry.pinned);
  const recent = sidecar.touched
    .filter((entry) => !entry.pinned)
    .sort(compareNewest)
    .slice(0, Math.max(0, SIDECAR_LIMIT - pinned.length));
  sidecar.touched = [...pinned, ...recent];
}

export function mergeSidecar(
  prev: SessionSidecar | null,
  sessionID: string,
  observations: ReadonlyArray<Observation>,
  board: Board | null,
  now: string,
): SessionSidecar {
  const sidecar: SessionSidecar =
    prev === null
      ? emptySidecar(sessionID)
      : {
          v: 1,
          session_id: sessionID,
          updated_at: prev.updated_at,
          current: prev.current === null ? null : { ...prev.current },
          touched: prev.touched.map((entry) => ({ ...entry, sources: [...entry.sources] })),
        };
  sidecar.session_id = sessionID;

  sidecar.touched = sidecar.touched.filter(
    (entry) => entry.pinned || board === null || liveOnBoard(entry.key, board),
  );
  for (const entry of sidecar.touched) {
    entry.source = bestSource(entry);
  }

  for (const observation of foldObservations(observations, board)) {
    const source = observation.source as SidecarSource;
    let entry = sidecar.touched.find((candidate) => candidate.key === observation.key);
    if (entry === undefined) {
      entry = {
        key: observation.key,
        source,
        sources: [],
        pinned: false,
        first_at: observation.at,
        last_at: observation.at,
        hits: 0,
      };
      sidecar.touched.push(entry);
    }

    if (source === "pinned") {
      entry.pinned = true;
    } else if (!entry.sources.includes(source)) {
      entry.sources.push(source);
    }

    if (observation.at > entry.last_at) {
      entry.last_at = observation.at;
    }
    entry.hits += 1;
    entry.source = bestSource(entry);
  }

  limitTouched(sidecar);
  sidecar.touched.sort(compareNewest);
  sidecar.updated_at = now;
  recomputeCurrent(sidecar);
  return sidecar;
}

/**
 * Sets an explicit pin on a key without consulting the board.
 * A pin creates its entry even when the board does not hold the key.
 */
export function setSidecarPin(
  sidecar: SessionSidecar | null,
  sessionID: string,
  key: string,
  pinned: boolean,
  at: string,
): SessionSidecar {
  const next: SessionSidecar =
    sidecar === null
      ? emptySidecar(sessionID)
      : {
          v: 1,
          session_id: sidecar.session_id,
          updated_at: sidecar.updated_at,
          current: sidecar.current === null ? null : { ...sidecar.current },
          touched: sidecar.touched.map((entry) => ({ ...entry, sources: [...entry.sources] })),
        };
  next.session_id = sessionID;

  const upper = key.toUpperCase();
  if (!keyShape(upper)) {
    return next;
  }

  const entry = next.touched.find((candidate) => candidate.key === upper);
  if (pinned) {
    if (entry === undefined) {
      next.touched.push({
        key: upper,
        source: "pinned",
        sources: [],
        pinned: true,
        first_at: at,
        last_at: at,
        hits: 0,
      });
    } else {
      entry.pinned = true;
      entry.source = bestSource(entry);
    }
  } else {
    if (entry === undefined) {
      return next;
    }
    entry.pinned = false;
    entry.source = bestSource(entry);
    if (entry.sources.length === 0) {
      next.touched = next.touched.filter((candidate) => candidate !== entry);
    }
  }

  limitTouched(next);
  next.touched.sort(compareNewest);
  next.updated_at = at;
  recomputeCurrent(next);
  return next;
}

export function parseSidecar(raw: string, sessionID: string): SessionSidecar | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || parsed["v"] !== 1 || !Array.isArray(parsed["touched"])) {
      return null;
    }

    const touched: Array<SidecarEntry> = [];
    for (const item of parsed["touched"]) {
      if (!isRecord(item) || typeof item["key"] !== "string") {
        continue;
      }

      const key = item["key"].toUpperCase();
      if (!keyShape(key)) {
        continue;
      }

      const sources: Array<ObservedSource> = [];
      if (Array.isArray(item["sources"])) {
        for (const source of item["sources"]) {
          if (typeof source === "string" && isObservedSource(source) && !sources.includes(source)) {
            sources.push(source);
          }
        }
      }

      const storedSource = item["source"];
      const source: SidecarSource =
        typeof storedSource === "string" && isSidecarSource(storedSource) ? storedSource : "prompt";

      touched.push({
        key,
        source,
        sources,
        pinned: item["pinned"] === true,
        first_at: typeof item["first_at"] === "string" ? item["first_at"] : "",
        last_at: typeof item["last_at"] === "string" ? item["last_at"] : "",
        hits: typeof item["hits"] === "number" && Number.isFinite(item["hits"]) ? item["hits"] : 0,
      });
    }

    const sidecar: SessionSidecar = {
      v: 1,
      session_id: sessionID,
      updated_at: typeof parsed["updated_at"] === "string" ? parsed["updated_at"] : "",
      current: null,
      touched,
    };
    for (const entry of sidecar.touched) {
      entry.source = bestSource(entry);
    }
    recomputeCurrent(sidecar);
    return sidecar;
  } catch {
    return null;
  }
}

export function serializeSidecar(sidecar: SessionSidecar): string {
  return `${JSON.stringify(sidecar, null, 2)}\n`;
}

export function sidecarFileName(sessionID: string): string {
  const safe = sessionID.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 120);
  return `${safe === "" ? "nosession" : safe}.json`;
}

export function defaultSessionDirectory(
  env: Record<string, string | undefined> = process.env,
  home: string = homedir(),
): string {
  const sessionOverride = (env["ZINN_SESSION_DIR"] ?? "").trim();
  if (sessionOverride !== "") {
    return sessionOverride;
  }
  const configured = (env["ZINN_DIR"] ?? "").trim();
  if (configured !== "") {
    return join(configured, "sessions");
  }
  return join(home, ".zinn", "sessions");
}

export function readSidecarFile(path: string): SessionSidecar | null {
  try {
    if (!existsSync(path)) {
      return null;
    }

    const raw = readFileSync(path, "utf8");
    const parsed: unknown = JSON.parse(raw);
    const sessionID =
      isRecord(parsed) && typeof parsed["session_id"] === "string"
        ? parsed["session_id"]
        : basename(path, ".json");
    return parseSidecar(raw, sessionID);
  } catch {
    return null;
  }
}

/** Touched task keys and the current key for one session. */
export type SessionKeyView = { touched: Array<SessionKey>; current: SessionKey | null };

export function sessionKeysOf(sidecar: SessionSidecar | null): SessionKeyView {
  if (sidecar === null) {
    return { touched: [], current: null };
  }

  const touched = sidecar.touched.map((entry) => ({
    key: entry.key,
    source: entry.source,
    pinned: entry.pinned,
    at: entry.last_at,
  }));

  const current =
    sidecar.current === null
      ? null
      : {
          key: sidecar.current.key,
          source: sidecar.current.source,
          pinned: sidecar.current.pinned,
          at: sidecar.current.at,
        };

  return { touched, current };
}

/** The session's touched task keys and its current key from its sidecar. */
export function readSessionKeys(
  sessionID: string,
  sessionDir = defaultSessionDirectory(),
): SessionKeyView {
  return sessionKeysOf(readSidecarFile(join(sessionDir, sidecarFileName(sessionID))));
}

export function writeSidecarFile(path: string, sidecar: SessionSidecar): void {
  const data = serializeSidecar(sidecar);
  mkdirSync(dirname(path), { recursive: true });

  const temporary = `${path}.tmp-${process.pid}`;
  writeFileSync(temporary, data);

  try {
    renameSync(temporary, path);
  } catch {
    try {
      writeFileSync(path, data);
    } finally {
      try {
        unlinkSync(temporary);
      } catch {
        // The temporary file is already gone.
      }
    }
  }
}
