import { expect, test } from "bun:test";

import { createBoardRefresh } from "./refresh.ts";

const noop = () => {};

const timer = () => 1 as unknown as ReturnType<typeof setInterval>;

test("an empty session arms no timer and makes no read", async () => {
  let reads = 0;
  let armed = 0;
  const board = createBoardRefresh({
    shown: () => true,
    directory: () => "",
    routed: () => false,
    seconds: () => 60,
    read: async () => {
      reads += 1;
    },
    setInterval: () => {
      armed += 1;
      return timer();
    },
    clearInterval: noop,
  });

  board.arm();
  await board.refresh();

  expect(reads).toBe(0);
  expect(armed).toBe(0);
  board.stop();
});

test("a routed session reads once and arms the interval", async () => {
  let reads = 0;
  let armed = 0;
  const board = createBoardRefresh({
    shown: () => true,
    directory: () => "/work",
    routed: () => true,
    seconds: () => 60,
    read: async () => {
      reads += 1;
    },
    setInterval: () => {
      armed += 1;
      return timer();
    },
    clearInterval: noop,
  });

  await board.refresh();
  board.arm();

  expect(reads).toBe(1);
  expect(armed).toBe(1);
  board.stop();
});

test("a surface that does not show the board arms no timer and makes no read", async () => {
  let reads = 0;
  let armed = 0;
  const board = createBoardRefresh({
    shown: () => false,
    directory: () => "/work",
    routed: () => true,
    seconds: () => 60,
    read: async () => {
      reads += 1;
    },
    setInterval: () => {
      armed += 1;
      return timer();
    },
    clearInterval: noop,
  });

  board.arm();
  await board.refresh();

  expect(reads).toBe(0);
  expect(armed).toBe(0);
  board.stop();
});

test("a forced read calls read once with true while the interval is armed", async () => {
  const flags: Array<boolean> = [];
  let armed = 0;
  const board = createBoardRefresh({
    shown: () => true,
    directory: () => "/work",
    routed: () => true,
    seconds: () => 60,
    read: async (force) => {
      flags.push(force);
    },
    setInterval: () => {
      armed += 1;
      return timer();
    },
    clearInterval: noop,
  });

  board.arm();
  await board.force();

  expect(flags).toEqual([true]);
  expect(armed).toBe(1);
  board.stop();
});

test("a plain refresh calls read with false", async () => {
  const flags: Array<boolean> = [];
  const board = createBoardRefresh({
    shown: () => true,
    directory: () => "/work",
    routed: () => true,
    seconds: () => 60,
    read: async (force) => {
      flags.push(force);
    },
    setInterval: () => timer(),
    clearInterval: noop,
  });

  await board.refresh();

  expect(flags).toEqual([false]);
  board.stop();
});

test("a forced read makes no read and arms no timer when no surface shows the board", async () => {
  const flags: Array<boolean> = [];
  let armed = 0;
  const board = createBoardRefresh({
    shown: () => false,
    directory: () => "/work",
    routed: () => true,
    seconds: () => 60,
    read: async (force) => {
      flags.push(force);
    },
    setInterval: () => {
      armed += 1;
      return timer();
    },
    clearInterval: noop,
  });

  board.arm();
  await board.force();

  expect(flags).toEqual([]);
  expect(armed).toBe(0);
  board.stop();
});

test("a forced read makes no read when the directory is empty", async () => {
  const flags: Array<boolean> = [];
  const board = createBoardRefresh({
    shown: () => true,
    directory: () => "",
    routed: () => true,
    seconds: () => 60,
    read: async (force) => {
      flags.push(force);
    },
    setInterval: () => timer(),
    clearInterval: noop,
  });

  await board.force();

  expect(flags).toEqual([]);
  board.stop();
});

test("a forced read makes no read when no session is routed", async () => {
  const flags: Array<boolean> = [];
  const board = createBoardRefresh({
    shown: () => true,
    directory: () => "/work",
    routed: () => false,
    seconds: () => 60,
    read: async (force) => {
      flags.push(force);
    },
    setInterval: () => timer(),
    clearInterval: noop,
  });

  await board.force();

  expect(flags).toEqual([]);
  board.stop();
});

test("a forced read does not arm or re-arm the interval", async () => {
  const flags: Array<boolean> = [];
  let armed = 0;
  let cleared = 0;
  const board = createBoardRefresh({
    shown: () => true,
    directory: () => "/work",
    routed: () => true,
    seconds: () => 60,
    read: async (force) => {
      flags.push(force);
    },
    setInterval: () => {
      armed += 1;
      return timer();
    },
    clearInterval: () => {
      cleared += 1;
    },
  });

  board.arm();
  await board.force();

  expect(flags).toEqual([true]);
  expect(armed).toBe(1);
  expect(cleared).toBe(0);
  board.stop();
});
