export interface ExecutedProcess {
  exited: Promise<number>;
  kill(): void;
}

export interface ProcessExecutor {
  /** `args` are passed as sh positional parameters ($1, $2, …), never re-parsed as shell code. */
  spawn(
    script: string,
    args: string[],
    opts: { cwd: string; env?: Record<string, string | undefined> },
  ): ExecutedProcess;
}

export const bunProcessExecutor: ProcessExecutor = {
  spawn(script, args, { cwd, env }) {
    const proc = Bun.spawn(["sh", "-c", script, "sh", ...args], {
      cwd,
      env,
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    });
    return { exited: proc.exited, kill: () => proc.kill() };
  },
};
