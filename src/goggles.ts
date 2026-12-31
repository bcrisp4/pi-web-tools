import { Type } from "typebox";

const GOGGLES_ACTIONS = new Set(["$boost", "$downrank", "$discard"]);
const INLINE_ACTION_RE = /\$([a-zA-Z][a-zA-Z0-9_-]*)/g;
const HOSTED_URL_RE = /^https?:\/\//i;
const MAX_GOGGLES_VALUES = 3;

function gogglesValues(goggles: unknown): string[] {
  const list = Array.isArray(goggles) ? goggles : [goggles];
  return list.filter((g): g is string => typeof g === "string" && g.trim().length > 0);
}

function validateInlineGoggleRules(spec: string): void {
  const lines = spec.split("\n");
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("!")) continue;

    INLINE_ACTION_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = INLINE_ACTION_RE.exec(line)) !== null) {
      const token = `$${match[1]}`;
      if (GOGGLES_ACTIONS.has(token)) continue;
      throw new Error(
        `Unknown Goggles action "${token}" in "${line}". ` +
          `Valid actions are $boost[=N], $downrank[=N], and $discard. ` +
          `To exclude a site from results, use $discard,site=example.com. ` +
          `Parameter N sets strength (1-10), for example $boost=3,site=theverge.com. ` +
          `For the full syntax, see the Brave Goggles documentation.`,
      );
    }
  }
}

export function validateGoggles(goggles: unknown): void {
  if (goggles === undefined || goggles === null) return;

  const values = gogglesValues(goggles);
  if (values.length > MAX_GOGGLES_VALUES) {
    throw new Error(
      `Goggles accepts at most ${MAX_GOGGLES_VALUES} values per query (hosted URLs and/or inline rule sets).`,
    );
  }

  for (const value of values) {
    const trimmed = value.trim();
    if (HOSTED_URL_RE.test(trimmed) && !/[\r\n]/.test(trimmed)) {
      try {
        new URL(trimmed);
      } catch {
        throw new Error(
          `Invalid hosted Goggles URL "${value}". ` +
            `Pass a full http(s) URL to a Goggles file, or pass inline rules instead.`,
        );
      }
      continue;
    }
    validateInlineGoggleRules(value);
  }
}

export function appendGoggles(searchParams: URLSearchParams, goggles: unknown): void {
  for (const goggle of gogglesValues(goggles)) {
    searchParams.append("goggles", goggle.trim());
  }
}

const GOGGLES_HELP =
  "How to use Goggles for custom search re-ranking. Pass EITHER: " +
  "(1) a hosted Goggles URL (GitHub, GitLab, or Gist), OR (2) inline rules, OR (3) up to 3 mixed values as an array. " +
  "Inline actions by domain, path, or wildcard:\n" +
  "  $boost=N,site=domain       boost a site\n" +
  "  $downrank=N,site=domain    push a site down\n" +
  "  $discard,site=domain       remove a site entirely\n" +
  "  $boost,path               target a path, e.g. /blog/$boost\n" +
  "  *$boost                    match any characters, e.g. */api/*$boost\n" +
  "Strength N is 1-10. Separate multiple inline rules with newlines. " +
  "At most 3 goggles values per query. $discard removes results, so to exclude e.g. reddit use $discard,site=reddit.com. " +
  "Invalid actions raise an error that lists the valid ones, which is the fastest way to discover the syntax.";

export const GogglesParam = Type.Optional(
  Type.Union(
    [
      Type.String({ description: GOGGLES_HELP }),
      Type.Array(Type.String(), {
        minItems: 1,
        maxItems: 3,
        description: `Up to 3 Goggles values (hosted URLs and/or inline rule strings). ${GOGGLES_HELP}`,
      }),
    ],
    { description: GOGGLES_HELP },
  ),
);
