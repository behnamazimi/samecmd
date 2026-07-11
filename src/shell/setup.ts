import { homedir } from "node:os";
import { join } from "node:path";
import { log } from "../cli-ui";

type ShellType = "zsh" | "bash";

const RC_FILES: Record<ShellType, string> = {
  zsh: join(homedir(), ".zshrc"),
  bash: join(homedir(), ".bashrc"),
};

const INSTALLED_MARKER = "samecmd init";
const BLOCK_COMMENT_MARKER = "samecmd — universal";

function isSamecmdLine(line: string): boolean {
  return line.includes(INSTALLED_MARKER) || line.includes(BLOCK_COMMENT_MARKER);
}

function isInstalledIn(content: string): boolean {
  return content.includes(INSTALLED_MARKER);
}

function detectShell(): ShellType | null {
  const shell = Bun.env.SHELL ?? "";
  if (shell.endsWith("zsh")) return "zsh";
  if (shell.endsWith("bash")) return "bash";
  return null;
}

export async function runTeardown(rcFilesOverride?: string[]): Promise<void> {
  const rcFiles = rcFilesOverride ?? Object.values(RC_FILES);
  let removed = false;

  for (const rcFile of rcFiles) {
    let content: string;
    try {
      content = await Bun.file(rcFile).text();
    } catch {
      continue;
    }
    if (!isInstalledIn(content)) continue;

    const cleaned =
      content
        .split("\n")
        .filter((line) => !isSamecmdLine(line))
        .join("\n")
        .replace(/\n{3,}/g, "\n\n")
        .trimEnd() + "\n";

    await Bun.write(rcFile, cleaned);
    log.line(`Removed samecmd from ${rcFile}.`);
    removed = true;
  }

  if (!removed) log.line("samecmd init line not found in any shell rc file.");
}

export async function runSetup(rcFileOverride?: string): Promise<void> {
  const shell = detectShell();
  if (!shell) {
    log.error(
      `Could not detect shell from $SHELL (got: ${Bun.env.SHELL ?? "(unset)"}).`,
      `Run manually: add  eval "$(samecmd init zsh)"  to your shell rc file.`,
    );
    process.exit(1);
  }

  const rcFile = rcFileOverride ?? RC_FILES[shell];
  const initLine = `eval "$(samecmd init ${shell})"`;

  let existing = "";
  try {
    existing = await Bun.file(rcFile).text();
  } catch {
    // rc file doesn't exist yet — will be created
  }

  if (isInstalledIn(existing)) {
    log.line(`Already set up in ${rcFile}.`);
    return;
  }

  const separator = existing.endsWith("\n") ? "" : "\n";
  const block = `\n# samecmd — universal project commands (https://github.com/behnamazimi/samecmd)\n${initLine}\n`;
  await Bun.write(rcFile, `${existing}${separator}${block}`);

  log.line(`Added to ${rcFile}.`);
  log.line(`Run:  source ${rcFile}`);
}
