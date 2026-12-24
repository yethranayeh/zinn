import { join, resolve } from "node:path";
import ts from "typescript";

import { listWorkingTreeFiles } from "./package-fixture.ts";

const repositoryDirectory = join(import.meta.dir, "..");
const project = process.argv[2];
const inspectorDirectory = "integrations/opencode/inspector/";
const psychoscriptDirectory = `${inspectorDirectory}psychoscript/`;
const codexDirectory = "integrations/codex/";
// Claude Code plugins type-check against the running engine's declarations: bun run claude-code:check.
const claudeCodeDirectory = "integrations/claude-code/";

type Project = {
  directory: string;
  owns: (path: string) => boolean;
};

const rootProject: Project = {
  directory: repositoryDirectory,
  owns: (path) =>
    !path.startsWith("docs/") &&
    !path.startsWith(inspectorDirectory) &&
    !path.startsWith(codexDirectory) &&
    !path.startsWith(claudeCodeDirectory),
};
const inspectorProject: Project = {
  directory: join(repositoryDirectory, inspectorDirectory),
  owns: (path) => path.startsWith(inspectorDirectory) && !path.startsWith(psychoscriptDirectory),
};
const psychoscriptProject: Project = {
  directory: join(repositoryDirectory, psychoscriptDirectory),
  owns: (path) => path.startsWith(psychoscriptDirectory),
};
const namedProjects: Record<string, Array<Project>> = {
  [inspectorDirectory.slice(0, -1)]: [inspectorProject, psychoscriptProject],
  [codexDirectory.slice(0, -1)]: [
    {
      directory: join(repositoryDirectory, codexDirectory),
      owns: (path) => path.startsWith(codexDirectory),
    },
  ],
};

let projects: Array<Project>;
if (project === undefined) {
  projects = [rootProject];
} else {
  const named = namedProjects[project];
  if (named === undefined) {
    throw new Error(`Unknown TypeScript project: ${project}`);
  }
  projects = named;
}

const sourceFiles = listWorkingTreeFiles(repositoryDirectory).filter((path) =>
  /\.(?:[cm]?ts|tsx)$/.test(path),
);
let failed = false;

for (const { directory, owns } of projects) {
  const configPath = join(directory, "tsconfig.json");
  const config = ts.readConfigFile(configPath, ts.sys.readFile);
  const files = sourceFiles.filter(owns).map((path) => join(repositoryDirectory, path));
  const configuredFiles: Array<string> = Array.isArray(config.config?.files)
    ? config.config.files.map((path: string) => resolve(directory, path))
    : [];
  const parsed = ts.parseJsonConfigFileContent(
    { ...config.config, files: [...configuredFiles, ...files], include: [] },
    ts.sys,
    directory,
  );
  const program = ts.createProgram(parsed.fileNames, parsed.options);
  const diagnostics = [
    ...(config.error ? [config.error] : []),
    ...parsed.errors,
    ...ts.getPreEmitDiagnostics(program),
  ];
  if (diagnostics.length > 0) {
    failed = true;
    console.error(
      ts.formatDiagnosticsWithColorAndContext(diagnostics, {
        getCanonicalFileName: (path) => path,
        getCurrentDirectory: () => repositoryDirectory,
        getNewLine: () => "\n",
      }),
    );
  }
}

if (failed) {
  process.exitCode = 1;
}
