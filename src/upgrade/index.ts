import { basename, dirname, join } from "node:path";
import { chmod, realpath, rename, rm } from "node:fs/promises";
import { log } from "../cli-ui";
import { getVersion } from "../constants";

const RELEASES = "https://github.com/behnamazimi/samecmd/releases";

/** Everything `runUpgrade` touches outside its own logic — swapped for fakes in tests. */
export interface UpgradeDeps {
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  execPath: string;
  platform: NodeJS.Platform;
  arch: string;
  currentVersion: string;
  /** Runs `<binary> --version` and returns what it printed. */
  probeVersion: (binary: string) => Promise<string>;
}

export const defaultUpgradeDeps: UpgradeDeps = {
  fetch: (url, init) => fetch(url, init),
  execPath: process.execPath,
  platform: process.platform,
  arch: process.arch,
  currentVersion: getVersion(),
  async probeVersion(binary) {
    const proc = Bun.spawn([binary, "--version"], { stdout: "pipe", stderr: "ignore" });
    const text = await new Response(proc.stdout).text();
    await proc.exited;
    return text;
  },
};

class UpgradeError extends Error {
  constructor(
    message: string,
    readonly detail?: string,
  ) {
    super(message);
  }
}

/** Release asset name for a platform, matching scripts/build-all.sh; null if no build exists. */
export function assetName(platform: NodeJS.Platform, arch: string): string | null {
  const os = { darwin: "darwin", linux: "linux", win32: "windows" }[platform as string];
  if (!os || (arch !== "x64" && arch !== "arm64")) return null;
  return `samecmd-${os}-${arch}${os === "windows" ? ".exe" : ""}`;
}

/** Numeric compare of `x.y.z` versions: negative if a < b, 0 if equal, positive if a > b. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** Parses `sha256sum` output (`<hash>  <name>`, or `<hash> *<name>` in binary mode) into name → hash. */
export function parseChecksums(text: string): Map<string, string> {
  const sums = new Map<string, string>();
  for (const line of text.split("\n")) {
    const match = line.trim().match(/^([0-9a-f]{64})\s+\*?(.+)$/i);
    if (match) sums.set(match[2]!, match[1]!.toLowerCase());
  }
  return sums;
}

export const LATEST_API = "https://api.github.com/repos/behnamazimi/samecmd/releases/latest";

async function latestVersion(deps: UpgradeDeps): Promise<string> {
  // The REST API is current within a minute of a release, but allows 60 anonymous
  // requests an hour per IP; past that (or offline), fall back to the web redirect.
  try {
    const res = await deps.fetch(LATEST_API, {
      headers: { accept: "application/vnd.github+json" },
    });
    if (res.ok) {
      const tag = ((await res.json()) as { tag_name?: unknown }).tag_name;
      const version = typeof tag === "string" ? tag.match(/^v(\d+\.\d+\.\d+)$/)?.[1] : undefined;
      if (version) return version;
    }
  } catch {
    // fall through to the redirect
  }

  // /releases/latest redirects to /releases/tag/vX.Y.Z. GitHub caches that redirect
  // per URL for a long time after a release, so a unique query string bypasses it.
  const res = await deps.fetch(`${RELEASES}/latest?t=${Date.now()}`, { redirect: "manual" });
  const version = res.headers.get("location")?.match(/\/tag\/v([^/]+)$/)?.[1];
  if (!version) throw new UpgradeError("Couldn't find the latest samecmd release on GitHub.");
  return version;
}

async function download(deps: UpgradeDeps, url: string, what: string): Promise<Uint8Array> {
  const res = await deps.fetch(url);
  if (!res.ok) throw new UpgradeError(`Couldn't download ${what} (HTTP ${res.status}).`, url);
  return new Uint8Array(await res.arrayBuffer());
}

/**
 * Replaces the running samecmd binary with a release from GitHub: downloads it next to the
 * current binary, checks it against the release's SHA256SUMS, runs `--version` on it, then
 * renames it into place. Any failure before the rename leaves the current binary untouched.
 */
