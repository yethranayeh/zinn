import { expect, test } from "bun:test";

import { isRpcUnavailable, retryRpcUnavailable } from "./rpc-retry.ts";

const unavailable = { type: "rpc.unavailable", message: "RPC is unavailable: zinn.snapshot" };

test("recognizes the host's unavailable RPC rejection", () => {
  expect(isRpcUnavailable(unavailable)).toBe(true);
  expect(isRpcUnavailable(new Error("RPC is unavailable: zinn.snapshot"))).toBe(false);
  expect(isRpcUnavailable({ type: "rpc.internal", message: "RPC call failed" })).toBe(false);
  expect(isRpcUnavailable(undefined)).toBe(false);
});

test("retries unavailable RPC calls with the configured delays", async () => {
  let calls = 0;
  const waits: Array<number> = [];
  const value = await retryRpcUnavailable(
    async () => {
      calls += 1;
      if (calls < 3) {
        throw unavailable;
      }
      return "board";
    },
    {
      delaysMs: [10, 20, 30],
      wait: async (ms) => {
        waits.push(ms);
      },
    },
  );

  expect(value).toBe("board");
  expect(calls).toBe(3);
  expect(waits).toEqual([10, 20]);
});

test("gives up after the retry delays are exhausted", async () => {
  let calls = 0;
  const waits: Array<number> = [];
  let caught: unknown;
  try {
    await retryRpcUnavailable(
      async () => {
        calls += 1;
        throw unavailable;
      },
      {
        delaysMs: [10, 20],
        wait: async (ms) => {
          waits.push(ms);
        },
      },
    );
  } catch (error) {
    caught = error;
  }

  expect(caught).toBe(unavailable);
  expect(calls).toBe(3);
  expect(waits).toEqual([10, 20]);
});

test("does not retry other failures", async () => {
  let calls = 0;
  let waits = 0;
  const failure = { type: "rpc.internal", message: "RPC call failed" };
  let caught: unknown;
  try {
    await retryRpcUnavailable(
      async () => {
        calls += 1;
        throw failure;
      },
      {
        wait: async () => {
          waits += 1;
        },
      },
    );
  } catch (error) {
    caught = error;
  }

  expect(caught).toBe(failure);
  expect(calls).toBe(1);
  expect(waits).toBe(0);
});
