export function createScrubber(vault: Map<string, string>): (value: unknown) => unknown {
  // value → key. Skip empty values: an empty secret can't be meaningfully scrubbed
  // (it is a substring of every string). First key wins on a duplicate value.
  const reverseMap = new Map<string, string>();
  for (const [key, value] of vault) {
    if (value.length > 0 && !reverseMap.has(value)) {
      reverseMap.set(value, key);
    }
  }
  // Replace longer secrets first so an overlapping shorter secret (e.g. "secret_5" ⊂
  // "secret_50") can't partially mangle a longer one (BR-203).
  const secretsByLengthDesc = [...reverseMap.keys()].sort((a, b) => b.length - a.length);

  function scrub(value: unknown): unknown {
    if (typeof value === 'string') {
      // BR-203: replace EVERY occurrence of each vault value — including a secret embedded
      // in a larger string (e.g. a token inside an exec command), not just exact matches.
      let out = value;
      for (const secret of secretsByLengthDesc) {
        if (out.includes(secret)) {
          out = out.split(secret).join(`[SECRET:${reverseMap.get(secret) as string}]`);
        }
      }
      return out;
    }
    if (Array.isArray(value)) {
      return value.map(scrub);
    }
    if (value !== null && typeof value === 'object') {
      const result: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        result[k] = scrub(v);
      }
      return result;
    }
    return value;
  }

  return scrub;
}
