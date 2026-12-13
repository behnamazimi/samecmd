import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import {
  getTrustState,
  trustConfig,
  distrustConfig,
  hashConfigContent,
  getTrustStorePath,
} from "./trust";
import { resolve } from "node:path";
import { ConfigFileError } from "./system";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";

describe("trust store", () => {
  let home: string;
  let prevXdg: string | undefined;

  beforeEach(async () => {
    prevXdg = Bun.env["XDG_CONFIG_HOME"];
    home = await mkdtemp(resolve(tmpdir(), "samecmd-trust-unit-"));
    Bun.env["XDG_CONFIG_HOME"] = home;
  });

  afterEach(async () => {
    if (prevXdg === undefined) delete Bun.env["XDG_CONFIG_HOME"];
    else Bun.env["XDG_CONFIG_HOME"] = prevXdg;
    await rm(home, { recursive: true, force: true });
  });

  const path = "/some/project/samecmd.yml";
  const content = "commands:\n  dev: echo hi\n";

  test("stores the trust file inside XDG_CONFIG_HOME/samecmd", () => {
    expect(getTrustStorePath()).toBe(resolve(home, "samecmd", "trust.json"));
  });

  test("distrusted by default", async () => {
    expect(await getTrustState(path, content)).toBe("distrusted");
  });

  test("trusted after trustConfig with unchanged content", async () => {
    await trustConfig(path, content);
    expect(await getTrustState(path, content)).toBe("trusted");
  });

  test("changed when content differs from what was trusted", async () => {
    await trustConfig(path, content);
    expect(await getTrustState(path, content + "  build: echo bye\n")).toBe("changed");
  });

  test("distrustConfig marks the config blocked regardless of content", async () => {
    await distrustConfig(path);
    expect(await getTrustState(path, content)).toBe("blocked");
    expect(await getTrustState(path, content + "changed")).toBe("blocked");
  });

  test("trust and never (blocked) flip each other", async () => {
    await distrustConfig(path);
    expect(await getTrustState(path, content)).toBe("blocked");

    await trustConfig(path, content);
    expect(await getTrustState(path, content)).toBe("trusted");

    await distrustConfig(path);
    expect(await getTrustState(path, content)).toBe("blocked");
  });

  test("hash is stable and content-sensitive", () => {
    expect(hashConfigContent(content)).toBe(hashConfigContent(content));
    expect(hashConfigContent(content)).not.toBe(hashConfigContent(content + " "));
  });

  test("an unparseable trust.json is treated as untrusted and never overwritten", async () => {
    const broken = '{"version": 1, "trusted": {';
    await Bun.write(getTrustStorePath(), broken);

    expect(await getTrustState(path, content)).toBe("distrusted");
    await expect(trustConfig(path, content)).rejects.toBeInstanceOf(ConfigFileError);
    await expect(distrustConfig(path)).rejects.toBeInstanceOf(ConfigFileError);
    expect(await Bun.file(getTrustStorePath()).text()).toBe(broken);
  });
});
