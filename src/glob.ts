/**
 * Match one path segment (a directory or file name) against a pattern where
 * `*` stands for any run of characters inside that segment. Shared by the
 * workspace package patterns and the scan ignore file.
 */
export function matchesSegment(pattern: string, name: string): boolean {
  if (!pattern.includes("*")) return pattern === name;
  const body = pattern
    .split("*")
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("[^/]*");
  return new RegExp(`^${body}$`).test(name);
}
