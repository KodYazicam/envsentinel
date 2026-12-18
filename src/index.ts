export { parseEnv, parseEnvDocument, parseEnvEntries, duplicateKeys, stringifyEnv, type EnvMap, type EnvEntry, type EnvDocument, type EnvLineIssue } from "./parse.js";
export {
  validateEnv,
  coerce,
  exampleFromSchema,
  typesFromSchema,
  parseSchema,
  type EnvSchema,
  type FieldSchema,
  type EnvType,
  type Issue,
} from "./schema.js";
export {
  scanText,
  scanTextWithFingerprints,
  diffExample,
  shouldScanFile,
  shouldSkipDir,
  type Leak,
  type FingerprintedLeak,
} from "./scan.js";
export {
  baselineFromLeaks,
  applyBaseline,
  loadBaseline,
  type Baseline,
  type BaselineEntry,
} from "./baseline.js";
export { sarifFromLeaks, type SarifLog } from "./sarif.js";
export { schemaFromEnv, inferField } from "./init.js";
export { expandEnv, type ExpandOptions, type ExpandIssue, type ExpandResult } from "./expand.js";
export {
  hookPath,
  hookStatus,
  installHook,
  uninstallHook,
  type HookStatus,
  type HookInstallResult,
  type HookUninstallResult,
} from "./hook.js";
export { run as runCli } from "./cli.js";
export { packageVersion } from "./version.js";
