import type { Board, BoardTask, ClaimFacts, Observation, SidecarEntry } from "./sidecar.ts";

import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  SIDECAR_LIMIT,
  SOURCE_RANK,
  bestSource,
  claimHeldBy,
  defaultSessionDirectory,
  emptySidecar,
  explicitKeys,
  isActiveBoardTask,
  keyShape,
  mergeSidecar,
  parseSidecar,
  proseKeys,
  readSessionKeys,
  readSidecarFile,
  serializeSidecar,
  setSidecarPin,
  sidecarFileName,
  stripScanNoise,
  toolObservations,
  withoutStaleClaims,
  writeSidecarFile,
  zinnInvocations,
} from "./sidecar.ts";

const T0 = "2026-10-28T08:00:00.000Z";
const T1 = "2026-10-28T08:01:00.000Z";
const T2 = "2026-10-28T08:02:00.000Z";
const T5 = "2026-10-28T08:05:00.000Z";
const T9 = "2026-10-28T08:09:00.000Z";

function boardTask(
  column = "Todo",
  status = "Active",
  columnCategory: string | null = "todo",
): BoardTask {
  return { column, status, columnCategory };
}

function observation(key: string, source: Observation["source"], at = T1): Observation {
  return { key, source, at };
}

function entryOf(overrides: Partial<SidecarEntry> = {}): SidecarEntry {
  return {
    key: "A-1",
    source: "tool",
    sources: ["tool"],
    pinned: false,
    first_at: T0,
    last_at: T0,
    hits: 1,
    ...overrides,
  };
}

describe("keyShape", () => {
  test("accepts a letter prefix, a dash and up to six digits", () => {
    expect(keyShape("ZOCD-26")).toBe(true);
    expect(keyShape("zocd-26")).toBe(true);
    expect(keyShape("A-1")).toBe(true);
    expect(keyShape("ABCDEFGHIJKLMNOP-123456")).toBe(true);
    expect(keyShape("X-1234567")).toBe(false);
    expect(keyShape("ABCDEFGHIJKLMNOPQ-1")).toBe(false);
    expect(keyShape("9X-1")).toBe(false);
    expect(keyShape("A-1x")).toBe(false);
    expect(keyShape("A_1-1")).toBe(false);
  });
});

describe("stripScanNoise", () => {
  test("removes fences, quotes, inline code and checkpoint sections", () => {
    const text = [
      "Working on ZOC-1 today.",
      "```ts",
      'const key = "ZOC-2";',
      "```",
      "~~~",
      "ZOC-3",
      "~~~",
      "> ZOC-4 in a quote",
      "Inline `ZOC-5` mention.",
      'Quoted "ZOC-6" mention.',
      "## Checkpoint",
      "ZOC-7",
      "### Detail",
      "ZOC-8",
      "# Next section",
      "ZOC-9",
      "A plain line mentions checkpoint ZOC-10",
      "ZOC-11",
      "",
      "ZOC-12 survives.",
    ].join("\n");

    const clean = stripScanNoise(text);
    expect(clean).toContain("ZOC-1");
    expect(clean).toContain("ZOC-9");
    expect(clean).toContain("ZOC-12");
    for (const key of [
      "ZOC-2",
      "ZOC-3",
      "ZOC-4",
      "ZOC-5",
      "ZOC-6",
      "ZOC-7",
      "ZOC-8",
      "ZOC-10",
      "ZOC-11",
    ]) {
      expect(clean).not.toContain(key);
    }
  });

  test("joins the remaining lines with newlines", () => {
    expect(stripScanNoise("one\ntwo")).toBe("one\ntwo");
  });
});

describe("prompt scanning", () => {
  test("explicit keys are case-insensitive and ignore noise regions", () => {
    const text = [
      "Start ::zocd-26 and ::ZOCD-27.",
      "Repeat ::ZOCD-26.",
      "Inline `::ZOCD-28` is noise.",
      'Quoted "::ZOCD-29" is noise.',
    ].join("\n");

    expect(explicitKeys(text)).toEqual(["ZOCD-26", "ZOCD-27"]);
  });

  test("prose keys are upper-case only and boundary aware", () => {
    const text = [
      "Keys ABC-1 and abc-2 and X-3.",
      "Prefix _Y-4 attached.",
      "Suffix Z-5extra attached.",
      'Code `NO-1` and quote "NO-2".',
      "Also Q-7.",
    ].join("\n");

    expect(proseKeys(text)).toEqual(["ABC-1", "X-3", "Q-7"]);
  });
});

