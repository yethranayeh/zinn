import { expect, test } from "bun:test";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";

import { POSIX_SHELL } from "../../../scripts/posix-shell.ts";
import { TEST_ENVIRONMENT } from "../../../scripts/test-isolation";
import { errorDocumentSchema } from "../src/errors";
import { resultSchemas } from "../src/result-schemas";
import { views } from "../src/views";
import {
  CLI_PATH,
  runProcessAsync,
  runZinn,
  runZinnInTerminal,
  withIsolatedZinnDir,
  withTestDb,
} from "../test-helpers";

const SESSION_A = { AI_AGENT: "worker", ZINN_SESSION_ID: "abcdefghij-session-X" };
const SESSION_B = { AI_AGENT: "worker", ZINN_SESSION_ID: "abcdefghij-session-Y" };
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
        POSIX_SHELL,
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
      expect(plain.stdout).toContain("worker (agent) …ession-X");
      expect(plain.stdout).toContain("worker (agent) …ession-Y");
      expect(plain.stdout).toMatch(/\((?:\d+h(?: \d+m)?|\d+m) left\)/);
      const piped = await run([...command, "--claimed"]);
      expect(plain.stdout).toBe(piped.stdout);
      const ordinary = await run(command);
      expect(ordinary.stdout).toContain("worker (agent) …ession-X");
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

