import type { Runner } from "../runner.ts";
import type { EnergyArguments } from "./args.ts";

import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { parseArguments } from "./args.ts";
import { CREATE_TITLE } from "./commands.ts";
import {
  BENCHDOWN_VERSION,
  buildBenchdownArguments,
  checkBenchdownVersion,
  createEnergyWorkloads,
  energyWorkloadLabel,
  energyWorkloadPlan,
} from "./energy.ts";
import { fixtureDatabasePath, fixtureSpec } from "./setup.ts";

function planFor(args: Array<string>) {
  const parsed = parseArguments(args);
  if (parsed.kind !== "energy") {
    throw new Error(`Expected energy arguments, got ${parsed.kind}`);
  }
  return energyWorkloadPlan(parsed).map(energyWorkloadLabel);
}

function defaults(): EnergyArguments {
  const parsed = parseArguments(["energy", "0.44.0"]);
  if (parsed.kind !== "energy") {
    throw new Error("Expected energy arguments");
  }
  return parsed;
}

test("the default plan is node plus four commands at 100 and list at 10000", () => {
  expect(planFor(["energy", "0.44.0"])).toEqual([
    "node",
    "list@100",
    "list-json@100",
    "view@100",
    "create@100",
    "list@10000",
  ]);
  expect(defaults().rounds).toBe(5);
});

test("command and size overrides make a cross product plus node", () => {
  expect(planFor(["energy", "0.44.0", "--commands", "view,list", "--sizes", "100,1000"])).toEqual([
    "node",
    "list@100",
    "list@1000",
    "view@100",
    "view@1000",
  ]);
});

test("each workload's prepare leaves only a fresh fixture copy in the scratch folder", () => {
  const root = mkdtempSync(path.join(tmpdir(), "zinn energy-"));
  try {
    const scratch = path.join(root, "runs", "energy", "dir");
    const fixtures = path.join(root, "fixtures");
    const [node, list] = createEnergyWorkloads({
      plan: [
        { command: undefined, size: undefined },
        { command: "list", size: 100 },
      ],
      fixturesDirectory: fixtures,
      scratch,
      cliIndex: "/cli/index.js",
      nodePath: "/bin/node",
    });
    const fixture = fixtureDatabasePath(fixtures, fixtureSpec(100, true).name);
    mkdirSync(path.dirname(fixture), { recursive: true });
    writeFileSync(fixture, "fixture");
    const database = path.join(scratch, "data", "zinn.sqlite");
    mkdirSync(path.dirname(database), { recursive: true });
    writeFileSync(database, "changed by the previous block");
    writeFileSync(`${database}-wal`, "left behind");

    expect(Bun.spawnSync(["/bin/sh", "-c", list!.prepare]).exitCode).toBe(0);
    expect(readFileSync(database, "utf8")).toBe("fixture");
    expect(existsSync(`${database}-wal`)).toBe(false);

    expect(Bun.spawnSync(["/bin/sh", "-c", node!.prepare]).exitCode).toBe(0);
    expect(existsSync(database)).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("benchdown gets one name, prepare and command per workload and only the fixed environment", () => {
  const parsed = defaults();
  const workloads = createEnergyWorkloads({
    plan: energyWorkloadPlan(parsed),
    fixturesDirectory: "/cache/fixtures",
    scratch: "/cache/runs/energy/dir",
    cliIndex: "/cli/index.js",
    nodePath: "/bin/node",
  });
  const args = buildBenchdownArguments({
    parsed,
    workloads,
    environment: { PATH: "/bin", HOME: "/home", ZINN_DIR: "/cache/runs/energy/dir" },
    workDirectory: "/cache",
    outputDirectory: "/record/benchdown",
  });
  const separator = args.indexOf("--");
  const names = args.filter((argument) => argument.startsWith("--command-name="));
  expect(names).toEqual(workloads.map((workload) => `--command-name=${workload.label}`));
  expect(args.filter((argument) => argument.startsWith("--prepare="))).toHaveLength(names.length);
  expect(args.slice(separator + 1)).toHaveLength(names.length);
  expect(args).toContain("--env-clear");
  expect(args.filter((argument) => argument.startsWith("--env="))).toEqual([
    "--env=PATH=/bin",
    "--env=HOME=/home",
    "--env=ZINN_DIR=/cache/runs/energy/dir",
  ]);
  expect(args.at(separator + 5)).toBe(
    `/bin/node /cli/index.js task create BNCH --title '${CREATE_TITLE}'`,
  );
});

test("only the pinned benchdown version is accepted", async () => {
  const reporting = (stdout: string): Runner => ({
    capture: async () => ({ exitCode: 0, stdout, stderr: "" }),
    interactive: async () => {
      throw new Error("not used");
    },
    spawn: () => {
      throw new Error("not used");
    },
    pipe: () => {
      throw new Error("not used");
    },
  });
  const installed = () => "/bin/benchdown";
  await checkBenchdownVersion(reporting(`benchdown ${BENCHDOWN_VERSION}\n`), installed);
  expect(checkBenchdownVersion(reporting("benchdown 0.1.0\n"), installed)).rejects.toThrow("0.1.0");
  expect(checkBenchdownVersion(reporting(""), () => null)).rejects.toThrow(BENCHDOWN_VERSION);
});
