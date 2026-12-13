import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { resolve } from "node:path";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import {
  addIgnoredDir,
  ConfigFileError,
  findIgnoringEntry,
  getSystemConfigPath,
  isDirectoryIgnored,
  loadSystemConfig,
  parseBooleanValue,
  setSystemConfigKey,
} from "./system";
import { setWriter } from "../cli-ui";

describe("system config", () => {
  let home: string;
  let prevXdg: string | undefined;
  let stderr: string;
  let restoreWriter: () => void;

  beforeEach(async () => {
    prevXdg = Bun.env["XDG_CONFIG_HOME"];
    home = await mkdtemp(resolve(tmpdir(), "samecmd-system-"));
    Bun.env["XDG_CONFIG_HOME"] = home;
    stderr = "";
    restoreWriter = setWriter({ writeStdout: () => {}, writeStderr: (t) => (stderr += t) });
  });

  afterEach(async () => {
    restoreWriter();
    if (prevXdg === undefined) delete Bun.env["XDG_CONFIG_HOME"];
    else Bun.env["XDG_CONFIG_HOME"] = prevXdg;
    await rm(home, { recursive: true, force: true });
  });

  test("ignored paths containing ' #' or ': ' survive a write/read round trip", async () => {
    const hashDir = resolve(__dirname, "../../examples/path with #hash");
    const colonDir = "/projects/odd: dir";
    await addIgnoredDir(hashDir);
    await addIgnoredDir(colonDir);
    await setSystemConfigKey("list_on_enter", true);

    const config = await loadSystemConfig();
    expect(config.ignored_dirs).toEqual([hashDir, colonDir]);
    expect(isDirectoryIgnored(hashDir, config)).toBe(true);
    expect(config.list_on_enter).toBe(true);
    expect(stderr).toBe("");
  });

  test("a config.yml that isn't valid YAML is never overwritten", async () => {
    const broken = "list_on_enter: true\nignored_dirs: [unclosed\n";
    await Bun.write(getSystemConfigPath(), broken);

    expect(await loadSystemConfig()).toEqual({});
    expect(stderr).toContain("not valid YAML");
    await expect(setSystemConfigKey("disabled", true)).rejects.toBeInstanceOf(ConfigFileError);
    await expect(addIgnoredDir("/x")).rejects.toBeInstanceOf(ConfigFileError);
    expect(await Bun.file(getSystemConfigPath()).text()).toBe(broken);
  });

  test("wrongly typed values are dropped with a warning", async () => {
    await Bun.write(
      getSystemConfigPath(),
      'disabled: "yes"\nlist_on_enter: true\nignored_dirs:\n  - /ok\n  - { /x: y }\n',
    );
    const config = await loadSystemConfig();
    expect(config).toEqual({ list_on_enter: true, ignored_dirs: ["/ok"] });
    expect(stderr).toContain("disabled, ignored_dirs");
  });

  test("writes leave no temp file behind", async () => {
    await setSystemConfigKey("disabled", true);
    expect(await readdir(resolve(home, "samecmd"))).toEqual(["config.yml"]);
  });

  test("parseBooleanValue accepts true/false spellings and rejects typos", () => {
    for (const v of ["true", "1", "yes", "on", "TRUE"]) expect(parseBooleanValue(v)).toBe(true);
    for (const v of ["false", "0", "no", "off"]) expect(parseBooleanValue(v)).toBe(false);
    for (const v of ["ture", "", "maybe"]) expect(parseBooleanValue(v)).toBeNull();
  });

  test("node-npm/src: a subfolder of an ignored project stays ignored", async () => {
    const root = resolve(__dirname, "../../examples/node-npm");
    await addIgnoredDir(root);
    const config = await loadSystemConfig();

    expect(isDirectoryIgnored(resolve(root, "src"), config, root)).toBe(true);
    expect(findIgnoringEntry(resolve(root, "src"), config, root)).toBe(root);
  });

  test("examples/: ignoring a parent folder doesn't ignore a package with its own root", async () => {
    const parent = resolve(__dirname, "../../examples");
    const pkg = resolve(parent, "node-npm");
    await addIgnoredDir(parent);
    const config = await loadSystemConfig();

    expect(isDirectoryIgnored(parent, config, null)).toBe(true);
    expect(isDirectoryIgnored(pkg, config, pkg)).toBe(false);
  });
});