export async function runUpgrade(
  requested?: string,
  deps: UpgradeDeps = defaultUpgradeDeps,
): Promise<number> {
  let tmp: string | null = null;
  try {
    // Running from source, execPath is Bun itself, which must never be overwritten.
    if (!basename(deps.execPath).toLowerCase().startsWith("samecmd")) {
      throw new UpgradeError(
        "samecmd upgrade only updates an installed samecmd binary.",
        "You're running from source: update with git pull instead.",
      );
    }

    // Resolve symlinks so the real file is replaced, not a link pointing at it.
    const binary = await realpath(deps.execPath);
    if (binary.includes("/Cellar/")) {
      throw new UpgradeError(
        "This samecmd was installed with Homebrew, so Homebrew has to upgrade it.",
        "Run: brew upgrade samecmd",
      );
    }

    const asset = assetName(deps.platform, deps.arch);
    if (!asset) {
      throw new UpgradeError(`No samecmd build exists for ${deps.platform}-${deps.arch}.`);
    }

    const target = requested?.replace(/^v/, "");
    if (target !== undefined && !/^\d+\.\d+\.\d+$/.test(target)) {
      throw new UpgradeError(
        `'${requested}' isn't a version number.`,
        "Example: samecmd upgrade 0.2.0",
      );
    }

    const version = target ?? (await latestVersion(deps));
    const current = deps.currentVersion;
    if (target === undefined ? compareVersions(current, version) >= 0 : current === version) {
      log.success(
        `samecmd v${current} is already ${target === undefined ? "the latest" : "installed"}.`,
      );
      return 0;
    }

    const base = `${RELEASES}/download/v${version}`;
    const sumsRes = await deps.fetch(`${base}/SHA256SUMS`);
    if (sumsRes.status === 404) {
      throw new UpgradeError(
        `Release v${version} has no SHA256SUMS, so it can't be verified. Nothing was installed.`,
        "Releases from before checksums were added can't be installed with samecmd upgrade.",
      );
    }
    if (!sumsRes.ok) {
      throw new UpgradeError(`Couldn't download the release checksums (HTTP ${sumsRes.status}).`);
    }
    const sums = parseChecksums(await sumsRes.text());
    const expected = sums.get(asset);
    if (!expected) {
      throw new UpgradeError(
        `The v${version} checksums don't list ${asset}, so nothing was installed.`,
      );
    }

    log.note(`Downloading samecmd v${version} (${asset})...`);
    const bytes = await download(deps, `${base}/${asset}`, asset);
    const actual = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
    if (actual !== expected) {
      throw new UpgradeError(
        `Checksum mismatch for ${asset}, so nothing was installed.`,
        `Expected ${expected}, got ${actual}.`,
      );
    }

    const isWindows = deps.platform === "win32";
    // Same directory as the binary, so the final rename stays on one filesystem (atomic).
    tmp = join(dirname(binary), `.samecmd-upgrade-${process.pid}${isWindows ? ".exe" : ""}`);
    try {
      await Bun.write(tmp, bytes);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === "EACCES" || code === "EPERM") {
        throw new UpgradeError(
          `Can't write to ${dirname(binary)}.`,
          "Re-run with permission to write there, e.g. sudo samecmd upgrade",
        );
      }
      throw e;
    }
    await chmod(tmp, 0o755);

    const probed = (await deps.probeVersion(tmp)).trim();
    if (probed !== version) {
      throw new UpgradeError(
        `The downloaded binary didn't start correctly (it reported '${probed || "nothing"}'), so nothing was installed.`,
      );
    }

    if (isWindows) {
      // Windows can't replace a running .exe, but it can rename one out of the way.
      await rm(`${binary}.old`, { force: true });
      await rename(binary, `${binary}.old`);
      try {
        await rename(tmp, binary);
      } catch (e) {
        await rename(`${binary}.old`, binary); // put the working binary back
        throw e;
      }
    } else {
      await rename(tmp, binary);
    }
    tmp = null;

    log.success(`Upgraded samecmd v${current} → v${version}.`);
    log.note("Open a new terminal to pick up any changes to the shell hook.");
    return 0;
  } catch (e) {
    if (e instanceof UpgradeError) {
      log.error(e.message, e.detail);
    } else {
      log.error(`Upgrade failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    return 1;
  } finally {
    if (tmp) await rm(tmp, { force: true });
  }
}
