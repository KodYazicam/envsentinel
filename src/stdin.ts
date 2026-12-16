import { readFileSync } from "node:fs";

/**
 * Read all of stdin as UTF-8 for `scan -`. It lives in its own module so tests
 * can supply the input without touching the real file descriptor 0; `fd` is
 * only overridden by tests that exercise the real read.
 */
export function readStdin(fd = 0): string {
  return readFileSync(fd, "utf8");
}
