import { expect, test } from "bun:test";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";

import { TEST_ENVIRONMENT } from "../../../scripts/test-isolation";
import { views } from "../src/views";
import {
  CLI_PATH,
  runProcessAsync,
  runZinn,
  runZinnInTerminal,
  withIsolatedZinnDir,
  withTestDb,
} from "../test-helpers";

const SESSION_A = { AI_AGENT: "worker", ZINN_SESSION_ID: "abcdefghijX-session" };
const SESSION_B = { AI_AGENT: "worker", ZINN_SESSION_ID: "abcdefghijY-session" };
const THREAD = { AI_AGENT: "worker", OPENCODE_SESSION_ID: "thread-only-id" };
const HOUR_MS = 60 * 60 * 1000;

test("ZINN-718: claimed list and search share live selection and display", async () => {
  await withIsolatedZinnDir(async (dir) => {
    const run = async (args: Array<string>, env: Record<string, string> = {}) => {
      const result = await runZinn(args, dir, env);
      expect(result.code, result.stderr).toBe(0);
      return result;
    };
    const json = async (args: Array<string>) => {
      const result = await run([...args, "--json"]);
      expect(result.stderr).toBe("");
      return JSON.parse(result.stdout) as Array<{
        key: string;
        claim: {
          state: string;
          actor_session_id: string | null;
          actor_thread_id: string | null;
          expires_at: number;
        } | null;
        matches?: Array<{ field: string }>;
      }>;
    };
    const keys = (rows: Array<{ key: string }>) => rows.map((row) => row.key).sort();

    await run(["project", "create", "APP"]);
    await run(["project", "create", "OTHER"]);
    await run(["label", "create", "focus"]);
    for (const [title, due, label] of [
      ["Absent", 0, false],
      ["Expired", 10, false],
      ["First", 20, true],
      ["Second", 30, false],
      ["Archived", 40, false],
    ] as const) {
      await run([
        "task",
        "create",
        "APP",
        "--title",
        `Needle ${title}`,
        "--column",
        "Doing",
        `--due=${due}`,
        ...(label ? ["--label", "focus"] : []),
      ]);
    }
    await run(["task", "create", "OTHER", "--title", "Needle elsewhere", "--label", "focus"]);
    await run(["task", "claim", "APP-2", "--lease", "2h"], {
      ...SESSION_A,
      ZINN_SESSION_ID: "expired",
    });
    await run(["task", "claim", "APP-3", "--lease", "2h"], SESSION_A);
    await run(["task", "claim", "APP-4", "--lease", "2h"], SESSION_B);
    await run(["task", "claim", "APP-5", "--lease", "2h"], SESSION_A);
    await run(["task", "archive", "APP-5"]);
    await run(["task", "claim", "OTHER-1", "--lease", "2h"], THREAD);
    withTestDb(dir, (db) => {
      db.run(
        "UPDATE task_claim SET claimed_at = claimed_at - ?1, renewed_at = renewed_at - ?1, worked_at = worked_at - ?1 WHERE actor_session_id = 'expired'",
        [3 * HOUR_MS],
      );
    });
    await Bun.write(join(dir, "settings.json"), JSON.stringify({ defaultProject: "APP" }));

    const listed = await json(["task", "list", "--claimed"]);
    expect(keys(listed)).toEqual(["APP-3", "APP-4"]);
    expect(listed.map((row) => row.claim?.state)).toEqual(["live", "live"]);
    expect(listed.map((row) => row.claim?.actor_session_id)).toEqual([
      SESSION_A.ZINN_SESSION_ID,
      SESSION_B.ZINN_SESSION_ID,
    ]);
    expect(listed[0]!.claim!.expires_at).toBeGreaterThan(0);
    const ordinaryList = await json(["task", "list"]);
    expect(listed).toEqual(ordinaryList.filter((row) => row.claim?.state === "live"));
    const global = await json(["task", "list", "--all-projects", "--claimed"]);
    expect(keys(global)).toEqual(["APP-3", "APP-4", "OTHER-1"]);
    expect(global.find((row) => row.key === "OTHER-1")!.claim).toMatchObject({
      actor_session_id: null,
      actor_thread_id: THREAD.OPENCODE_SESSION_ID,
    });
    expect(
      keys(
        await json([
          "task",
          "list",
          "APP",
          "--claimed",
          "--column",
          "Doing",
          "--label",
          "focus",
          "--due-since=20",
          "--due-until=30",
          "--state",
          "open",
          "--limit",
          "1",
        ]),
      ),
    ).toEqual(["APP-3"]);
    expect(await json(["task", "list", "--claimed", "--archived"])).toEqual([]);
    expect(keys(await json(["task", "list", "--archived"]))).toEqual(["APP-5"]);

    const first = await run([
      "task",
      "list",
      "--claimed",
      "--sort",
      "due",
      "--limit",
      "1",
      "--json",
    ]);
    expect(keys(JSON.parse(first.stdout))).toEqual(["APP-3"]);
    expect(first.stderr).toContain("--claimed");
    const commandStart = first.stderr.indexOf("zinn task list");
    expect(commandStart).toBeGreaterThanOrEqual(0);
    await Bun.write(join(dir, "settings.json"), JSON.stringify({ defaultProject: "OTHER" }));
    const continuation = await runProcessAsync(
      [
        "/bin/sh",
        "-c",
        `zinn() { bun "$ZINN_TEST_CLI" "$@"; }\n${first.stderr.slice(commandStart).trimEnd()}`,
      ],
      { cwd: dir, env: { ...TEST_ENVIRONMENT, ZINN_DIR: dir, ZINN_TEST_CLI: CLI_PATH } },
    );
    expect(continuation.code, continuation.stderr).toBe(0);
    expect(keys(JSON.parse(continuation.stdout))).toEqual(["APP-4"]);
    expect(continuation.stderr).toBe("");
    await Bun.write(join(dir, "settings.json"), JSON.stringify({ defaultProject: "APP" }));

    const searched = await json(["task", "search", "Needle", "--claimed"]);
    expect(keys(searched)).toEqual(keys(listed));
    const ordinarySearchResult = await run(["task", "search", "Needle", "--json"]);
    expect(ordinarySearchResult.stderr).toContain("--all");
    const ordinarySearch = JSON.parse(ordinarySearchResult.stdout) as typeof searched;
    expect(searched).toEqual(ordinarySearch.filter((row) => row.claim?.state === "live"));
    expect(keys(await json(["task", "search", "Needle", "--claimed", "--all-projects"]))).toEqual(
      keys(global),
    );
    expect(
      keys(
        await json([
          "task",
          "search",
          "Needle",
          "APP",
          "--claimed",
          "--label",
          "focus",
          "--column",
          "Doing",
          "--due-until=20",
        ]),
      ),
    ).toEqual(["APP-3"]);
    expect(await json(["task", "search", "Needle", "--claimed", "--archived"])).toEqual([]);
    expect(await json(["task", "search", "APP-1", "--claimed"])).toEqual([]);
    expect(await json(["task", "search", "APP-2", "--claimed"])).toEqual([]);
    const exact = await json(["task", "search", "OTHER-1", "--claimed", "--with-matches"]);
    expect(keys(exact)).toEqual(["OTHER-1"]);
    expect(exact[0]!.matches).toContainEqual(expect.objectContaining({ field: "key" }));
    expect(await json(["task", "search", "OTHER-1", "APP", "--claimed"])).toEqual([]);
    const matches = await json([
      "task",
      "search",
      "Needle",
      "--claimed",
      "--with-matches",
      "--limit",
      "1",
    ]);
    expect(matches).toHaveLength(1);
    expect(keys(matches)).toEqual(expect.arrayContaining([expect.stringMatching(/^APP-[34]$/)]));
    expect(matches[0]!.matches).toContainEqual(expect.objectContaining({ field: "title" }));

    for (const command of [
      ["task", "list"],
      ["task", "search", "Needle"],
    ]) {
      const plain = await run([...command, "--claimed", "--plain"]);
      expect(plain.stdout).toContain("worker (agent) abcdefghijX…");
      expect(plain.stdout).toContain("worker (agent) abcdefghijY…");
      expect(plain.stdout).toMatch(/\((?:\d+h(?: \d+m)?|\d+m) left\)/);
      const piped = await run([...command, "--claimed"]);
      expect(plain.stdout).toBe(piped.stdout);
      const ordinary = await run(command);
      expect(ordinary.stdout).toContain("worker (agent) abcdefghijX…");
      expect(ordinary.stdout).not.toContain(" left)");
      const terminal = await runZinnInTerminal([...command, "--claimed"], dir, SESSION_A, 200);
      expect(terminal.code, terminal.output).toBe(0);
      const text = stripVTControlCharacters(terminal.output);
      expect(text).toContain(`${views.glyphs.claimHolder.thisSession.glyph} Claimed by worker`);
      expect(text).toContain(`${views.glyphs.claimHolder.otherHolder.glyph} Claimed by worker`);
    }

    const detail = await run(["task", "view", "APP-3"]);
    expect(detail.stdout).toContain(SESSION_A.ZINN_SESSION_ID);
    expect(detail.stdout).toContain(" until ");
    expect(detail.stdout).not.toContain(" left)");
  });
}, 60000);
