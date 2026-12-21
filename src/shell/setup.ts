import { homedir } from "node:os";
import { join } from "node:path";
import { log } from "../cli-ui";
import type { ShellType } from "./init";

/** bash login shells read the first of these that exists, and only that one. */
const BASH_LOGIN_FILES = [".bash_profile", ".bash_login", ".profile"];

export function fishConfigFile(home = homedir()): string {
  return join(Bun.env.XDG_CONFIG_HOME || join(home, ".config"), "fish", "config.fish");
}

/** Every file setup may have written to; teardown cleans them all. */
const ALL_RC_FILES = [
  ...[".zshrc", ".bashrc", ...BASH_LOGIN_FILES].map((f) => join(homedir(), f)),
  fishConfigFile(),
];

/**
 * The file bash setup should write to. macOS terminals start login shells, which
 * read the first existing login file (never ~/.bashrc unless that file sources it),
 * so on darwin write there — creating ~/.bash_profile only when none exists, since
 * a new ~/.bash_profile would stop bash from reading an existing ~/.profile.
 */
export async function bashRcFile(
  platform: string = process.platform,
  home = homedir(),
): Promise<string> {
  const bashrc = join(home, ".bashrc");
  if (platform !== "darwin") return bashrc;
  for (const name of BASH_LOGIN_FILES) {
    const path = join(home, name);
    let text: string;
    try {
      text = await Bun.file(path).text();
    } catch {
      continue;
    }
    const sourcesBashrc = text
      .split("\n")
      .some((line) => !line.trim().startsWith("#") && line.includes(".bashrc"));
    return sourcesBashrc ? bashrc : path;
  }
  return join(home, ".bash_profile");
}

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
  if (shell.endsWith("fish")) return "fish";
  return null;
}

export async function runTeardown(rcFilesOverride?: string[]): Promise<void> {
  const rcFiles = rcFilesOverride ?? ALL_RC_FILES;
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

  const defaultRcFile = {
    zsh: async () => join(homedir(), ".zshrc"),
    bash: () => bashRcFile(),
    fish: async () => fishConfigFile(),
  }[shell];
  const rcFile = rcFileOverride ?? (await defaultRcFile());
  // Fish reads config.fish for scripts too, where samecmd's functions have no place.
  const initLine =
    shell === "fish"
      ? "status is-interactive; and samecmd init fish | source"
      : `eval "$(samecmd init ${shell})"`;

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
  log.line(`Run:  source ${rcFile}   (or open a new terminal)`);
  log.line("Then cd into a project and run: samecmd list");
}
