import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { lstat, mkdir, mkdtemp, readdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setWriter, type Writer } from "../cli-ui";
import {
  assetName,
  compareVersions,
  LATEST_API,
  parseChecksums,
  runUpgrade,
  type UpgradeDeps,
} from "./index";

const RELEASES = "https://github.com/behnamazimi/samecmd/releases";
const ASSET = "samecmd-darwin-arm64";
const NEW_BINARY = new TextEncoder().encode("new binary v0.2.0");

function sha256(bytes: Uint8Array): string {
  return new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
}

/** A fake GitHub: `routes` maps a URL (query string ignored) to a response; anything else is a 404. */
function fakeFetch(routes: Record<string, () => Response>): UpgradeDeps["fetch"] {
  return async (url) => {
    const route = routes[url.split("?")[0]!];
    return route ? route() : new Response("not found", { status: 404 });
  };
}

function redirectTo(version: string): () => Response {
  return () =>
    new Response(null, { status: 302, headers: { location: `${RELEASES}/tag/v${version}` } });
}

function release(
  version: string,
  sums: string,
  binary = NEW_BINARY,
): Record<string, () => Response> {
  return {
    [LATEST_API]: () => Response.json({ tag_name: `v${version}` }),
    [`${RELEASES}/latest`]: redirectTo(version),
    [`${RELEASES}/download/v${version}/SHA256SUMS`]: () => new Response(sums),
    [`${RELEASES}/download/v${version}/${ASSET}`]: () => new Response(binary),
  };
}

let dir: string;
let execPath: string;
let stderr: string[];
let restore: () => void;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "samecmd-upgrade-"));
  execPath = join(dir, "samecmd");
  await Bun.write(execPath, "old binary v0.1.1");
  stderr = [];
  const writer: Writer = { writeStdout: () => {}, writeStderr: (t) => stderr.push(t) };
  restore = setWriter(writer);
});

afterEach(async () => {
  restore();
  await rm(dir, { recursive: true, force: true });
});

function deps(overrides: Partial<UpgradeDeps>): UpgradeDeps {
  return {
    fetch: fakeFetch({}),
    execPath,
    platform: "darwin",
    arch: "arm64",
    currentVersion: "0.1.1",
    probeVersion: async () => "0.2.0\n",
    ...overrides,
  };
}

const goodSums = `${sha256(NEW_BINARY)}  ${ASSET}\n${"0".repeat(64)}  samecmd-linux-x64\n`;