test("ZINN-719: holder selection applies ownership and exact ID matching in list and search", async () => {
  await withIsolatedZinnDir(async (dir) => {
    const root = { ...SESSION_A, ZINN_THREAD_ID: "thread-one" };
    const delegated = { ...SESSION_A, ZINN_THREAD_ID: "thread-two" };
    const otherSession = { ...SESSION_B, ZINN_THREAD_ID: root.ZINN_THREAD_ID };
    const threadOnly = { AI_AGENT: "worker", ZINN_THREAD_ID: root.ZINN_THREAD_ID };
    const sharedId = { AI_AGENT: "worker", ZINN_THREAD_ID: SESSION_A.ZINN_SESSION_ID };
    const run = async (args: Array<string>, env: Record<string, string> = {}) => {
      const result = await runZinn(args, dir, env);
      expect(result.code, result.stderr).toBe(0);
      return result;
    };
    const json = async (args: Array<string>, env: Record<string, string> = {}) => {
      const result = await run([...args, "--json"], env);
      expect(result.stderr).toBe("");
      return resultSchemas.TaskList.parse(JSON.parse(result.stdout));
    };
    const keys = (rows: Array<{ key: string }>) => rows.map((row) => row.key).sort();

    await run(["project", "create", "APP"]);
    await run(["project", "create", "OTHER"]);
    await run(["label", "create", "focus"]);
    for (const [index, title] of [
      "Absent",
      "Expired",
      "Other session",
      "Root",
      "Delegated",
      "Thread only",
      "Human",
      "Shared ID",
    ].entries()) {
      await run([
        "task",
        "create",
        "APP",
        "--title",
        `Needle ${title}`,
        "--column",
        "Doing",
        `--due=${10 * index}`,
        ...(title === "Root" ? ["--label", "focus"] : []),
      ]);
    }
    await run(["task", "create", "APP", "--title", "Archive target"]);
    await run(["task", "create", "OTHER", "--title", "Needle elsewhere"]);
    for (const [key, env] of [
      ["APP-2", root],
      ["APP-3", otherSession],
      ["APP-4", root],
      ["APP-5", delegated],
      ["APP-6", threadOnly],
      ["APP-7", {}],
      ["APP-8", sharedId],
      ["APP-9", root],
      ["OTHER-1", delegated],
    ] as const) {
      await run(["task", "claim", key, "--lease", "2h"], env);
    }
    await run(["task", "archive", "APP-9"]);
    withTestDb(dir, (db) => {
      db.run(
        `UPDATE task_claim SET claimed_at = claimed_at - ?1, renewed_at = renewed_at - ?1, worked_at = worked_at - ?1
         WHERE task_id = (SELECT id FROM task WHERE title = 'Needle Expired')`,
        [3 * HOUR_MS],
      );
    });
    await Bun.write(join(dir, "settings.json"), JSON.stringify({ defaultProject: "APP" }));

    for (const command of [
      ["task", "list"],
      ["task", "search", "Needle"],
    ]) {
      const mine = await json([...command, "--claimed-by", "@me"], root);
      const ordinary = await json(command, root);
      const myKeys = ["APP-4", "APP-5", "APP-6"];
      expect(keys(mine)).toEqual(myKeys);
      expect(mine).toEqual(ordinary.filter((row) => myKeys.includes(row.key)));
      expect(mine.map((row) => row.claim?.state)).toEqual(["live", "live", "live"]);
      expect(keys(await json([...command, "--claimed-by", "@me"], SESSION_A))).toEqual([
        "APP-4",
        "APP-5",
      ]);
      expect(keys(await json([...command, "--claimed-by", "@me"], threadOnly))).toEqual(["APP-6"]);
      expect(keys(await json([...command, "--claimed-by", "@me"], sharedId))).toEqual(["APP-8"]);
      expect(keys(await json([...command, "--claimed-by", "@me"], otherSession))).toEqual([
        "APP-3",
        "APP-6",
      ]);
      expect(keys(await json([...command, "--claimed-by", "@me"], {}))).toEqual(["APP-7"]);
      expect(mine).toEqual(await json([...command, "--claimed", "--claimed-by", "@me"], root));
      expect(keys(await json([...command, "--claimed-by", "@me", "--all-projects"], root))).toEqual(
        [...myKeys, "OTHER-1"],
      );
      expect(
        keys(
          await json([...command, "--claimed-by", SESSION_A.ZINN_SESSION_ID], {
            AI_AGENT: "worker",
          }),
        ),
      ).toEqual(["APP-4", "APP-5", "APP-8"]);
      expect(keys(await json([...command, "--claimed-by", root.ZINN_THREAD_ID]))).toEqual([
        "APP-6",
      ]);
      for (const selector of [
        SESSION_A.ZINN_SESSION_ID.toLowerCase(),
        "abcdefghij-session",
        "worker",
      ]) {
        expect(await json([...command, "--claimed-by", selector])).toEqual([]);
      }
      expect(
        await json([...command, "--claimed-by", "@me"], {
          AI_AGENT: "worker",
          ZINN_SESSION_ID: "unused-session",
        }),
      ).toEqual([]);

      const filtered = await json(
        [
          ...command,
          "--claimed-by",
          "@me",
          "--label",
          "focus",
          "--column",
          "Doing",
          "--due-since=30",
          "--due-until=40",
        ],
        root,
      );
      expect(keys(filtered)).toEqual(["APP-4"]);

      const text = await run([...command, "--claimed-by", "@me", "--plain"], root);
      const selectedKeys = [...text.stdout.matchAll(/^APP-\d+\b/gm)].map(([key]) => key).sort();
      expect(selectedKeys).toEqual(myKeys);
      expect(text.stdout).toContain("worker (agent) …ession-X");
      expect(text.stdout).not.toContain(" left)");
      const countdown = await run(
        [...command, "--claimed", "--claimed-by", "@me", "--plain"],
        root,
      );
      expect(countdown.stdout).toMatch(/\((?:\d+h(?: \d+m)?|\d+m) left\)/);

      const missingIdentity = await runZinn([...command, "--claimed-by", "@me", "--json"], dir, {
        AI_AGENT: "worker",
      });
      expect(missingIdentity.code).toBe(1);
      expect(missingIdentity.stdout).toBe("");
      const failure = errorDocumentSchema.parse(JSON.parse(missingIdentity.stderr)).error;
      expect(failure).toMatchObject({
        code: "invalid_input",
        details: { argument: "--claimed-by" },
      });
      expect(failure.message).toContain("ZINN_SESSION_ID");
      const repeated = await runZinn(
        [...command, "--claimed-by", "@me", "--claimed-by", "@me", "--json"],
        dir,
        root,
      );
      expect(repeated.code).toBe(1);
      expect(repeated.stdout).toBe("");
      expect(errorDocumentSchema.parse(JSON.parse(repeated.stderr)).error).toMatchObject({
        code: "invalid_input",
        details: { argument: "--claimed-by" },
      });
      const empty = await runZinn([...command, "--claimed-by=", "--json"], dir, root);
      expect(empty.code).toBe(1);
      expect(empty.stdout).toBe("");
      expect(errorDocumentSchema.parse(JSON.parse(empty.stderr)).error.code).toBe("invalid_input");
      const help = await run([...command.slice(0, 2), "--help"]);
      expect(help.stdout).toContain("--claimed-by <id|@me>");
    }

    expect(await json(["task", "list", "--claimed-by", "@me", "--archived"], root)).toEqual([]);
    expect(
      await json(["task", "search", "Archive target", "--claimed-by", "@me", "--archived"], root),
    ).toEqual([]);
    expect(keys(await json(["task", "list", "--all", "--claimed-by", "@me"], root))).toEqual([
      "APP-4",
      "APP-5",
      "APP-6",
    ]);

    const first = await run(
      [
        "task",
        "list",
        "--claimed-by",
        "@me",
        "--sort",
        "due",
        "--state",
        "open",
        "--limit",
        "2",
        "--json",
      ],
      root,
    );
    expect(keys(resultSchemas.TaskList.parse(JSON.parse(first.stdout)))).toEqual([
      "APP-4",
      "APP-5",
    ]);
    expect(first.stderr).toContain("--claimed-by=@me");
    const commandStart = first.stderr.indexOf("zinn task list");
    expect(commandStart).toBeGreaterThanOrEqual(0);
    await Bun.write(join(dir, "settings.json"), JSON.stringify({ defaultProject: "OTHER" }));
    const continuation = await runProcessAsync(
      [
        POSIX_SHELL,
        "-c",
        `zinn() { bun "$ZINN_TEST_CLI" "$@"; }\n${first.stderr.slice(commandStart).trimEnd()}`,
      ],
      { cwd: dir, env: { ...TEST_ENVIRONMENT, ...root, ZINN_DIR: dir, ZINN_TEST_CLI: CLI_PATH } },
    );
    expect(continuation.code, continuation.stderr).toBe(0);
    expect(keys(resultSchemas.TaskList.parse(JSON.parse(continuation.stdout)))).toEqual(["APP-6"]);
    expect(continuation.stderr).toBe("");

    expect(await json(["task", "search", "APP-3", "--claimed-by", "@me"], root)).toEqual([]);
    const exact = await run(
      ["task", "search", "APP-4", "--claimed-by", "@me", "--with-matches", "--json"],
      root,
    );
    const exactRows = resultSchemas.TaskSearchResults.parse(JSON.parse(exact.stdout));
    expect(keys(exactRows)).toEqual(["APP-4"]);
    expect(exactRows[0]!.matches).toContainEqual(expect.objectContaining({ field: "key" }));
    const limited = await run([
      "task",
      "search",
      "Needle",
      "APP",
      "--claimed-by",
      SESSION_A.ZINN_SESSION_ID,
      "--with-matches",
      "--limit",
      "1",
      "--json",
    ]);
    const limitedRows = resultSchemas.TaskSearchResults.parse(JSON.parse(limited.stdout));
    expect(limitedRows).toHaveLength(1);
    expect(["APP-4", "APP-5", "APP-8"]).toContain(limitedRows[0]!.key);
    expect(limitedRows[0]!.matches).toContainEqual(expect.objectContaining({ field: "title" }));
  });
}, 60000);