describe("zinnInvocations", () => {
  test("finds a plain invocation and stops at the pipe", () => {
    expect(zinnInvocations("zinn task view ZOCD-26 --json | jq -r .description")).toEqual([
      ["task", "view", "ZOCD-26", "--json"],
    ]);
  });

  test("skips assignments and handles compound commands", () => {
    expect(
      zinnInvocations('cd /x && ZINN_DIR=/tmp/z zinn task move A-1 A-2 "In Progress"; echo done'),
    ).toEqual([["task", "move", "A-1", "A-2", "In Progress"]]);
  });

  test("recognises an absolute path and a Windows executable", () => {
    expect(zinnInvocations("/home/u/.bun/bin/zinn --version")).toEqual([["--version"]]);
    expect(zinnInvocations('"C:\\Tools\\zinn.exe" task view ZOCD-6')).toEqual([
      ["task", "view", "ZOCD-6"],
    ]);
    expect(zinnInvocations("zinn.exe task view ZOCD-7")).toEqual([["task", "view", "ZOCD-7"]]);
  });

  test("skips wrapper words", () => {
    expect(zinnInvocations("env A=1 zinn task list ZOC --json")).toEqual([
      ["task", "list", "ZOC", "--json"],
    ]);
    expect(zinnInvocations("nohup nice zinn task list")).toEqual([["task", "list"]]);
    expect(zinnInvocations("command zinn --version")).toEqual([["--version"]]);
  });

  test("finds command substitutions and backtick substitutions", () => {
    expect(zinnInvocations("x=$(zinn task view ZOCD-1 --json) && echo done")).toEqual([
      ["task", "view", "ZOCD-1", "--json"],
    ]);
    expect(zinnInvocations("value=`zinn task view ZOCD-2 --json`")).toEqual([
      ["task", "view", "ZOCD-2", "--json"],
    ]);
    expect(zinnInvocations("(zinn task list)")).toEqual([["task", "list"]]);
  });

  test("does not treat arguments or comments as invocations", () => {
    expect(zinnInvocations("echo zinn task view ZOCD-1")).toEqual([]);
    expect(zinnInvocations("grep -n zinn AGENTS.md")).toEqual([]);
    expect(zinnInvocations("bash -lc 'zinn task view ZOCD-9 --json'")).toEqual([]);
    expect(zinnInvocations("# zinn task view X-1\nls")).toEqual([]);
    expect(zinnInvocations("echo hi # zinn task view ZOCD-1\nzinn task list")).toEqual([
      ["task", "list"],
    ]);
  });

  test("keeps a comment key attached to its argument", () => {
    expect(zinnInvocations("zinn task view ZOCD-1#3")).toEqual([["task", "view", "ZOCD-1#3"]]);
  });
});

describe("toolObservations", () => {
  test("reads the key argument of zinn_task", () => {
    expect(toolObservations("zinn_task", { key: "zocd-26" })).toEqual([
      { key: "ZOCD-26", source: "tool" },
    ]);
    expect(toolObservations("zinn_task", { key: "not a key" })).toEqual([]);
    expect(toolObservations("zinn_task", {})).toEqual([]);
  });

  test("collects keys from every zinn invocation in a shell command", () => {
    expect(
      toolObservations("bash", {
        command: "zinn task view ZOCD-26 --json && zinn task comment create ZOCD-27#3 --text hi",
      }),
    ).toEqual([
      { key: "ZOCD-26", source: "tool" },
      { key: "ZOCD-27", source: "tool" },
    ]);
  });

  test("deduplicates and ignores prose or non-zinn commands", () => {
    expect(
      toolObservations("bash", {
        command: "zinn task view ZOCD-26 && zinn task view ZOCD-26",
      }),
    ).toEqual([{ key: "ZOCD-26", source: "tool" }]);
    expect(toolObservations("bash", { command: "bash -lc 'zinn task view ZOCD-9'" })).toEqual([]);
    expect(toolObservations("bash", { command: "grep -n zinn AGENTS.md" })).toEqual([]);
    expect(toolObservations("bash", {})).toEqual([]);
  });
});

describe("isActiveBoardTask", () => {
  test("rejects done and archived in any of the three fields", () => {
    expect(isActiveBoardTask(boardTask("Done", "Active"))).toBe(false);
    expect(isActiveBoardTask(boardTask("Todo", "Archived"))).toBe(false);
    expect(isActiveBoardTask(boardTask("Todo", "Active", "done"))).toBe(false);
    expect(isActiveBoardTask(boardTask("Todo", "Active", "archived"))).toBe(false);
    expect(isActiveBoardTask(boardTask("done", "active", null))).toBe(false);
    expect(isActiveBoardTask(boardTask("Review", "Active", null))).toBe(true);
  });
});

