import { describe, test, expect, afterEach } from "bun:test";
import {
  output,
  log,
  renderCommandTable,
  formatTrustWarning,
  setWriter,
  type Writer,
  formatRunHeader,
} from "./cli-ui";
import type { ResolvedCommand } from "./project/resolve";
import type { EvaluatedTrustSource } from "./trust/source";

function captureWriter() {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const writer: Writer = {
    writeStdout: (t) => stdout.push(t),
    writeStderr: (t) => stderr.push(t),
  };
  return { writer, stdout, stderr };
}

describe("output/log writer seam", () => {
  let restore: (() => void) | null = null;

  afterEach(() => {
    restore?.();
    restore = null;
  });

  test("output writes to stdout only", () => {
    const { writer, stdout, stderr } = captureWriter();
    restore = setWriter(writer);

    output("x");

    expect(stdout).toEqual(["x\n"]);
    expect(stderr).toEqual([]);
  });

  test("log.error writes exactly two lines to stderr, nothing to stdout", () => {
    const { writer, stdout, stderr } = captureWriter();
    restore = setWriter(writer);

    log.error("msg", "detail");

    expect(stderr).toHaveLength(2);
    expect(stdout).toEqual([]);
  });
});

describe("renderCommandTable", () => {
  test("aligns the cmd column across different-length names", () => {
    const commands: ResolvedCommand[] = [
      { name: "dev", cmd: "npm run dev", source: "common", origin: "catalog" },
      { name: "build", cmd: "npm run build", source: "common", origin: "catalog" },
    ];

    const rendered = renderCommandTable(commands, null, null);
    const lines = rendered.split("\n");

    const devCmdCol = lines[0]!.indexOf("npm run dev");
    const buildCmdCol = lines[1]!.indexOf("npm run build");
    expect(devCmdCol).toBe(buildCmdCol);
  });
});

describe("formatRunHeader", () => {
  test("shows the resolved command", () => {
    expect(formatRunHeader("1.0.0", "pnpm test --watch")).toContain("pnpm test --watch");
  });

  test("shows only the first line of a multi-line body", () => {
    const header = formatRunHeader("1.0.0", "set -e\nnode migrate.js");
    expect(header).toContain("set -e …");
    expect(header).not.toContain("migrate.js");
  });
});

describe("formatTrustWarning", () => {
  function makeSource(label: string): EvaluatedTrustSource {
    return {
      origin: "config",
      label,
      path: `/tmp/${label}`,
      content: "",
      trust: "distrusted",
      accepted: [],
      skipped: [],
    };
  }

  test("names one affected source", () => {
    const warning = formatTrustWarning({
      configSource: makeSource("samecmd.yml"),
      scriptsSource: null,
    });
    expect(warning).toContain("Commands from samecmd.yml aren't trusted yet");
  });

  test("names both affected sources", () => {
    const warning = formatTrustWarning({
      configSource: makeSource("samecmd.yml"),
      scriptsSource: makeSource("package.json"),
    });
    expect(warning).toContain("Commands from samecmd.yml and package.json aren't trusted yet");
  });
});