test("ZINN-729: unclaimed list and search include absent and expired claims", async () => {
  await withIsolatedZinnDir(async (dir) => {
    const run = async (args: Array<string>, env: Record<string, string> = {}) => {
      const result = await runZinn(args, dir, env);
      expect(result.code, result.stderr).toBe(0);
      return result;
    };
    const json = async (args: Array<string>) => {
      const result = await run([...args, "--json"]);
      return resultSchemas.TaskList.parse(JSON.parse(result.stdout));
    };
    const keys = (rows: Array<{ key: string }>) => rows.map((row) => row.key).sort();

    await run(["project", "create", "APP"]);
    await run(["project", "create", "OTHER"]);
    await run(["label", "create", "focus"]);
    for (const [title, due, extra] of [
      ["Live", 0, []],
      ["Expired", 10, ["--label", "focus"]],
      ["Blocked", 20, ["--depends-on", "APP-1", "--label", "focus"]],
      ["Expired again", 30, []],
      ["Archived", 40, []],
      ["Closed", 50, []],
      ["Oldest", 60, []],
    ] as const) {
      await run([
        "task",
        "create",
        "APP",
        "--title",
        `Needle ${title}`,
        "--column",
        title === "Closed" ? "Done" : "Doing",
        `--due=${due}`,
        ...extra,
      ]);
    }
    await run(["task", "create", "OTHER", "--title", "Needle elsewhere"]);
    const expiredA = { ...SESSION_A, ZINN_SESSION_ID: "abcdefghij-expired-X" };
    const expiredB = { ...SESSION_B, ZINN_SESSION_ID: "abcdefghij-expired-Y" };
    for (const [key, env] of [
      ["APP-1", SESSION_A],
      ["APP-2", expiredA],
      ["APP-4", expiredB],
      ["APP-5", SESSION_A],
      ["APP-7", THREAD],
      ["OTHER-1", THREAD],
    ] as const) {
      await run(["task", "claim", key, "--lease", "2h"], env);
    }
    await run(["task", "archive", "APP-5"]);
    const now = Date.now();
    withTestDb(dir, (db) => {
      const expire = (holder: string, elapsed: number, thread = false) => {
        const renewedAt = now - 2 * HOUR_MS - elapsed;
        const identityColumn = thread ? "actor_thread_id" : "actor_session_id";
        db.run(
          `UPDATE task_claim SET claimed_at = ?1, renewed_at = ?1, worked_at = ?1 WHERE ${identityColumn} = ?2`,
          [renewedAt, holder],
        );
      };
      expire(expiredA.ZINN_SESSION_ID, 20_000);
      expire(expiredB.ZINN_SESSION_ID, 2 * HOUR_MS + 15 * 60_000 + 20_000);
      expire(THREAD.OPENCODE_SESSION_ID, 320 * HOUR_MS + 8 * 60_000 + 20_000, true);
    });
    await Bun.write(join(dir, "settings.json"), JSON.stringify({ defaultProject: "APP" }));

    for (const command of [
      ["task", "list"],
      ["task", "search", "Needle"],
    ]) {
      const ordinary = await json(command);
      const claimed = await json([...command, "--claimed"]);
      const unclaimed = await json([...command, "--unclaimed"]);
      expect(keys(claimed)).toEqual(["APP-1"]);
      expect(unclaimed).toEqual(ordinary.filter((row) => row.claim?.state !== "live"));
      expect(keys(unclaimed)).toEqual(["APP-2", "APP-3", "APP-4", "APP-6", "APP-7"]);
      expect(unclaimed.find((row) => row.key === "APP-3")!.claim).toBeNull();
      expect(unclaimed.find((row) => row.key === "APP-2")!.claim).toMatchObject({
        state: "expired",
        actor_session_id: expiredA.ZINN_SESSION_ID,
        actor_thread_id: null,
      });
      expect(unclaimed.find((row) => row.key === "APP-7")!.claim).toMatchObject({
        state: "expired",
        actor_thread_id: THREAD.OPENCODE_SESSION_ID,
      });
      expect(keys(await json([...command, "--unclaimed", "--all-projects"]))).toEqual([
        "APP-2",
        "APP-3",
        "APP-4",
        "APP-6",
        "APP-7",
        "OTHER-1",
      ]);
      expect(keys(await json([...command, "--unclaimed", "--archived"]))).toEqual(["APP-5"]);
      expect(keys(await json([...command, "--unclaimed", "--all"]))).toEqual([
        "APP-2",
        "APP-3",
        "APP-4",
        "APP-5",
        "APP-6",
        "APP-7",
      ]);
      expect(
        keys(
          await json([
            ...command,
            "--unclaimed",
            "--label",
            "focus",
            "--column",
            "Doing",
            "--due-until=20",
          ]),
        ),
      ).toEqual(["APP-2", "APP-3"]);

      const plain = await run([...command, "--unclaimed", "--plain"]);
      expect(plain.stdout).toMatch(
        /Claim by worker \(agent\) …xpired-X \(expired (?:<1m|\d+m) ago\)/,
      );
      expect(plain.stdout).toMatch(
        /Claim by worker \(agent\) …xpired-Y \(expired \d+h(?: \d+m)? ago\)/,
      );
      expect(plain.stdout).toMatch(/…-only-id \(expired \d{3,}h(?: \d+m)? ago\)/);
      expect(plain.stdout.split("\n").find((line) => line.startsWith("APP-3"))).not.toContain(
        "Claim by",
      );
      const piped = await run([...command, "--unclaimed"]);
      const withoutElapsedTimes = (text: string) =>
        text.replace(/\(expired (?:<1m|\d+m|\d+h(?: \d+m)?) ago\)/g, "(expired ago)");
      expect(withoutElapsedTimes(piped.stdout)).toBe(withoutElapsedTimes(plain.stdout));
      const terminal = await runZinnInTerminal([...command, "--unclaimed"], dir, SESSION_A, 200);
      expect(terminal.code, terminal.output).toBe(0);
      const terminalText = stripVTControlCharacters(terminal.output);
      expect(terminalText).toContain("Claim by worker (agent)");
      for (const mark of Object.values(views.glyphs.claimHolder)) {
        expect(terminalText).not.toContain(`${mark.glyph} Claim by`);
      }
      const ordinaryText = await run([...command, "--plain"]);
      expect(ordinaryText.stdout).not.toContain("expired");
      expect(ordinaryText.stdout).toContain("Claimed by worker (agent)");

      for (const conflict of [["--claimed"], ["--claimed-by", "@me"]]) {
        const result = await runZinn([...command, "--unclaimed", ...conflict, "--json"], dir);
        expect(result.code).toBe(1);
        expect(result.stdout).toBe("");
        expect(errorDocumentSchema.parse(JSON.parse(result.stderr)).error).toMatchObject({
          code: "invalid_input",
          details: { argument: "--unclaimed" },
        });
      }
      const repeated = await runZinn([...command, "--unclaimed", "--unclaimed", "--json"], dir);
      expect(repeated.code).toBe(1);
      expect(errorDocumentSchema.parse(JSON.parse(repeated.stderr)).error).toMatchObject({
        code: "invalid_input",
        details: { argument: "--unclaimed" },
      });
      const help = await run([...command.slice(0, 2), "--help"]);
      expect(help.stdout).toContain("--unclaimed");
    }

    expect(keys(await json(["task", "list", "--unclaimed", "--state", "closed"]))).toEqual([
      "APP-6",
    ]);
    expect(keys(await json(["task", "list", "--unclaimed", "--state", "open"]))).toEqual([
      "APP-2",
      "APP-3",
      "APP-4",
      "APP-7",
    ]);
    const first = await run([
      "task",
      "list",
      "--unclaimed",
      "--sort",
      "due",
      "--limit",
      "2",
      "--json",
    ]);
    expect(keys(resultSchemas.TaskList.parse(JSON.parse(first.stdout)))).toEqual([
      "APP-2",
      "APP-3",
    ]);
    expect(first.stderr).toContain("--unclaimed");
    const commandStart = first.stderr.indexOf("zinn task list");
    expect(commandStart).toBeGreaterThanOrEqual(0);
    await Bun.write(join(dir, "settings.json"), JSON.stringify({ defaultProject: "OTHER" }));
    const continuation = await runProcessAsync(
      [
        POSIX_SHELL,
        "-c",
        `zinn() { bun "$ZINN_TEST_CLI" "$@"; }\n${first.stderr.slice(commandStart).trimEnd()}`,
      ],
      { cwd: dir, env: { ...TEST_ENVIRONMENT, ZINN_DIR: dir, ZINN_TEST_CLI: CLI_PATH } },
    );
    expect(continuation.code, continuation.stderr).toBe(0);
    expect(keys(resultSchemas.TaskList.parse(JSON.parse(continuation.stdout)))).toEqual([
      "APP-4",
      "APP-6",
    ]);
    expect(await json(["task", "search", "APP-1", "--unclaimed"])).toEqual([]);
    const exact = await run(["task", "search", "APP-2", "--unclaimed", "--with-matches", "--json"]);
    const exactRows = resultSchemas.TaskSearchResults.parse(JSON.parse(exact.stdout));
    expect(keys(exactRows)).toEqual(["APP-2"]);
    expect(exactRows[0]!.matches).toContainEqual(expect.objectContaining({ field: "key" }));
    const detail = await run(["task", "view", "APP-2"]);
    expect(detail.stdout).toContain(expiredA.ZINN_SESSION_ID);
    expect(detail.stdout).toContain(" expired at ");
    expect(detail.stdout).not.toContain("(expired <1m ago)");
  });
}, 60000);