describe("source precedence", () => {
  test("pinned is strongest, then claim, tool, explicit, title and prompt", () => {
    const order: Array<[keyof typeof SOURCE_RANK, number]> = [
      ["pinned", 6],
      ["claim", 5],
      ["tool", 4],
      ["explicit", 3],
      ["title", 2],
      ["prompt", 1],
    ];
    for (const [source, rank] of order) {
      expect(SOURCE_RANK[source]).toBe(rank);
    }
  });

  test("bestSource picks the strongest recorded source", () => {
    expect(bestSource(entryOf({ sources: ["prompt", "tool"] }))).toBe("tool");
    expect(bestSource(entryOf({ pinned: true, sources: ["tool"] }))).toBe("pinned");
    expect(bestSource(entryOf({ source: "pinned", sources: [] }))).toBe("prompt");
  });

  test("current is claim over tool and pinned over claim", () => {
    const claims = mergeSidecar(
      null,
      "ses_1",
      [observation("A-1", "tool", T1), observation("A-2", "claim", T1)],
      null,
      T9,
    );
    expect(claims.current).toEqual({ key: "A-2", source: "claim", pinned: false, at: T1 });

    const prev = emptySidecar("ses_1");
    prev.touched.push(entryOf({ key: "P-1", source: "pinned", pinned: true, last_at: T0 }));
    const pinned = mergeSidecar(prev, "ses_1", [observation("A-1", "claim", T5)], null, T9);
    expect(pinned.current).toEqual({ key: "P-1", source: "pinned", pinned: true, at: T0 });
  });

  test("equal rank picks the newest last_at", () => {
    const sidecar = mergeSidecar(
      null,
      "ses_1",
      [observation("A-1", "tool", T1), observation("A-2", "tool", T2)],
      null,
      T9,
    );
    expect(sidecar.current).toEqual({ key: "A-2", source: "tool", pinned: false, at: T2 });
  });

  test("keeps sources and recomputes a stale pinned source", () => {
    const prev = emptySidecar("ses_1");
    prev.touched.push(
      entryOf({
        key: "A-1",
        source: "pinned",
        sources: ["explicit", "tool"],
        pinned: false,
        last_at: T0,
      }),
    );
    const sidecar = mergeSidecar(prev, "ses_1", [], null, T9);
    expect(sidecar.touched[0]!.sources).toEqual(["explicit", "tool"]);
    expect(sidecar.touched[0]!.source).toBe("tool");
    expect(sidecar.current).toEqual({ key: "A-1", source: "tool", pinned: false, at: T0 });
  });

  test("unpinning falls back to the strongest remaining source", () => {
    const prev = emptySidecar("ses_1");
    prev.touched.push(
      entryOf({
        key: "A-1",
        source: "pinned",
        sources: ["explicit"],
        pinned: true,
        last_at: T0,
      }),
    );
    const sidecar = mergeSidecar(prev, "ses_1", [], null, T9);
    expect(sidecar.touched[0]!.source).toBe("pinned");
    expect(sidecar.current).toEqual({ key: "A-1", source: "pinned", pinned: true, at: T0 });
  });
});

