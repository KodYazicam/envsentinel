/**
 * Match one path segment (a directory or file name) against a pattern where
 * `*` stands for any run of characters inside that segment. Shared by the
 * workspace package patterns and the scan ignore file.
 *
 * A direct two-pointer matcher instead of a RegExp: turning every `*` into
 * `[^/]*` lets the regex engine try every split of the name between the stars,
 * which is exponential on a pattern like `a*a*a*...b` and a name that almost
 * matches. The pattern language has only `*`, so a bounded backtrack over the
 * last star position is enough - and it never crosses a `/`.
 */
export function matchesSegment(pattern: string, name: string): boolean {
  let p = 0;
  let n = 0;
  /** Pattern index just after the last `*`, and where its match started. */
  let star = -1;
  let mark = 0;
  while (n < name.length) {
    if (p < pattern.length && pattern[p] === "*") {
      // The star is checked first: a name may itself contain a literal `*`,
      // and the wildcard has to be able to swallow it.
      star = p;
      mark = n;
      p += 1;
    } else if (p < pattern.length && pattern[p] === name[n]) {
      p += 1;
      n += 1;
    } else if (star >= 0 && name[mark] !== "/") {
      // Let the last star swallow one more character and retry the rest.
      mark += 1;
      p = star + 1;
      n = mark;
    } else {
      return false;
    }
  }
  while (p < pattern.length && pattern[p] === "*") p += 1;
  return p === pattern.length;
}
