import { readSync } from "node:fs";

const CHUNK = 64 * 1024;

/** Block the thread for a few milliseconds without a busy loop. */
function pause(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Read all of stdin as UTF-8 for `scan -`. It lives in its own module so tests
 * can supply the input without touching the real file descriptor 0; `fd` is
 * only overridden by tests that exercise the real read.
 *
 * `readFileSync(0)` fails with EAGAIN when the inherited descriptor is a
 * non-blocking pipe, which happens under some process managers and test
 * runners. Reading in chunks retries that case (and EINTR) instead of losing
 * the whole input, and stops at EOF like a blocking read.
 */
export function readStdin(fd = 0): string {
  const chunks: Buffer[] = [];
  const buffer = Buffer.allocUnsafe(CHUNK);
  for (;;) {
    let bytesRead: number;
    try {
      bytesRead = readSync(fd, buffer, 0, buffer.length, null);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EAGAIN" || code === "EWOULDBLOCK") {
        pause(10);
        continue;
      }
      if (code === "EINTR") continue;
      throw error;
    }
    if (bytesRead === 0) break;
    chunks.push(Buffer.from(buffer.subarray(0, bytesRead)));
  }
  return Buffer.concat(chunks).toString("utf8");
}