describe("mergeSidecar", () => {
  test("validates observations against the board", () => {
    const board: Board = new Map([
      ["A-1", boardTask("Todo", "Active", "todo")],
      ["A-2", boardTask("Done", "Done", "done")],
      ["A-3", boardTask("Done", "Active", "todo")],
      ["A-4", boardTask("Archived", "Archived", "archived")],
      ["A-5", boardTask("Review", "Active", "done")],
      ["A-6", boardTask("Review", "Active", "archived")],
      ["A-7", boardTask("Review", "Active", "review")],
    ]);
    const observations = [
      observation("A-1", "tool"),
      observation("A-2", "tool"),
      observation("A-3", "tool"),
      observation("A-4", "tool"),
      observation("A-5", "tool"),
      observation("A-6", "tool"),
      observation("A-7", "tool"),
      observation("Z-9", "tool"),
    ];

    const sidecar = mergeSidecar(null, "ses_1", observations, board, T2);
    expect(sidecar.touched.map((entry) => entry.key)).toEqual(["A-1", "A-7"]);
  });

  test("a null board keeps entries until a successful read prunes them", () => {
    const first = mergeSidecar(null, "ses_1", [observation("X-1", "tool")], null, T2);
    expect(first.touched.map((entry) => entry.key)).toEqual(["X-1"]);

    const second = mergeSidecar(first, "ses_1", [], new Map(), T2);
    expect(second.touched).toEqual([]);
    expect(second.current).toBeNull();
  });

  test("prunes a non-pinned entry that moved to Done", () => {
    const prev = emptySidecar("ses_1");
    prev.touched.push(entryOf({ key: "T-1", last_at: T0 }));
    const board: Board = new Map([["T-1", boardTask("Done", "Done", "done")]]);

    const sidecar = mergeSidecar(prev, "ses_1", [], board, T2);
    expect(sidecar.touched).toEqual([]);
  });

  test("keeps a pinned entry under the limit and through board validation", () => {
    const prev = emptySidecar("ses_1");
    prev.touched.push(entryOf({ key: "PIN-1", source: "pinned", pinned: true, last_at: T0 }));
    const board: Board = new Map([["PIN-1", boardTask("Done", "Done", "done")]]);

    const sidecar = mergeSidecar(prev, "ses_1", [], board, T2);
    expect(sidecar.touched.map((entry) => entry.key)).toEqual(["PIN-1"]);
  });

  test("accepts a pinned observation even for a done task", () => {
    const pinnedObservation = {
      key: "P-1",
      source: "pinned",
      at: T1,
    } as unknown as Observation;
    const board: Board = new Map([["P-1", boardTask("Done", "Done", "done")]]);

    const sidecar = mergeSidecar(null, "ses_1", [pinnedObservation], board, T2);
    expect(sidecar.touched[0]).toMatchObject({
      key: "P-1",
      source: "pinned",
      sources: [],
      pinned: true,
      first_at: T1,
      last_at: T1,
      hits: 1,
    });
    expect(sidecar.current).toEqual({ key: "P-1", source: "pinned", pinned: true, at: T1 });
  });

  test("keeps every pinned entry and the newest non-pinned entries", () => {
    const prev = emptySidecar("ses_1");
    prev.touched.push(entryOf({ key: "PIN-1", source: "pinned", pinned: true, last_at: T0 }));
    for (let index = 1; index <= 70; index += 1) {
      const at = new Date(Date.parse(T0) + index * 1000).toISOString();
      prev.touched.push(entryOf({ key: `T-${index}`, first_at: at, last_at: at }));
    }

    const sidecar = mergeSidecar(prev, "ses_1", [], null, T9);
    expect(sidecar.touched.length).toBe(SIDECAR_LIMIT);
    expect(sidecar.touched.some((entry) => entry.key === "PIN-1")).toBe(true);
    expect(sidecar.touched.some((entry) => entry.key === "T-1")).toBe(false);
    expect(sidecar.touched.some((entry) => entry.key === "T-70")).toBe(true);
  });

  test("increments hits and raises last_at only when newer", () => {
    const first = mergeSidecar(null, "ses_1", [observation("A-1", "tool", T2)], null, T2);
    expect(first.touched[0]!.first_at).toBe(T2);
    expect(first.touched[0]!.last_at).toBe(T2);
    expect(first.touched[0]!.hits).toBe(1);

    const later = mergeSidecar(first, "ses_1", [observation("A-1", "tool", T5)], null, T9);
    expect(later.touched[0]!.first_at).toBe(T2);
    expect(later.touched[0]!.last_at).toBe(T5);
    expect(later.touched[0]!.hits).toBe(2);

    const earlier = mergeSidecar(later, "ses_1", [observation("A-1", "tool", T1)], null, T9);
    expect(earlier.touched[0]!.last_at).toBe(T5);
    expect(earlier.touched[0]!.hits).toBe(3);
  });

  test("folds duplicate keys and keeps the stronger source", () => {
    const sidecar = mergeSidecar(
      null,
      "ses_1",
      [
        observation("A-1", "tool", T1),
        observation("A-1", "claim", T2),
        observation("A-1", "claim", T5),
      ],
      null,
      T9,
    );
    expect(sidecar.touched.length).toBe(1);
    expect(sidecar.touched[0]!.source).toBe("claim");
    expect(sidecar.touched[0]!.sources).toEqual(["claim"]);
    expect(sidecar.touched[0]!.last_at).toBe(T5);
    expect(sidecar.touched[0]!.hits).toBe(1);
  });

  test("sorts newest first and breaks ties by key", () => {
    const sidecar = mergeSidecar(
      null,
      "ses_1",
      [
        observation("B-1", "tool", T1),
        observation("A-1", "tool", T1),
        observation("C-1", "tool", T2),
      ],
      null,
      T9,
    );
    expect(sidecar.touched.map((entry) => entry.key)).toEqual(["C-1", "A-1", "B-1"]);
  });
});

