/** The POSIX shell for tests that run a command as a user's shell would. Windows uses the `sh` on PATH, such as the one Git installs. */
export const POSIX_SHELL = process.platform === "win32" ? (Bun.which("sh") ?? "sh") : "/bin/sh";
