import { describe, expect, it } from "vitest";
import { matchesSegment } from "../src/glob.js";

describe("matchesSegment", () => {
  it("matches a pattern without a star literally", () => {
    expect(matchesSegment("fixtures", "fixtures")).toBe(true);
    expect(matchesSegment("fixtures", "fixture")).toBe(false);
  });

  it("treats regex metacharacters as literals", () => {
    expect(matchesSegment("a.b", "a.b")).toBe(true);
    expect(matchesSegment("a.b", "axb")).toBe(false);
    expect(matchesSegment("a+b", "a+b")).toBe(true);
    expect(matchesSegment("[abc]", "[abc]")).toBe(true);
    expect(matchesSegment("(x)$", "(x)$")).toBe(true);
  });

  it("lets one star match an empty, partial, or full segment", () => {
    expect(matchesSegment("a*b", "ab")).toBe(true);
    expect(matchesSegment("a*b", "axxb")).toBe(true);
    expect(matchesSegment("*", "")).toBe(true);
    expect(matchesSegment("*", "anything")).toBe(true);
    expect(matchesSegment("*.env", ".env")).toBe(true);
    expect(matchesSegment("*.env", "prod.env")).toBe(true);
    expect(matchesSegment("*.env", "prod.env.local")).toBe(false);
  });

  it("handles several stars and adjacent stars", () => {
    expect(matchesSegment("a*b*c", "aXbYc")).toBe(true);
    expect(matchesSegment("a*b*c", "aXbY")).toBe(false);
    expect(matchesSegment("**", "abc")).toBe(true);
    expect(matchesSegment("a**b", "ab")).toBe(true);
    expect(matchesSegment("a**b", "a/x/b")).toBe(false);
  });

  it("never lets a star cross a path separator", () => {
    expect(matchesSegment("*", "a/b")).toBe(false);
    expect(matchesSegment("a*", "a/b")).toBe(false);
    expect(matchesSegment("a*b", "a/xb")).toBe(false);
    expect(matchesSegment("a*/b", "a/b")).toBe(true);
    expect(matchesSegment("*/x", "a/x")).toBe(true);
  });

  it("matches a name that contains a literal star", () => {
    // `*` stands for any run of characters, including another `*`.
    expect(matchesSegment("*", "*a")).toBe(true);
    expect(matchesSegment("*.env", "*x.env")).toBe(true);
    expect(matchesSegment("src*", "src*x")).toBe(true);
    expect(matchesSegment("a*b", "a*b")).toBe(true);
  });

  it("stays fast on a star-heavy pattern that almost matches", () => {
    // Under the old RegExp implementation this is exponential (minutes for
    // these sizes); the two-pointer matcher finishes instantly. The test
    // timeout, not a timing assertion, is the guard.
    const pattern = `${"a*".repeat(60)}b`;
    const name = "a".repeat(120);
    expect(matchesSegment(pattern, name)).toBe(false);
    expect(matchesSegment(pattern, `${name}b`)).toBe(true);
  });
});
