import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

// Guard against accidental new I/O paths. See docs/invariants.md.
const boundaries = [
  {
    pattern: /["'](?:node:)?(?:https?|tls|net|dns|dgram)(?:\/promises)?["']/,
    allowed: ["fetch.ts"],
    reason: "INV-01: page connections require validated DNS",
  },
  {
    pattern: /["']undici["']/,
    allowed: ["fetch.ts", "feeds.ts"],
    reason: "INV-01: use the page or feed transport",
  },
  {
    pattern: /(?<![.\w]|async )fetch\s*\((?!\w+\s*:)|\bglobalThis\.fetch\b|process\.env\.BRAVE_API_KEY/,
    allowed: ["brave.ts"],
    reason: "INV-02: only the Brave client uses global fetch and the search key",
  },
  {
    pattern: /["'](?:node:)?fs(?:\/promises)?["']/,
    allowed: ["blocklist.ts"],
    reason: "INV-03: only the blocklist store needs filesystem access",
  },
];

for (const file of await readdir("src", { recursive: true })) {
  if (!file.endsWith(".ts")) continue;
  const source = await readFile(join("src", file), "utf8");
  for (const { pattern, allowed, reason } of boundaries) {
    if (!allowed.includes(file) && pattern.test(source)) {
      console.error(file, reason);
      process.exitCode = 1;
    }
  }
}
