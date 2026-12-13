import type { ProcessExecutor } from "./executor";

export function createFakeExecutor(exitCode: number) {
  let killed = false;
  const calls: Array<{
    command: string;
    args: string[];
    cwd: string;
    env?: Record<string, string | undefined>;
  }> = [];
  const executor: ProcessExecutor = {
    spawn(command, args, opts) {
      calls.push({ command, args, cwd: opts.cwd, env: opts.env });
      return {
        exited: Promise.resolve(exitCode),
        kill: () => {
          killed = true;
        },
      };
    },
  };
  return { executor, calls, wasKilled: () => killed };
}
