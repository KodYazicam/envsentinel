import type { Leak } from "./scan.js";

/**
 * Converter from scan leaks to SARIF 2.1.0, the interchange format GitHub code
 * scanning (and other static-analysis dashboards) consume. Only metadata is
 * written: the kind, the file, the line, and the variable name. A secret value
 * never reaches the log.
 */

export interface SarifRule {
  id: string;
  shortDescription: { text: string };
  helpUri: string;
}

export interface SarifResult {
  ruleId: string;
  level: "error";
  message: { text: string };
  locations: Array<{
    physicalLocation: {
      artifactLocation: { uri: string };
      region: { startLine: number; startColumn: number };
    };
  }>;
}

export interface SarifRun {
  tool: {
    driver: {
      name: string;
      informationUri: string;
      version?: string;
      rules: SarifRule[];
    };
  };
  results: SarifResult[];
}

export interface SarifLog {
  $schema: string;
  version: "2.1.0";
  runs: SarifRun[];
}

const INFORMATION_URI = "https://github.com/KodYazicam/envsentinel";
const HELP_URI = `${INFORMATION_URI}/blob/main/SECURITY.md`;

function ruleFor(kind: string): SarifRule {
  return {
    id: kind,
    shortDescription: { text: `Potential ${kind} secret` },
    helpUri: HELP_URI,
  };
}

/**
 * SARIF wants URI references with forward slashes on every platform, and the
 * path must stay a valid URI reference: a space, `#`, `?`, `%`, or a non-ASCII
 * character in a file name would otherwise break (or truncate) it for GitHub
 * code scanning. Encode each segment, keep the `/` separators.
 */
function artifactUri(file: string): string {
  return file
    .replaceAll("\\", "/")
    .split("/")
    .map((segment) => encodeSegment(segment))
    .join("/");
}

function encodeSegment(segment: string): string {
  try {
    return encodeURIComponent(segment);
  } catch {
    // A lone surrogate (possible in a hand-built API string, not in a real
    // file name) cannot be percent-encoded; encode it as U+FFFD instead.
    const wellFormed = segment.replace(
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g,
      "\uFFFD",
    );
    return encodeURIComponent(wellFormed);
  }
}

export function sarifFromLeaks(leaks: Leak[], version?: string): SarifLog {
  // One rule per kind, in first-seen order; a Map keeps insertion order.
  const rules = new Map<string, SarifRule>();
  for (const leak of leaks) {
    if (!rules.has(leak.kind)) rules.set(leak.kind, ruleFor(leak.kind));
  }
  const results: SarifResult[] = leaks.map((leak) => ({
    ruleId: leak.kind,
    level: "error",
    message: {
      text: `Potential ${leak.kind} secret${leak.key ? ` in ${leak.key}` : ""}${
        leak.commit ? ` (commit ${leak.commit.slice(0, 7)})` : ""
      }`,
    },
    locations: [
      {
        physicalLocation: {
          artifactLocation: { uri: artifactUri(leak.file) },
          region: { startLine: leak.line, startColumn: 1 },
        },
      },
    ],
  }));
  return {
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: "envsentinel",
            informationUri: INFORMATION_URI,
            ...(version ? { version } : {}),
            rules: [...rules.values()],
          },
        },
        results,
      },
    ],
  };
}