describe("claims", () => {
  const now = Date.parse("2026-10-28T09:00:00.000Z");
  const live: ClaimFacts = {
    state: "live",
    sessionId: "ses_a",
    threadId: "thr_b",
    renewedAt: null,
    expiresAt: null,
  };

  test("rejects missing, expired, non-live and expired-by-clock claims", () => {
    expect(claimHeldBy(null, new Set(["ses_a"]), now)).toBe(false);
    expect(claimHeldBy({ ...live, state: "expired" }, new Set(["ses_a"]), now)).toBe(false);
    expect(claimHeldBy({ ...live, expiresAt: now - 1 }, new Set(["ses_a"]), now)).toBe(false);
    expect(claimHeldBy({ ...live, expiresAt: now }, new Set(["ses_a"]), now)).toBe(false);
    expect(claimHeldBy({ ...live, expiresAt: now + 1 }, new Set(["ses_a"]), now)).toBe(true);
  });

  test("checks the session first and falls back to the thread", () => {
    expect(claimHeldBy({ ...live, sessionId: "ses_x" }, new Set(["thr_b"]), now)).toBe(false);
    expect(
      claimHeldBy({ ...live, sessionId: null, threadId: "thr_b" }, new Set(["thr_b"]), now),
    ).toBe(true);
    expect(claimHeldBy({ ...live, sessionId: null, threadId: null }, new Set(["ses_a"]), now)).toBe(
      false,
    );
  });

  test("several claim observations tie-break by their at", () => {
    const current = mergeSidecar(
      null,
      "ses_1",
      [observation("C-1", "claim", T1), observation("C-2", "claim", T2)],
      null,
      T9,
    );
    expect(current.current).toEqual({ key: "C-2", source: "claim", pinned: false, at: T2 });

    const sameKey = mergeSidecar(
      null,
      "ses_1",
      [observation("C-1", "claim", T1), observation("C-1", "claim", T2)],
      null,
      T9,
    );
    expect(sameKey.touched[0]!.last_at).toBe(T2);
  });
});

describe("withoutStaleClaims", () => {
  test("returns null for a null sidecar", () => {
    expect(withoutStaleClaims(null, new Set())).toBeNull();
    expect(withoutStaleClaims(null, null)).toBeNull();
  });

  test("an unreadable board returns a deep copy without judging claims", () => {
    const sidecar = mergeSidecar(null, "ses_1", [observation("A-1", "claim", T1)], null, T9);
    const copy = withoutStaleClaims(sidecar, null);

    expect(copy).toEqual(sidecar);
    expect(copy).not.toBe(sidecar);
    expect(copy?.touched).not.toBe(sidecar.touched);
    expect(copy?.touched[0]).not.toBe(sidecar.touched[0]);
    expect(copy?.touched[0]?.sources).not.toBe(sidecar.touched[0]!.sources);
    expect(copy?.touched[0]?.source).toBe("claim");
    expect(copy?.session_id).toBe("ses_1");
    expect(copy?.updated_at).toBe(sidecar.updated_at);
  });

  test("a stale claim falls back to the strongest remaining source", () => {
    const prev = emptySidecar("ses_1");
    prev.touched.push(
      entryOf({ key: "A-1", source: "claim", sources: ["claim", "tool"], last_at: T1 }),
    );

    const sidecar = withoutStaleClaims(prev, new Set());
    expect(sidecar?.touched[0]).toMatchObject({
      key: "A-1",
      source: "tool",
      sources: ["tool"],
    });
    expect(sidecar?.current).toEqual({ key: "A-1", source: "tool", pinned: false, at: T1 });
  });

  test("a claim-only unpinned entry is removed", () => {
    const prev = emptySidecar("ses_1");
    prev.touched.push(entryOf({ key: "A-1", source: "claim", sources: ["claim"], last_at: T1 }));

    const sidecar = withoutStaleClaims(prev, new Set());
    expect(sidecar?.touched).toEqual([]);
    expect(sidecar?.current).toBeNull();
  });

  test("a pinned entry stays with the pinned source", () => {
    const prev = emptySidecar("ses_1");
    prev.touched.push(
      entryOf({
        key: "P-1",
        source: "claim",
        sources: ["claim", "explicit"],
        pinned: true,
        last_at: T1,
      }),
    );

    const sidecar = withoutStaleClaims(prev, new Set());
    expect(sidecar?.touched[0]).toMatchObject({
      key: "P-1",
      source: "pinned",
      pinned: true,
      sources: ["explicit"],
    });
    expect(sidecar?.current).toEqual({ key: "P-1", source: "pinned", pinned: true, at: T1 });
  });

  test("current follows the keys whose claims are still live", () => {
    const prev = emptySidecar("ses_1");
    prev.touched.push(
      entryOf({ key: "A-1", source: "claim", sources: ["claim"], last_at: T1 }),
      entryOf({ key: "B-1", source: "tool", sources: ["tool"], last_at: T1 }),
    );

    const live = withoutStaleClaims(prev, new Set(["A-1"]));
    expect(live?.touched.map((entry) => entry.key)).toEqual(["A-1", "B-1"]);
    expect(live?.touched.find((entry) => entry.key === "A-1")?.source).toBe("claim");
    expect(live?.current).toEqual({ key: "A-1", source: "claim", pinned: false, at: T1 });

    const stale = withoutStaleClaims(prev, new Set());
    expect(stale?.touched.map((entry) => entry.key)).toEqual(["B-1"]);
    expect(stale?.current).toEqual({ key: "B-1", source: "tool", pinned: false, at: T1 });
  });
});

