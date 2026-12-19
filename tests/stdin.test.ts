import { execFileSync, spawn } from "node:child_process";
import { constants, closeSync, mkdtempSync, openSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

// Supply stdin without touching the real file descriptor 0.
const stdin = vi.hoisted(() => ({ source: "" }));
vi.mock("../src/stdin.js", () => ({ readStdin: () => stdin.source }));

import { run } from "../src/cli.js";
import { FAKE_OPENAI_KEY } from "./fixtures.js";

function capture(fn: () => number): { code: number; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  const log = console.log;
  const error = console.error;
  console.log = (message?: unknown) => out.push(String(message ?? ""));
  console.error = (message?: unknown) => err.push(String(message ?? ""));
  try {
    return { code: fn(), out, err };
  } finally {
    console.log = log;
    console.error = error;
  }
}

describe("scan -", () => {
  it("scans stdin and reports the <stdin> label", () => {
    stdin.source = `TOKEN=${FAKE_OPENAI_KEY}\n`;
    const result = capture(() => run(["scan", "-", "--json"]));
    expect(result.code).toBe(1);
    const report = JSON.parse(result.out.join("\n"));
    expect(report.filesScanned).toBe(1);
    expect(report.leaks).toEqual([{ file: "<stdin>", line: 1, kind: "openai-key", key: "TOKEN" }]);
  });

  it("exits 0 on clean input", () => {
    stdin.source = "PORT=3000\n";
    const result = capture(() => run(["scan", "-"]));
    expect(result.code).toBe(0);
    expect(result.out.join("\n")).toContain("ok  no secrets found");
  });

  it("keeps the machine-readable formats", () => {
    stdin.source = `TOKEN=${FAKE_OPENAI_KEY}\n`;
    const sarif = capture(() => run(["scan", "-", "--sarif"]));
    expect(sarif.code).toBe(1);
    const log = JSON.parse(sarif.out.join("\n"));
    expect(log.runs[0].results[0].locations[0].physicalLocation.artifactLocation.uri).toBe("%3Cstdin%3E");

    const github = capture(() => run(["scan", "-", "--github"]));
    expect(github.code).toBe(1);
    expect(github.out.join("\n")).toContain("::error file=<stdin>,line=1,title=envsentinel::openai-key (TOKEN)");
  });

  it("writes a baseline from stdin findings", () => {
    stdin.source = `TOKEN=${FAKE_OPENAI_KEY}\n`;
    const result = capture(() => run(["scan", "-", "--write-baseline", "-"]));
    expect(result.code).toBe(0);
    const baseline = JSON.parse(result.out.join("\n"));
    expect(baseline.version).toBe(1);
    expect(baseline.leaks).toEqual([
      { file: "<stdin>", kind: "openai-key", key: "TOKEN", hash: expect.stringMatching(/^[0-9a-f]{64}$/) },
    ]);
  });

  it("refuses flags that select files from git or exclude paths", () => {
    const staged = capture(() => run(["scan", "-", "--staged"]));
    expect(staged.code).toBe(1);
    expect(staged.err.join("\n")).toContain("--staged cannot be combined with a scan target");

    const exclude = capture(() => run(["scan", "-", "--exclude", "fixtures"]));
    expect(exclude.code).toBe(1);
    expect(exclude.err.join("\n")).toContain("scan - cannot be combined with --exclude");
  });

  it("still scans a real file named - as ./-", () => {
    const dir = mkdtempSync(join(tmpdir(), "envsentinel-dash-"));
    writeFileSync(join(dir, "-"), `TOKEN=${FAKE_OPENAI_KEY}\n`);
    const result = capture(() => run(["scan", "./-", "--json"], dir));
    expect(result.code).toBe(1);
    expect(JSON.parse(result.out.join("\n")).leaks[0].file).toBe("-");
  });

  it("reads the real content of a file descriptor", async () => {
    const actual = await vi.importActual<typeof import("../src/stdin.js")>("../src/stdin.js");
    const dir = mkdtempSync(join(tmpdir(), "envsentinel-fd-"));
    const path = join(dir, "input.txt");
    writeFileSync(path, "TOKEN=value\n");
    const fd = openSync(path, "r");
    try {
      expect(actual.readStdin(fd)).toBe("TOKEN=value\n");
    } finally {
      closeSync(fd);
    }
  });

  it("retries a non-blocking descriptor instead of failing with EAGAIN", async () => {
    const actual = await vi.importActual<typeof import("../src/stdin.js")>("../src/stdin.js");
    const dir = mkdtempSync(join(tmpdir(), "envsentinel-fifo-"));
    const fifo = join(dir, "input");
    execFileSync("mkfifo", [fifo]);
    // The writer opens its end first (blocking until the reader opens) and
    // only writes after a delay, so the first reads see EAGAIN, not EOF.
    const writer = spawn("sh", ["-c", `exec 3>"${fifo}"; sleep 0.1; printf 'TOKEN=value\\n' >&3`]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const fd = openSync(fifo, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      expect(actual.readStdin(fd)).toBe("TOKEN=value\n");
    } finally {
      closeSync(fd);
      await new Promise<void>((resolve, reject) => {
        writer.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`writer exited ${code}`))));
      });
    }
  });

  it("rejects a second positional", () => {
    const result = capture(() => run(["scan", "-", "."]));
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain("unexpected argument: .");
  });
});