describe("runUpgrade", () => {
  test("replaces the binary with a verified release", async () => {
    const code = await runUpgrade(
      undefined,
      deps({ fetch: fakeFetch(release("0.2.0", goodSums)) }),
    );
    expect(code).toBe(0);
    expect(await Bun.file(execPath).text()).toBe("new binary v0.2.0");
    expect(await readdir(dir)).toEqual(["samecmd"]); // no temp file left behind
    expect(stderr.join("")).toContain("Upgraded samecmd v0.1.1 → v0.2.0");
  });

  test("replaces the real file behind a symlink, not the link", async () => {
    await mkdir(join(dir, "bin"));
    const link = join(dir, "bin", "samecmd");
    await symlink(execPath, link);
    const code = await runUpgrade(
      undefined,
      deps({ execPath: link, fetch: fakeFetch(release("0.2.0", goodSums)) }),
    );
    expect(code).toBe(0);
    expect(await Bun.file(execPath).text()).toBe("new binary v0.2.0");
    expect((await lstat(link)).isSymbolicLink()).toBe(true);
  });

  test("does nothing when already on the latest version", async () => {
    let downloads = 0;
    const routes = release("0.1.1", goodSums);
    const code = await runUpgrade(
      undefined,
      deps({
        fetch: async (url, init) => {
          if (url.includes("/download/")) downloads++;
          return fakeFetch(routes)(url, init);
        },
      }),
    );
    expect(code).toBe(0);
    expect(downloads).toBe(0);
    expect(await Bun.file(execPath).text()).toBe("old binary v0.1.1");
  });

  test("installs the API's latest even when the web redirect is stale", async () => {
    const routes = release("0.2.0", goodSums);
    routes[`${RELEASES}/latest`] = redirectTo("0.1.1"); // GitHub's cached redirect lags
    const code = await runUpgrade(undefined, deps({ fetch: fakeFetch(routes) }));
    expect(code).toBe(0);
    expect(await Bun.file(execPath).text()).toBe("new binary v0.2.0");
  });

  test("falls back to a cache-busted redirect when the API is rate limited", async () => {
    const routes = release("0.2.0", goodSums);
    routes[LATEST_API] = () => new Response("rate limited", { status: 403 });
    const urls: string[] = [];
    const code = await runUpgrade(
      undefined,
      deps({
        fetch: async (url, init) => {
          urls.push(url);
          return fakeFetch(routes)(url, init);
        },
      }),
    );
    expect(code).toBe(0);
    expect(await Bun.file(execPath).text()).toBe("new binary v0.2.0");
    expect(urls.some((u) => /\/releases\/latest\?t=\d+$/.test(u))).toBe(true);
  });

  test("falls back to the redirect when the API is unreachable", async () => {
    const routes = release("0.2.0", goodSums);
    const code = await runUpgrade(
      undefined,
      deps({
        fetch: async (url, init) => {
          if (url === LATEST_API) throw new TypeError("Unable to connect");
          return fakeFetch(routes)(url, init);
        },
      }),
    );
    expect(code).toBe(0);
  });

  test("installs a pinned version, even an older one", async () => {
    const old = new TextEncoder().encode("binary v0.1.0");
    const code = await runUpgrade(
      "v0.1.0",
      deps({
        fetch: fakeFetch(release("0.1.0", `${sha256(old)} *${ASSET}\n`, old)),
        probeVersion: async () => "0.1.0",
      }),
    );
    expect(code).toBe(0);
    expect(await Bun.file(execPath).text()).toBe("binary v0.1.0");
  });

  test("refuses a download whose checksum doesn't match", async () => {
    const tampered = new TextEncoder().encode("tampered");
    const code = await runUpgrade(
      undefined,
      deps({ fetch: fakeFetch(release("0.2.0", goodSums, tampered)) }),
    );
    expect(code).toBe(1);
    expect(stderr.join("")).toContain("Checksum mismatch");
    expect(await Bun.file(execPath).text()).toBe("old binary v0.1.1");
    expect(await readdir(dir)).toEqual(["samecmd"]);
  });

  test("refuses a release without SHA256SUMS", async () => {
    const routes = release("0.2.0", goodSums);
    delete routes[`${RELEASES}/download/v0.2.0/SHA256SUMS`];
    const code = await runUpgrade(undefined, deps({ fetch: fakeFetch(routes) }));
    expect(code).toBe(1);
    expect(stderr.join("")).toContain("has no SHA256SUMS");
    expect(await Bun.file(execPath).text()).toBe("old binary v0.1.1");
  });

  test("refuses when SHA256SUMS doesn't list this platform", async () => {
    const code = await runUpgrade(
      undefined,
      deps({ fetch: fakeFetch(release("0.2.0", `${"0".repeat(64)}  samecmd-linux-x64\n`)) }),
    );
    expect(code).toBe(1);
    expect(stderr.join("")).toContain(`don't list ${ASSET}`);
  });

  test("keeps the old binary when the new one fails its --version check", async () => {
    const code = await runUpgrade(
      undefined,
      deps({ fetch: fakeFetch(release("0.2.0", goodSums)), probeVersion: async () => "" }),
    );
    expect(code).toBe(1);
    expect(stderr.join("")).toContain("didn't start correctly");
    expect(await Bun.file(execPath).text()).toBe("old binary v0.1.1");
    expect(await readdir(dir)).toEqual(["samecmd"]);
  });

  test("never overwrites Bun when running from source", async () => {
    const bun = join(dir, "bun");
    await Bun.write(bun, "the bun runtime");
    const code = await runUpgrade(
      undefined,
      deps({ execPath: bun, fetch: fakeFetch(release("0.2.0", goodSums)) }),
    );
    expect(code).toBe(1);
    expect(await Bun.file(bun).text()).toBe("the bun runtime");
  });

  test("rejects a malformed version argument", async () => {
    expect(await runUpgrade("latest-ish", deps({}))).toBe(1);
    expect(stderr.join("")).toContain("isn't a version number");
  });

  test("reports a network failure instead of throwing", async () => {
    const code = await runUpgrade(
      undefined,
      deps({
        fetch: async () => {
          throw new TypeError("Unable to connect");
        },
      }),
    );
    expect(code).toBe(1);
    expect(stderr.join("")).toContain("Unable to connect");
  });
});

describe("helpers", () => {
  test("assetName matches the release build names", () => {
    expect(assetName("darwin", "arm64")).toBe("samecmd-darwin-arm64");
    expect(assetName("linux", "x64")).toBe("samecmd-linux-x64");
    expect(assetName("win32", "x64")).toBe("samecmd-windows-x64.exe");
    expect(assetName("freebsd", "x64")).toBeNull();
    expect(assetName("linux", "ia32")).toBeNull();
  });

  test("compareVersions compares numerically", () => {
    expect(compareVersions("0.10.0", "0.9.0")).toBeGreaterThan(0);
    expect(compareVersions("0.1.1", "0.1.1")).toBe(0);
    expect(compareVersions("0.1.1", "0.2.0")).toBeLessThan(0);
  });

  test("parseChecksums reads text and binary sha256sum lines", () => {
    const a = "a".repeat(64);
    const b = "B".repeat(64);
    const sums = parseChecksums(
      `${a}  samecmd-linux-x64\n${b} *samecmd-windows-x64.exe\n\ngarbage\n`,
    );
    expect(sums.get("samecmd-linux-x64")).toBe(a);
    expect(sums.get("samecmd-windows-x64.exe")).toBe(b.toLowerCase());
    expect(sums.size).toBe(2);
  });
});

test("a Homebrew install is left for Homebrew to upgrade", async () => {
  const cellar = join(dir, "Cellar/samecmd/0.1.1/bin");
  await mkdir(cellar, { recursive: true });
  await Bun.write(join(cellar, "samecmd"), "old binary v0.1.1");
  const link = join(dir, "samecmd-link");
  await symlink(join(cellar, "samecmd"), link);
  expect(await runUpgrade(undefined, deps({ execPath: link }))).toBe(1);
  expect(stderr.join("")).toContain("brew upgrade samecmd");
  expect(await Bun.file(join(cellar, "samecmd")).text()).toBe("old binary v0.1.1");
});