describe("setSidecarPin", () => {
  test("a pin creates an entry for an untouched key and makes it current", () => {
    const sidecar = setSidecarPin(null, "ses_1", "a-2", true, T1);

    expect(sidecar.touched).toEqual([
      {
        key: "A-2",
        source: "pinned",
        sources: [],
        pinned: true,
        first_at: T1,
        last_at: T1,
        hits: 0,
      },
    ]);
    expect(sidecar.current).toEqual({ key: "A-2", source: "pinned", pinned: true, at: T1 });
    expect(sidecar.updated_at).toBe(T1);
  });

  test("pinning an existing tool entry keeps its sources and sets pinned", () => {
    const prev = mergeSidecar(null, "ses_1", [observation("A-1", "tool", T2)], null, T2);
    const sidecar = setSidecarPin(prev, "ses_1", "A-1", true, T5);

    expect(sidecar.touched[0]).toMatchObject({
      key: "A-1",
      source: "pinned",
      sources: ["tool"],
      pinned: true,
      first_at: T2,
      last_at: T2,
    });
    expect(sidecar.current).toEqual({ key: "A-1", source: "pinned", pinned: true, at: T2 });
    expect(prev.touched[0]!.pinned).toBe(false);
  });

  test("a pin then unpin of a touched entry restores its strongest source", () => {
    const first = mergeSidecar(null, "ses_1", [observation("A-1", "prompt", T1)], null, T1);
    const prev = mergeSidecar(first, "ses_1", [observation("A-1", "tool", T2)], null, T2);
    const pinned = setSidecarPin(prev, "ses_1", "A-1", true, T5);
    expect(pinned.touched[0]!.pinned).toBe(true);

    const sidecar = setSidecarPin(pinned, "ses_1", "A-1", false, T9);
    expect(sidecar.touched[0]).toMatchObject({
      key: "A-1",
      source: "tool",
      sources: ["prompt", "tool"],
      pinned: false,
      last_at: T2,
    });
    expect(sidecar.current).toEqual({ key: "A-1", source: "tool", pinned: false, at: T2 });
    expect(sidecar.updated_at).toBe(T9);
  });

  test("a pin then unpin of a never-touched key removes the entry", () => {
    const pinned = setSidecarPin(null, "ses_1", "B-9", true, T1);
    const sidecar = setSidecarPin(pinned, "ses_1", "B-9", false, T5);

    expect(sidecar.touched).toEqual([]);
    expect(sidecar.current).toBeNull();
    expect(sidecar.updated_at).toBe(T5);
  });

  test("unpinning an entry with a claim source keeps it as a claim", () => {
    const prev = mergeSidecar(null, "ses_1", [observation("A-1", "claim", T1)], null, T1);
    const sidecar = setSidecarPin(prev, "ses_1", "A-1", false, T5);

    expect(sidecar.touched[0]).toMatchObject({
      key: "A-1",
      source: "claim",
      sources: ["claim"],
      pinned: false,
    });
    expect(sidecar.current).toEqual({ key: "A-1", source: "claim", pinned: false, at: T1 });
  });

  test("a malformed key leaves the sidecar unchanged", () => {
    const prev = mergeSidecar(null, "ses_1", [observation("A-1", "tool", T2)], null, T2);
    const sidecar = setSidecarPin(prev, "ses_1", "not a key", true, T5);

    expect(sidecar).toEqual(prev);
    expect(sidecar).not.toBe(prev);
    expect(sidecar.updated_at).toBe(prev.updated_at);
  });
});

