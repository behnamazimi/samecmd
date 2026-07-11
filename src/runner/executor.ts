export interface ExecutedProcess {
  exited: Promise<number>;
  kill(): void;
}

export interface ProcessExecutor {
  spawn(command: string, opts: { cwd: string }): ExecutedProcess;
}

export const bunProcessExecutor: ProcessExecutor = {
  spawn(command, { cwd }) {
    const proc = Bun.spawn(["sh", "-c", command], {
      cwd,
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    });
    return { exited: proc.exited, kill: () => proc.kill() };
  },
};
