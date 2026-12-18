// Run with `bun run test:node`: Bun cannot load node:sqlite, so this file is not a bun test.
import { test } from "node:test";

import { defineContractChecks } from "./contract.ts";
import * as adapter from "./node.ts";

defineContractChecks(test, adapter);