describe("parseSidecar and serializeSidecar", () => {
  test("round trips a sidecar", () => {
    const sidecar = mergeSidecar(
      null,
      "ses_1",
      [observation("A-1", "tool", T1), observation("A-2", "explicit", T2)],
      null,
      T9,
    );

    expect(parseSidecar(serializeSidecar(sidecar), "ses_1")).toEqual(sidecar);
    expect(serializeSidecar(sidecar).endsWith("\n")).toBe(true);
  });

  test("drops malformed entries", () => {
    const raw = JSON.stringify({
      v: 1,
      session_id: "ses_old",
      updated_at: T2,
      current: null,
      touched: [
        "not an object",
        { key: "not a key", source: "tool", sources: ["tool"], pinned: false },
        {
          key: "a-1",
          source: "tool",
          sources: ["tool"],
          pinned: false,
          first_at: T1,
          last_at: T1,
          hits: 2,
        },
      ],
    });

    const parsed = parseSidecar(raw, "ses_new");
    expect(parsed?.session_id).toBe("ses_new");
    expect(parsed?.touched.map((entry) => entry.key)).toEqual(["A-1"]);
    expect(parsed?.touched[0]!.hits).toBe(2);
  });

  test("rejects a non-v1 or non-array shape and never throws", () => {
    expect(parseSidecar(JSON.stringify({ v: 2, touched: [] }), "ses_1")).toBeNull();
    expect(parseSidecar(JSON.stringify({ v: 1, touched: {} }), "ses_1")).toBeNull();
    expect(parseSidecar("{", "ses_1")).toBeNull();
  });

  test("sanitizes sources and recomputes a stale pinned source", () => {
    const raw = JSON.stringify({
      v: 1,
      session_id: "ses_1",
      updated_at: T2,
      current: null,
      touched: [
        {
          key: "A-1",
          source: "pinned",
          sources: ["pinned", "tool", "bogus"],
          pinned: false,
          first_at: T1,
          last_at: T1,
          hits: 1,
        },
        {
          key: "P-1",
          source: "pinned",
          sources: ["claim"],
          pinned: true,
          first_at: T1,
          last_at: T1,
          hits: 1,
        },
      ],
    });

    const parsed = parseSidecar(raw, "ses_1");
    const a1 = parsed?.touched.find((entry) => entry.key === "A-1");
    const p1 = parsed?.touched.find((entry) => entry.key === "P-1");
    expect(a1?.sources).toEqual(["tool"]);
    expect(a1?.source).toBe("tool");
    expect(p1?.source).toBe("pinned");
    expect(parsed?.current).toEqual({ key: "P-1", source: "pinned", pinned: true, at: T1 });
  });
});

describe("file locations", () => {
  test("sidecarFileName sanitizes, caps and names an empty session", () => {
    expect(sidecarFileName("ses_abc-1.2")).toBe("ses_abc-1.2.json");
    expect(sidecarFileName("ses/with spaces?")).toBe("ses_with_spaces_.json");
    expect(sidecarFileName("")).toBe("nosession.json");
    expect(sidecarFileName("x".repeat(130))).toBe(`${"x".repeat(120)}.json`);
  });

  test("defaultSessionDirectory prefers ZINN_SESSION_DIR, then ZINN_DIR, then home", () => {
    expect(
      defaultSessionDirectory(
        { ZINN_SESSION_DIR: " /tmp/sessions ", ZINN_DIR: "/tmp/zinn" },
        "/home/u",
      ),
    ).toBe("/tmp/sessions");
    expect(
      defaultSessionDirectory({ ZINN_SESSION_DIR: "   ", ZINN_DIR: " /tmp/zinn " }, "/home/u"),
    ).toBe(join("/tmp/zinn", "sessions"));
    expect(defaultSessionDirectory({ ZINN_DIR: " /tmp/zinn " }, "/home/u")).toBe(
      join("/tmp/zinn", "sessions"),
    );
    expect(defaultSessionDirectory({ ZINN_SESSION_DIR: "   ", ZINN_DIR: "   " }, "/home/u")).toBe(
      join("/home/u", ".zinn", "sessions"),
    );
    expect(defaultSessionDirectory({ ZINN_DIR: "   " }, "/home/u")).toBe(
      join("/home/u", ".zinn", "sessions"),
    );
    expect(defaultSessionDirectory({}, "/home/u")).toBe(join("/home/u", ".zinn", "sessions"));
  });
});

