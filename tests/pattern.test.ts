import { describe, expect, it } from "vitest";
import { patternSamples } from "../src/pattern.js";

function matches(pattern: string, value: string): boolean {
  return new RegExp(pattern).test(value);
}

describe("patternSamples", () => {
  it("samples literals, classes, groups, and quantifiers", () => {
    expect(patternSamples("^[A-Z]{3}$")).toContain("AAA");
    expect(patternSamples("^\\d{4}$")).toContain("0000");
    expect(patternSamples("^(foo|bar)-\\d{3}$")).toContain("foo-000");
    expect(patternSamples("^https?://example\\.com/[a-z]*$").some((value) => value.startsWith("https://"))).toBe(true);
    expect(patternSamples("^https?://example\\.com/[a-z]*$").some((value) => value.startsWith("http://"))).toBe(true);
    expect(patternSamples("^(?:ab)+$").some((value) => value.startsWith("abab"))).toBe(true);
    expect(patternSamples("^(?<name>ab)$")).toContain("ab");
  });

  it("measures samples in characters, not UTF-16 code units", () => {
    // "😀" is one character but two code units: padding an unanchored sample
    // to a three-character minimum must add two characters, not one.
    const samples = patternSamples("😀", { minLength: 3, maxLength: 3 });
    expect(samples.length).toBeGreaterThan(0);
    for (const sample of samples) {
      expect(matches("😀", sample), sample).toBe(true);
      expect([...sample].length, sample).toBe(3);
    }
  });

  it("never samples an unpaired surrogate", () => {
    // A sample with half of an astral character cannot survive being written
    // as UTF-8 (it becomes U+FFFD), so it must not be returned even when the
    // code-unit RegExp accepts it.
    const wellFormed = (value: string): boolean =>
      !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(value);
    for (const pattern of ["b[😀]", "[😀]", "😀?", "^😀+$", "(😀|a){2}"]) {
      for (const sample of patternSamples(pattern, { minLength: 1, maxLength: 8 })) {
        expect(wellFormed(sample), `${pattern} -> ${JSON.stringify(sample)}`).toBe(true);
      }
    }
    // An astral class member is sampled as the whole character, not its halves.
    expect(patternSamples("[😀]", { minLength: 1, maxLength: 1 })).toContain("😀");
  });

  it("every sample matches the real regexp", () => {
    const patterns = [
      "^abc$",
      "^a|b$",
      "a*",
      "a+",
      "a?",
      "a{2}",
      "a{2,}",
      "a{2,4}",
      "a{2,4}?",
      "\\d\\D\\w\\W\\s\\S",
      "\\n\\r\\t\\f\\v\\0",
      "\\x41",
      "\\u0041",
      "\\cA",
      "\\bfoo\\b",
      "a\\Bb",
      "[a-z]",
      "[^a-z]",
      "[^]",
      "[-a]",
      "[a-]",
      "[a-cx-z0-9_]",
      "[\\x41]",
      "[\\u0041]",
      "[\\n\\t]",
      "[^\\d]",
      "[^\\.]",
      "a{",
      "a}",
      "]",
      "\\.",
      "(?:ab|cd){2}",
      "^\\w+@\\w+\\.com$",
    ];
    for (const pattern of patterns) {
      const samples = patternSamples(pattern);
      expect(samples.length, pattern).toBeGreaterThan(0);
      for (const sample of samples) expect(matches(pattern, sample), `${pattern} -> ${sample}`).toBe(true);
    }
  });

  it("respects length bounds and the sample limit", () => {
    const bounded = patternSamples("^[a-z]+$", { minLength: 5, maxLength: 6 });
    expect(bounded.length).toBeGreaterThan(0);
    for (const value of bounded) {
      expect(value.length).toBeGreaterThanOrEqual(5);
      expect(value.length).toBeLessThanOrEqual(6);
    }
    expect(patternSamples("^[a-z]+$", { limit: 3 })).toHaveLength(3);
    expect(patternSamples("^[a-z]+$", { minLength: 5, maxLength: 4 })).toEqual([]);
  });

  it("samples repeats up to the length budget, not a fixed 64", () => {
    // An unbounded quantifier whose minimum is over 64 still has valid values.
    const hash = patternSamples("^[a-f0-9]{70,}$");
    expect(hash.some((value) => value.length >= 70)).toBe(true);
    for (const value of hash) expect(matches("^[a-f0-9]{70,}$", value)).toBe(true);
    // The caller's minLength drives the repeat count as well.
    expect(patternSamples("^[a-z]+$", { minLength: 200, maxLength: 200 })).toContain("a".repeat(200));
    // A pattern that cannot fit the budget still samples nothing.
    expect(patternSamples("^a{300}$", { maxLength: 10 })).toEqual([]);
  });

  it("shares the length budget across a sequence", () => {
    const pattern = "^[a-z]+-[0-9]+$";
    const samples = patternSamples(pattern, { minLength: 200, maxLength: 200 });
    expect(samples.some((value) => value.length === 200)).toBe(true);
    for (const value of samples) {
      expect(value).toHaveLength(200);
      expect(matches(pattern, value)).toBe(true);
    }
  });

  it("pads a short sample when the pattern is unanchored", () => {
    // The generator matches the whole structure, but the real regex accepts
    // longer text: an unanchored tail (`^https?://`) or head (`abc$`).
    const prefix = patternSamples("^https?://", { minLength: 9 });
    expect(prefix.length).toBeGreaterThan(0);
    for (const value of prefix) {
      expect(value.length).toBeGreaterThanOrEqual(9);
      expect(matches("^https?://", value)).toBe(true);
    }
    const suffix = patternSamples("abc$", { minLength: 5 });
    expect(suffix.length).toBeGreaterThan(0);
    for (const value of suffix) {
      expect(value.length).toBeGreaterThanOrEqual(5);
      expect(matches("abc$", value)).toBe(true);
    }
    // A pattern anchored on both ends cannot be padded: still nothing.
    expect(patternSamples("^a$", { minLength: 2 })).toEqual([]);
    // The empty pattern matches anything, so padding is a sample too.
    expect(patternSamples("", { minLength: 3 })).toContain("xxx");
    // Padding never exceeds the caller's cap.
    expect(patternSamples("abc", { minLength: 10, maxLength: 8 })).toEqual([]);
  });

  it("retries at the hard ceiling when the default budget is too short", () => {
    expect(patternSamples("^[a-z]{300}$")).toContain("a".repeat(300));
    // An explicit cap is still respected: no silent retry past the caller's budget.
    expect(patternSamples("^[a-z]{300}$", { maxLength: 256 })).toEqual([]);
  });

  it("keeps a negated class away from its excluded characters", () => {
    const samples = patternSamples("^[^abc]+$");
    expect(samples.length).toBeGreaterThan(0);
    for (const value of samples) expect(value).not.toMatch(/[abc]/);
  });

  it("samples a negated class that excludes a class escape", () => {
    expect(patternSamples("^[^\\w]$")).toContain("-");
    expect(patternSamples("^[^\\S]$")).toContain(" ");
  });

  it("tries every child sample of a repeat and keeps zero repetitions", () => {
    // The only child alternative that fits is the fourth one.
    expect(patternSamples("^(aaaa|bbbb|cccc|dd){2}$", { maxLength: 5 })).toContain("dddd");
    // The child alone cannot be sampled within the budget, but zero times is valid.
    expect(patternSamples("^(?:a{10})?$", { maxLength: 5 })).toEqual([""]);
  });

  it("gives every repeat count a share of the sample budget", () => {
    // The one-repeat child fills the whole limit on its own, so the two-repeat
    // child - the only way to reach 16 characters - must still be generated.
    const pattern = "^(?:(?:\\w\\w-\\w){1,2}){1,2}$";
    const samples = patternSamples(pattern, { minLength: 16, maxLength: 16 });
    expect(samples.length).toBeGreaterThan(0);
    for (const value of samples) expect(matches(pattern, value), value).toBe(true);
  });

  it("gives every alternative a share of the sample budget", () => {
    // The first branch can never match (a `$` in the middle), but it fills a
    // whole budget on its own: the second branch must still be tried.
    expect(patternSamples("^(.*a+a$[ab]|0?)$")).toContain("0");
    expect(patternSamples("^(a{1,3}b{1,3}c{1,3}$x|ok)$")).toContain("ok");
  });

  it("returns an empty list for unsupported or invalid syntax", () => {
    for (const pattern of [
      "(?=a)a",
      "(?!a)a",
      "(?<=a)b",
      "(?<!a)b",
      "\\1",
      "\\k<name>",
      "\\p{L}",
      "(?P<name>ab)",
      "[",
      "[z-a]",
      "(",
      ")",
      "*",
      "a**",
      "a{2,1}",
      "\\x4",
      "\\u{41}",
      "\\c",
      "\\",
    ]) {
      expect(patternSamples(pattern), pattern).toEqual([]);
    }
  });

  it("samples the empty pattern and keeps control characters", () => {
    expect(patternSamples("")).toEqual([""]);
    expect(patternSamples("^$")).toEqual([""]);
    expect(patternSamples("^\\t$")).toEqual(["\t"]);
  });
});
