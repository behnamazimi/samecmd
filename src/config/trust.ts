import { resolve } from "node:path";
import { ConfigFileError, getSystemConfigDir, writeFileAtomic } from "./system";

/**
 * Trust state for a project's samecmd.yml, keyed by absolute path.
 *
 * - `distrusted`: no decision recorded → running a command prompts for approval.
 * - `trusted`:   approved, and the file is unchanged since → commands are applied.
 * - `changed`:   was trusted, but the file content differs now → re-approval required.
 * - `blocked`:   the user ran `distrust` (reviewed and declined) → commands are still
 *                listed/registered (flagged as distrusted) and still prompt for
 *                approval on run, same as `distrusted`. It records an explicit "no"
 *                rather than silently suppressing execution.
 *
 * `trust` and `distrust` toggle between `trusted` and `blocked`; either one can be
 * flipped by running the other. Only samecmd.yml-sourced commands are gated —
 * common commands (npm/cargo/make passthroughs) are always safe.
 */
export type TrustState = "trusted" | "distrusted" | "changed" | "blocked";

type TrustEntry = { status: "trusted"; hash: string } | { status: "blocked" };
type TrustStore = Record<string, TrustEntry>;

export function getTrustStorePath(): string {
  return resolve(getSystemConfigDir(), "trust.json");
}

export function hashConfigContent(content: string): string {
  return new Bun.CryptoHasher("sha256").update(content).digest("hex");
}

/** Throws ConfigFileError when trust.json exists but can't be parsed. */
async function readTrustStore(): Promise<TrustStore> {
  const file = Bun.file(getTrustStorePath());
  if (!(await file.exists())) return {};
  let data: { trusted?: Record<string, TrustEntry | string> };
  try {
    data = (await file.json()) as typeof data;
  } catch {
    throw new ConfigFileError(`${getTrustStorePath()} is not valid JSON.`);
  }
  const raw = data?.trusted ?? {};
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new ConfigFileError(`${getTrustStorePath()} has an unexpected shape.`);
  }
  // Tolerate the older shape where the value was just the hash string.
  const store: TrustStore = {};
  for (const [path, entry] of Object.entries(raw)) {
    store[path] = typeof entry === "string" ? { status: "trusted", hash: entry } : entry;
  }
  return store;
}

/** Lenient read: an unreadable store means nothing is trusted, which fails safe. */
export async function loadTrustStore(): Promise<TrustStore> {
  try {
    return await readTrustStore();
  } catch (e) {
    if (e instanceof ConfigFileError) return {};
    throw e;
  }
}

/** Read-modify-write that refuses to overwrite (and so wipe) a store it couldn't parse. */
async function updateTrustStore(update: (store: TrustStore) => void): Promise<void> {
  let store: TrustStore;
  try {
    store = await readTrustStore();
  } catch (e) {
    if (e instanceof ConfigFileError) {
      throw new ConfigFileError(`${e.message} Fix or delete it, then try again.`);
    }
    throw e;
  }
  update(store);
  await writeFileAtomic(
    getTrustStorePath(),
    JSON.stringify({ version: 1, trusted: store }, null, 2) + "\n",
  );
}

export async function getTrustState(configPath: string, content: string): Promise<TrustState> {
  const store = await loadTrustStore();
  const entry = store[configPath];
  if (!entry) return "distrusted";
  if (entry.status === "blocked") return "blocked";
  return entry.hash === hashConfigContent(content) ? "trusted" : "changed";
}

export async function trustConfig(configPath: string, content: string): Promise<void> {
  await updateTrustStore((store) => {
    store[configPath] = { status: "trusted", hash: hashConfigContent(content) };
  });
}

/**
 * Distrust (`samecmd distrust`): record a persistent "no" so this config's commands
 * are ignored and the user is never prompted for it again. Flipped by `trustConfig`.
 */
export async function distrustConfig(configPath: string): Promise<void> {
  await updateTrustStore((store) => {
    store[configPath] = { status: "blocked" };
  });
}