describe("file io", () => {
  test("writes and reads a sidecar through a nested directory", () => {
    const directory = mkdtempSync(join(tmpdir(), "zinn-sidecar-"));
    try {
      const path = join(directory, "nested", sidecarFileName("ses_1"));
      const sidecar = mergeSidecar(null, "ses_1", [observation("A-1", "tool", T1)], null, T2);

      writeSidecarFile(path, sidecar);
      expect(readSidecarFile(path)).toEqual(sidecar);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test("reads a missing or unreadable file as null", () => {
    const directory = mkdtempSync(join(tmpdir(), "zinn-sidecar-"));
    try {
      expect(readSidecarFile(join(directory, "missing.json"))).toBeNull();

      const path = join(directory, "broken.json");
      writeFileSync(path, "not json");
      expect(readSidecarFile(path)).toBeNull();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe("readSessionKeys", () => {
  test("maps a written sidecar from the passed session directory", () => {
    const directory = mkdtempSync(join(tmpdir(), "zinn-session-keys-"));
    try {
      const sidecar = emptySidecar("ses_1");
      sidecar.touched = [
        {
          key: "A-1",
          source: "tool",
          sources: ["tool"],
          pinned: false,
          first_at: T0,
          last_at: T2,
          hits: 2,
        },
        {
          key: "A-2",
          source: "pinned",
          sources: [],
          pinned: true,
          first_at: T0,
          last_at: T1,
          hits: 1,
        },
      ];
      writeSidecarFile(join(directory, sidecarFileName("ses_1")), sidecar);

      expect(readSessionKeys("ses_1", directory)).toEqual({
        touched: [
          { key: "A-1", source: "tool", pinned: false, at: T2 },
          { key: "A-2", source: "pinned", pinned: true, at: T1 },
        ],
        current: { key: "A-2", source: "pinned", pinned: true, at: T1 },
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test("a missing sidecar reads no keys", () => {
    const directory = mkdtempSync(join(tmpdir(), "zinn-session-keys-"));
    try {
      expect(readSessionKeys("ses_missing", directory)).toEqual({ touched: [], current: null });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test("a malformed sidecar reads no keys", () => {
    const directory = mkdtempSync(join(tmpdir(), "zinn-session-keys-"));
    try {
      writeFileSync(join(directory, sidecarFileName("ses_1")), "not json");
      expect(readSessionKeys("ses_1", directory)).toEqual({ touched: [], current: null });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test("reads only the passed session directory", () => {
    const written = mkdtempSync(join(tmpdir(), "zinn-session-keys-"));
    const other = mkdtempSync(join(tmpdir(), "zinn-session-keys-"));
    try {
      const sidecar = mergeSidecar(null, "ses_1", [observation("A-1", "tool", T1)], null, T2);
      writeSidecarFile(join(written, sidecarFileName("ses_1")), sidecar);

      expect(readSessionKeys("ses_1", other)).toEqual({ touched: [], current: null });
    } finally {
      rmSync(written, { recursive: true, force: true });
      rmSync(other, { recursive: true, force: true });
    }
  });

  test("reads the default directory from ZINN_SESSION_DIR", () => {
    const directory = mkdtempSync(join(tmpdir(), "zinn-session-keys-"));
    const other = mkdtempSync(join(tmpdir(), "zinn-session-keys-"));
    const savedSessionDir = process.env.ZINN_SESSION_DIR;
    const savedZinnDir = process.env.ZINN_DIR;
    try {
      const sidecar = mergeSidecar(null, "ses_1", [observation("A-1", "tool", T1)], null, T2);
      writeSidecarFile(join(directory, sidecarFileName("ses_1")), sidecar);
      process.env.ZINN_SESSION_DIR = directory;
      process.env.ZINN_DIR = other;

      expect(readSessionKeys("ses_1")).toEqual({
        touched: [{ key: "A-1", source: "tool", pinned: false, at: T1 }],
        current: { key: "A-1", source: "tool", pinned: false, at: T1 },
      });
    } finally {
      if (savedSessionDir === undefined) {
        delete process.env.ZINN_SESSION_DIR;
      } else {
        process.env.ZINN_SESSION_DIR = savedSessionDir;
      }
      if (savedZinnDir === undefined) {
        delete process.env.ZINN_DIR;
      } else {
        process.env.ZINN_DIR = savedZinnDir;
      }
      rmSync(directory, { recursive: true, force: true });
      rmSync(other, { recursive: true, force: true });
    }
  });

  test("reports the best-ranked entry as current", () => {
    const directory = mkdtempSync(join(tmpdir(), "zinn-session-keys-"));
    try {
      const sidecar = mergeSidecar(
        null,
        "ses_1",
        [observation("A-1", "tool", T1), observation("A-2", "claim", T2)],
        null,
        T9,
      );
      writeSidecarFile(join(directory, sidecarFileName("ses_1")), sidecar);

      expect(readSessionKeys("ses_1", directory).current).toEqual({
        key: "A-2",
        source: "claim",
        pinned: false,
        at: T2,
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
