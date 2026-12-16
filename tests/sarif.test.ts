import { describe, expect, it } from "vitest";
import { sarifFromLeaks } from "../src/sarif.js";
import type { Leak } from "../src/scan.js";

const leaks: Leak[] = [
  { file: "src/a.env", line: 3, kind: "openai-key", key: "OPENAI_API_KEY" },
  { file: "src\\windows.env", line: 7, kind: "github-token" },
  { file: "src/a.env", line: 9, kind: "openai-key" },
];

describe("sarifFromLeaks", () => {
  it("emits one SARIF 2.1.0 run with the tool driver and version", () => {
    const log = sarifFromLeaks(leaks, "1.2.3");
    expect(log.version).toBe("2.1.0");
    expect(log.$schema).toContain("sarif");
    expect(log.runs).toHaveLength(1);
    expect(log.runs[0].tool.driver.name).toBe("envsentinel");
    expect(log.runs[0].tool.driver.version).toBe("1.2.3");
    expect(log.runs[0].tool.driver.informationUri).toContain("github.com/KodYazicam/envsentinel");
  });

  it("de-duplicates rules per kind in first-seen order", () => {
    const log = sarifFromLeaks(leaks);
    expect(log.runs[0].tool.driver.rules.map((rule) => rule.id)).toEqual([
      "openai-key",
      "github-token",
    ]);
    expect(log.runs[0].tool.driver.version).toBeUndefined();
  });

  it("maps every leak to an error result with a file and line", () => {
    const results = sarifFromLeaks(leaks).runs[0].results;
    expect(results).toHaveLength(3);
    expect(results[0]).toMatchObject({
      ruleId: "openai-key",
      level: "error",
      message: { text: "Potential openai-key secret in OPENAI_API_KEY" },
      locations: [
        {
          physicalLocation: {
            artifactLocation: { uri: "src/a.env" },
            region: { startLine: 3, startColumn: 1 },
          },
        },
      ],
    });
    expect(results[1].message.text).toBe("Potential github-token secret");
    expect(results[2].locations[0].physicalLocation.region.startLine).toBe(9);
  });

  it("normalizes windows paths to forward slashes", () => {
    const uri = sarifFromLeaks(leaks).runs[0].results[1].locations[0].physicalLocation
      .artifactLocation.uri;
    expect(uri).toBe("src/windows.env");
  });

  it("percent-encodes characters that would break the URI reference", () => {
    const uri = (file: string) =>
      sarifFromLeaks([{ file, line: 1, kind: "openai-key" }]).runs[0].results[0].locations[0]
        .physicalLocation.artifactLocation.uri;
    expect(uri("src/my file.env")).toBe("src/my%20file.env");
    expect(uri("src/a#b.env")).toBe("src/a%23b.env");
    expect(uri("src/a?b.env")).toBe("src/a%3Fb.env");
    expect(uri("src/100%.env")).toBe("src/100%25.env");
    expect(uri("src/üñïçødé.env")).toBe("src/%C3%BC%C3%B1%C3%AF%C3%A7%C3%B8d%C3%A9.env");
  });

  it("encodes a lone surrogate instead of throwing", () => {
    const log = sarifFromLeaks([{ file: "bad\uD800.env", line: 1, kind: "openai-key" }]);
    expect(log.runs[0].results[0].locations[0].physicalLocation.artifactLocation.uri).toBe(
      "bad%EF%BF%BD.env",
    );
  });

  it("returns an empty result list for a clean scan", () => {
    const log = sarifFromLeaks([]);
    expect(log.runs[0].tool.driver.rules).toEqual([]);
    expect(log.runs[0].results).toEqual([]);
  });
});
