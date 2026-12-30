/**
 * Brave Search tools for the web-tools Pi extension.
 *
 * Registers four tools backed by the Brave Search API:
 * - `web_search` queries the Brave LLM Context API and returns pre-extracted,
 *   LLM-ready content with source URLs.
 * - `news_search` queries the Brave News Search API and returns recent news
 *   articles with title, source, URL, description, age, and publication date.
 * - `image_search` queries the Brave Image Search API and returns image URLs,
 *   thumbnails, source pages, dimensions, and confidence.
 * - `place_search` queries the Brave Place Search API and returns places and
 *   points of interest with address, coordinates, rating, hours, and phone.
 *
 * `web_search` and `news_search` support optional Goggles for custom re-ranking
 * via the full Goggles DSL: hosted URLs, inline rules ($boost/$downrank/$discard
 * with site=, path, or wildcard targeting), or up to 3 mixed values. Invalid
 * Goggles syntax raises a helpful error that lists the valid actions.
 *
 * See the `goggles` parameter metadata for the full syntax and examples, and
 * the Brave Goggles documentation for the complete DSL reference.
 *
 * Requires the `BRAVE_API_KEY` environment variable.
 */
import { keyHint, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { StringEnum } from "@earendil-works/pi-ai";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";

const LLM_CONTEXT_ENDPOINT = "https://api.search.brave.com/res/v1/llm/context";
const IMAGE_ENDPOINT = "https://api.search.brave.com/res/v1/images/search";
const NEWS_ENDPOINT = "https://api.search.brave.com/res/v1/news/search";
const PLACE_ENDPOINT = "https://api.search.brave.com/res/v1/local/place_search";
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_COUNT = 10;
const DEFAULT_NEWS_COUNT = 20;
const DEFAULT_IMAGE_COUNT = 50;
const DEFAULT_PLACE_COUNT = 20;
const DEFAULT_MAX_TOKENS = 4096;
const MAX_ATTEMPTS = 2;
const MAX_RETRY_DELAY_MS = 10_000;

interface BraveGroundingItem {
  url?: string;
  title?: string;
  snippets?: string[];
}

interface BraveSource {
  hostname?: string;
}

interface BraveResponse {
  grounding?: {
    generic?: BraveGroundingItem[];
    map?: BraveGroundingItem[];
    poi?: BraveGroundingItem | null;
  };
  sources?: Record<string, BraveSource>;
}

interface NewsResult {
  title?: string;
  url?: string;
  description?: string;
  age?: string;
  page_age?: string;
  meta_url?: { hostname?: string; netloc?: string };
  profile?: { name?: string };
  extra_snippets?: string[];
}

interface NewsResponse {
  results?: NewsResult[];
  mutated_by_goggles?: boolean;
}

interface ImageResult {
  title?: string;
  url?: string;
  source?: string;
  page_fetched?: string;
  thumbnail?: {
    src?: string;
    width?: number;
    height?: number;
  };
  properties?: {
    url?: string;
    placeholder?: string;
    width?: number;
    height?: number;
  };
  meta_url?: { hostname?: string };
  confidence?: string;
}

interface ImageResponse {
  query?: {
    altered?: string | null;
    show_strict_warning?: boolean;
  };
  results?: ImageResult[];
  extra?: { might_be_offensive?: boolean };
}

interface PlaceResult {
  title?: string;
  url?: string;
  description?: string;
  id?: string;
  coordinates?: [number, number];
  postal_address?: { displayAddress?: string };
  contact?: { telephone?: string };
  rating?: { ratingValue?: number; bestRating?: number; reviewCount?: number };
  opening_hours?: {
    current_day?: Array<{ abbr_name?: string; opens?: string; closes?: string }>;
  };
  categories?: string[];
  serves_cuisine?: string[];
  price_range?: string;
  distance?: { value?: number; units?: string };
}

interface GeoPlace {
  name?: string;
  country?: string;
  coordinates?: [number, number];
}

interface AddressResult {
  name?: string;
  coordinates?: [number, number];
  distance?: { value?: number; units?: string };
  postal_address?: { displayAddress?: string };
}

interface PlaceResponse {
  results?: PlaceResult[];
  cities?: GeoPlace[];
  countries?: GeoPlace[];
  regions?: GeoPlace[];
  neighborhoods?: GeoPlace[];
  addresses?: AddressResult[];
  streets?: AddressResult[];
  location?: { coordinates?: [number, number]; name?: string; country?: string };
}

function retryDelayMs(response: Response, attempt: number): number {
  const retryAfter = response.headers.get("retry-after");
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.min(seconds * 1000, MAX_RETRY_DELAY_MS);
    }

    const retryAt = Date.parse(retryAfter);
    if (Number.isFinite(retryAt)) {
      return Math.min(Math.max(0, retryAt - Date.now()), MAX_RETRY_DELAY_MS);
    }
  }

  return Math.min(1000 * 2 ** (attempt - 1), MAX_RETRY_DELAY_MS);
}

async function waitForRetry(delayMs: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    throw new Error("Brave search request aborted.");
  }

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, delayMs);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("Brave search request aborted."));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function requireApiKey(): string {
  const apiKey = process.env.BRAVE_API_KEY;
  if (!apiKey) {
    throw new Error(
      "BRAVE_API_KEY is not set. Set it in the environment and reload pi.",
    );
  }
  return apiKey;
}

function errorDetail(data: unknown): string | undefined {
  if (typeof data !== "object" || data === null) return undefined;
  const obj = data as Record<string, unknown>;
  if (typeof obj.message === "string" && obj.message) return obj.message;
  if (typeof obj.detail === "string" && obj.detail) return obj.detail;
  if (Array.isArray(obj.detail) && obj.detail.length > 0) {
    const first = obj.detail[0];
    if (typeof first === "string") return first;
    if (typeof first === "object" && first !== null) {
      const item = first as Record<string, unknown>;
      if (typeof item.msg === "string") return item.msg;
      if (typeof item.message === "string") return item.message;
    }
  }
  if (typeof obj.type === "string" && obj.type) return obj.type;
  if (typeof obj.error === "string" && obj.error) return obj.error;
  return undefined;
}

async function braveFetch(
  label: string,
  url: string,
  apiKey: string,
  signal?: AbortSignal,
): Promise<Response> {
  let response: Response | undefined;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    if (signal?.aborted) throw new Error(`${label} request aborted.`);

    try {
      const timeoutSignal = AbortSignal.timeout(DEFAULT_TIMEOUT_MS);
      const requestSignal = signal
        ? AbortSignal.any([signal, timeoutSignal])
        : timeoutSignal;
      response = await fetch(url, {
        headers: {
          Accept: "application/json",
          "X-Subscription-Token": apiKey,
        },
        signal: requestSignal,
      });
    } catch (error) {
      if (signal?.aborted) throw new Error(`${label} request aborted.`);
      if (error instanceof DOMException && error.name === "TimeoutError") {
        throw new Error(`${label} timed out after ${DEFAULT_TIMEOUT_MS / 1000}s.`);
      }
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`${label} request failed: ${message}`);
    }

    if (response.status !== 429 || attempt === MAX_ATTEMPTS) break;

    const delayMs = retryDelayMs(response, attempt);
    await response.body?.cancel();
    await waitForRetry(delayMs, signal);
  }

  if (!response) throw new Error(`${label} did not return a response.`);
  return response;
}

async function parseJson<T>(response: Response, label: string): Promise<T> {
  let data: T;
  try {
    data = (await response.json()) as T;
  } catch {
    throw new Error(`${label} returned non-JSON response (HTTP ${response.status}).`);
  }

  if (!response.ok) {
    const detail = errorDetail(data) ?? response.statusText;
    throw new Error(`${label} failed (HTTP ${response.status}): ${detail}`);
  }

  return data;
}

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

function validateGoggles(goggles: unknown): void {
  if (goggles === undefined || goggles === null) return;

  const values = gogglesValues(goggles);
  if (values.length > MAX_GOGGLES_VALUES) {
    throw new Error(
      `Goggles accepts at most ${MAX_GOGGLES_VALUES} values per query (hosted URLs and/or inline rule sets).`,
    );
  }

  for (const value of values) {
    if (HOSTED_URL_RE.test(value.trim())) {
      try {
        new URL(value.trim());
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

function appendGoggles(searchParams: URLSearchParams, goggles: unknown): void {
  for (const goggle of gogglesValues(goggles)) {
    searchParams.append("goggles", goggle.trim());
  }
}

function textContent(result: { content: Array<{ type: string; text?: string }> }): string {
  return result.content
    .filter((item): item is { type: "text"; text: string } => item.type === "text" && typeof item.text === "string")
    .map((item) => item.text)
    .join("\n");
}

function resultIsError(result: unknown): boolean {
  return typeof result === "object" && result !== null && (result as { isError?: boolean }).isError === true;
}

function formatItem(item: BraveGroundingItem, sources: Record<string, BraveSource>): string {
  const hostname = item.url ? sources[item.url]?.hostname : undefined;
  const title = item.title ?? "(untitled)";
  const url = item.url ?? "(no URL)";
  const snippets = (item.snippets ?? []).map((snippet) => `   ${snippet}`).join("\n");

  return `${title}${hostname ? ` (${hostname})` : ""}\n   ${url}${snippets ? `\n${snippets}` : ""}`;
}

function formatNewsItem(item: NewsResult, index: number): string {
  const hostname = item.meta_url?.hostname ?? item.meta_url?.netloc;
  const source = item.profile?.name ?? hostname ?? "";
  const title = item.title ?? "(untitled)";
  const lines: string[] = [`${index + 1}. ${title}${source ? ` (${source})` : ""}`];

  if (item.url) lines.push(`   ${item.url}`);
  if (item.description) lines.push(`   ${item.description}`);

  const meta: string[] = [];
  if (item.age) meta.push(`age: ${item.age}`);
  if (item.page_age) meta.push(`published: ${item.page_age}`);
  if (meta.length > 0) lines.push(`   ${meta.join(", ")}`);

  if (item.extra_snippets?.length) {
    lines.push(...item.extra_snippets.map((snippet) => `   ${snippet}`));
  }

  return lines.join("\n");
}

function formatImageItem(item: ImageResult, index: number): string {
  const title = item.title ?? "(untitled)";
  const source = item.source ?? item.meta_url?.hostname;
  const lines: string[] = [`${index + 1}. ${title}${source ? ` (${source})` : ""}`];

  if (item.url) lines.push(`   page: ${item.url}`);
  if (item.properties?.url) lines.push(`   image: ${item.properties.url}`);
  if (item.thumbnail?.src) lines.push(`   thumbnail: ${item.thumbnail.src}`);

  const dimensions = item.properties?.width != null && item.properties?.height != null
    ? `${item.properties.width}x${item.properties.height}`
    : item.thumbnail?.width != null && item.thumbnail?.height != null
      ? `${item.thumbnail.width}x${item.thumbnail.height} thumbnail`
      : undefined;
  if (dimensions) lines.push(`   dimensions: ${dimensions}`);
  if (item.confidence) lines.push(`   confidence: ${item.confidence}`);
  if (item.page_fetched) lines.push(`   page fetched: ${item.page_fetched}`);

  return lines.join("\n");
}

function formatPlaceItem(place: PlaceResult, index: number): string {
  const title = place.title ?? "(untitled)";
  const category =
    place.description ?? (place.categories?.length ? place.categories.join(", ") : "");
  const lines: string[] = [`${index + 1}. ${title}${category ? ` (${category})` : ""}`];

  const details: string[] = [];
  if (place.postal_address?.displayAddress) details.push(place.postal_address.displayAddress);
  if (place.coordinates) details.push(`coords: ${place.coordinates[0]}, ${place.coordinates[1]}`);
  if (place.contact?.telephone) details.push(`phone: ${place.contact.telephone}`);
  if (place.rating?.ratingValue != null) {
    const rating =
      String(place.rating.ratingValue) +
      (place.rating.bestRating ? `/${place.rating.bestRating}` : "") +
      (place.rating.reviewCount != null ? ` (${place.rating.reviewCount} reviews)` : "");
    details.push(`rating: ${rating}`);
  }
  if (place.price_range) details.push(`price: ${place.price_range}`);
  if (place.distance?.value != null) {
    details.push(`distance: ${place.distance.value}${place.distance.units ? ` ${place.distance.units}` : ""}`);
  }
  if (place.serves_cuisine?.length) details.push(`cuisine: ${place.serves_cuisine.join(", ")}`);
  if (details.length > 0) lines.push(`   ${details.join(" | ")}`);

  if (place.url) lines.push(`   ${place.url}`);

  if (place.opening_hours?.current_day?.length) {
    const today = place.opening_hours.current_day
      .map((day) => `${day.abbr_name ?? ""}: ${day.opens ?? "?"}-${day.closes ?? "?"}`)
      .join(", ");
    lines.push(`   hours: ${today}`);
  }

  return lines.join("\n");
}

function formatGeoPlace(place: GeoPlace): string {
  const name = place.name ?? "(unnamed)";
  const country = place.country ? ` (${place.country})` : "";
  const coords = place.coordinates ? ` [${place.coordinates[0]}, ${place.coordinates[1]}]` : "";
  return `${name}${country}${coords}`;
}

function formatAddressItem(item: AddressResult): string {
  const name = item.name ?? item.postal_address?.displayAddress ?? "(unnamed)";
  const coords = item.coordinates ? ` [${item.coordinates[0]}, ${item.coordinates[1]}]` : "";
  const distance =
    item.distance?.value != null
      ? ` (${item.distance.value}${item.distance.units ? ` ${item.distance.units}` : ""})`
      : "";
  return `${name}${distance}${coords}`;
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

const GogglesParam = Type.Optional(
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

export function registerBraveSearchTools(
  pi: Pick<ExtensionAPI, "registerTool">,
): void {
  pi.registerTool({
    name: "web_search",
    label: "Web Search",
    description:
      "Search the web using Brave Search and return extracted, LLM-ready content. " +
      "Returns relevant text snippets per source URL, plus source metadata. " +
      "Use for current facts, technical questions, research, and grounding answers in fresh web content.",
    promptSnippet: "Search the web and return LLM-ready extracted content with sources",
    promptGuidelines: [
      "Use web_search to look up current, factual, or time-sensitive information that is not reliably in your training data. Treat returned snippets as evidence and cite source URLs when you use them.",
    ],
    parameters: Type.Object({
      query: Type.String({
        description: "The search query, from 1 to 400 characters and at most 50 words.",
        minLength: 1,
        maxLength: 400,
      }),
      count: Type.Optional(
        Type.Integer({
          description: `Maximum number of search results to consider (1-50, default ${DEFAULT_COUNT}).`,
          minimum: 1,
          maximum: 50,
        }),
      ),
      maxTokens: Type.Optional(
        Type.Integer({
          description: `Approximate maximum context tokens (1024-32768, default ${DEFAULT_MAX_TOKENS}).`,
          minimum: 1024,
          maximum: 32768,
        }),
      ),
      freshness: Type.Optional(
        Type.String({
          description:
            'Filter by freshness: "pd", "pw", "pm", "py", or a date range such as "2024-04-01to2024-07-30".',
        }),
      ),
      country: Type.Optional(Type.String({ description: 'Two-letter country code, such as "us".' })),
      searchLang: Type.Optional(Type.String({ description: 'Language code, such as "en".' })),
      threshold: Type.Optional(
        StringEnum(["strict", "balanced", "lenient", "disabled"] as const, {
          description: "Relevance threshold for including content.",
        }),
      ),
      safesearch: Type.Optional(
        StringEnum(["off", "moderate", "strict"] as const, {
          description: "Adult content filtering.",
        }),
      ),
      goggles: GogglesParam,
    }),
    async execute(_toolCallId, params, signal) {
      const apiKey = requireApiKey();
      validateGoggles(params.goggles);

      const query = params.query.trim();
      if (!query) {
        throw new Error("The Brave search query cannot be empty.");
      }

      const searchParams = new URLSearchParams({
        q: query,
        count: String(params.count ?? DEFAULT_COUNT),
        maximum_number_of_tokens: String(params.maxTokens ?? DEFAULT_MAX_TOKENS),
      });
      if (params.freshness !== undefined) searchParams.set("freshness", params.freshness);
      if (params.country !== undefined) searchParams.set("country", params.country);
      if (params.searchLang !== undefined) searchParams.set("search_lang", params.searchLang);
      if (params.threshold !== undefined) searchParams.set("context_threshold_mode", params.threshold);
      if (params.safesearch !== undefined) searchParams.set("safesearch", params.safesearch);
      appendGoggles(searchParams, params.goggles);

      const url = `${LLM_CONTEXT_ENDPOINT}?${searchParams.toString()}`;
      const response = await braveFetch("Brave search", url, apiKey, signal);
      const data = await parseJson<BraveResponse>(response, "Brave search");

      const generic = data.grounding?.generic ?? [];
      const map = data.grounding?.map ?? [];
      const poi = data.grounding?.poi ?? null;
      const sources = data.sources ?? {};
      const resultCount = generic.length + map.length + (poi ? 1 : 0);

      if (resultCount === 0) {
        return {
          content: [{ type: "text", text: `No relevant results found for: "${query}".` }],
          details: { query, results: 0 },
        };
      }

      const sections: string[] = [];
      if (generic.length > 0) {
        sections.push(
          `Results for "${query}":\n${generic.map((item, index) => `${index + 1}. ${formatItem(item, sources)}`).join("\n")}`,
        );
      }
      if (map.length > 0) {
        sections.push(`Local / map results:\n${map.map((item, index) => `${index + 1}. ${formatItem(item, sources)}`).join("\n")}`);
      }
      if (poi) sections.push(`Point of interest:\n${formatItem(poi, sources)}`);

      return {
        content: [{ type: "text", text: sections.join("\n\n") }],
        details: { query, results: resultCount },
      };
    },
    renderCall(args, theme, context) {
      const query = args.query.length > 120 ? `${args.query.slice(0, 117)}...` : args.query;
      let text = theme.fg("toolTitle", theme.bold("web_search ")) + theme.fg("accent", query);
      if (!context.expanded) text += " " + theme.fg("dim", `(${keyHint("app.tools.expand", "to expand")})`);
      return new Text(text, 0, 0);
    },
    renderResult(result, { expanded, isPartial }, theme) {
      if (isPartial) return new Text(theme.fg("warning", "Searching..."), 0, 0);
      if (!expanded) return new Text("", 0, 0);

      const output = textContent(result);
      return new Text(theme.fg(resultIsError(result) ? "error" : "muted", output || "No content"), 0, 0);
    },
  });

  pi.registerTool({
    name: "image_search",
    label: "Image Search",
    description:
      "Search images using the Brave Image Search API. " +
      "Returns image URLs, Brave-proxied thumbnails, source pages, dimensions, and confidence.",
    promptSnippet: "Search for images and return image URLs, thumbnails, and source pages",
    promptGuidelines: [
      "Use image_search when you need image-specific search results, thumbnails, or original image URLs.",
    ],
    parameters: Type.Object({
      query: Type.String({
        description: "The image search query, from 1 to 400 characters and at most 50 words.",
        minLength: 1,
        maxLength: 400,
      }),
      count: Type.Optional(
        Type.Integer({
          description: `Number of results (1-200, default ${DEFAULT_IMAGE_COUNT}). Image search is not paginated.`,
          minimum: 1,
          maximum: 200,
        }),
      ),
      country: Type.Optional(
        Type.String({ description: 'Two-letter country code, such as "us", or "ALL" for worldwide.' }),
      ),
      searchLang: Type.Optional(Type.String({ description: "Language for search results, such as \"en\"." })),
      safesearch: Type.Optional(
        StringEnum(["off", "strict"] as const, {
          description: "Adult content filtering. Image search supports off or strict.",
        }),
      ),
      spellcheck: Type.Optional(
        Type.Boolean({
          description: "Whether to spellcheck the query (default true).",
        }),
      ),
    }),
    async execute(_toolCallId, params, signal) {
      const apiKey = requireApiKey();

      const query = params.query.trim();
      if (!query) {
        throw new Error("The Brave image search query cannot be empty.");
      }

      const searchParams = new URLSearchParams({
        q: query,
        count: String(params.count ?? DEFAULT_IMAGE_COUNT),
      });
      if (params.country !== undefined) searchParams.set("country", params.country);
      if (params.searchLang !== undefined) searchParams.set("search_lang", params.searchLang);
      if (params.safesearch !== undefined) searchParams.set("safesearch", params.safesearch);
      if (params.spellcheck !== undefined) searchParams.set("spellcheck", String(params.spellcheck));

      const url = `${IMAGE_ENDPOINT}?${searchParams.toString()}`;
      const response = await braveFetch("Brave image search", url, apiKey, signal);
      const data = await parseJson<ImageResponse>(response, "Brave image search");

      const results = data.results ?? [];
      const alteredQuery = data.query?.altered ?? null;
      const strictWarning = data.query?.show_strict_warning ?? false;
      const mightBeOffensive = data.extra?.might_be_offensive ?? false;
      const details = {
        query,
        results: results.length,
        alteredQuery,
        strictSafeSearchWarning: strictWarning,
        mightBeOffensive,
      };

      if (results.length === 0) {
        const warning = strictWarning ? " Strict SafeSearch blocked relevant results." : "";
        return {
          content: [{ type: "text", text: `No image results found for: "${query}".${warning}` }],
          details,
        };
      }

      const heading =
        alteredQuery && alteredQuery !== query
          ? `Image results for "${query}" (searched as "${alteredQuery}"):`
          : `Image results for "${query}":`;

      return {
        content: [{ type: "text", text: `${heading}\n${results.map(formatImageItem).join("\n")}` }],
        details,
      };
    },
    renderCall(args, theme, context) {
      const query = args.query.length > 120 ? `${args.query.slice(0, 117)}...` : args.query;
      let text = theme.fg("toolTitle", theme.bold("image_search ")) + theme.fg("accent", query);
      if (!context.expanded) text += " " + theme.fg("dim", `(${keyHint("app.tools.expand", "to expand")})`);
      return new Text(text, 0, 0);
    },
    renderResult(result, { expanded, isPartial }, theme) {
      if (isPartial) return new Text(theme.fg("warning", "Searching..."), 0, 0);
      if (!expanded) return new Text("", 0, 0);

      const output = textContent(result);
      return new Text(theme.fg(resultIsError(result) ? "error" : "muted", output || "No content"), 0, 0);
    },
  });

  pi.registerTool({
    name: "news_search",
    label: "News Search",
    description:
      "Search recent news articles using the Brave News Search API. " +
      "Returns title, source, URL, description, age, and publication date per article. " +
      "Use for current events, breaking news, and time-sensitive reporting.",
    promptSnippet: "Search the news and return recent articles with sources",
    promptGuidelines: [
      "Use news_search for current events and breaking news. Treat returned articles as evidence and cite source URLs when you use them.",
    ],
    parameters: Type.Object({
      query: Type.String({
        description: "The news search query, from 1 to 400 characters and at most 50 words.",
        minLength: 1,
        maxLength: 400,
      }),
      count: Type.Optional(
        Type.Integer({
          description: `Number of results (1-50, default ${DEFAULT_NEWS_COUNT}).`,
          minimum: 1,
          maximum: 50,
        }),
      ),
      offset: Type.Optional(
        Type.Integer({
          description: "Page offset for pagination (0-9, default 0).",
          minimum: 0,
          maximum: 9,
        }),
      ),
      freshness: Type.Optional(
        Type.String({
          description:
            'Filter by freshness: "pd", "pw", "pm", "py", or a date range such as "2024-04-01to2024-07-30".',
        }),
      ),
      country: Type.Optional(
        Type.String({ description: 'Two-letter country code, such as "us", or "ALL" for worldwide.' }),
      ),
      searchLang: Type.Optional(Type.String({ description: 'Language code, such as "en".' })),
      uiLang: Type.Optional(Type.String({ description: 'UI language, such as "en-US".' })),
      safesearch: Type.Optional(
        StringEnum(["off", "moderate", "strict"] as const, {
          description: "Adult content filtering.",
        }),
      ),
      spellcheck: Type.Optional(
        Type.Boolean({
          description: "Whether to spellcheck the query before searching (default true).",
        }),
      ),
      extraSnippets: Type.Optional(
        Type.Boolean({
          description: "Return up to 5 additional excerpts per result.",
        }),
      ),
      goggles: GogglesParam,
    }),
    async execute(_toolCallId, params, signal) {
      const apiKey = requireApiKey();
      validateGoggles(params.goggles);

      const query = params.query.trim();
      if (!query) {
        throw new Error("The Brave news search query cannot be empty.");
      }

      const searchParams = new URLSearchParams({ q: query });
      if (params.count !== undefined) searchParams.set("count", String(params.count));
      if (params.offset !== undefined) searchParams.set("offset", String(params.offset));
      if (params.freshness !== undefined) searchParams.set("freshness", params.freshness);
      if (params.country !== undefined) searchParams.set("country", params.country);
      if (params.searchLang !== undefined) searchParams.set("search_lang", params.searchLang);
      if (params.uiLang !== undefined) searchParams.set("ui_lang", params.uiLang);
      if (params.safesearch !== undefined) searchParams.set("safesearch", params.safesearch);
      if (params.spellcheck !== undefined) searchParams.set("spellcheck", String(params.spellcheck));
      if (params.extraSnippets !== undefined) searchParams.set("extra_snippets", String(params.extraSnippets));
      appendGoggles(searchParams, params.goggles);

      const url = `${NEWS_ENDPOINT}?${searchParams.toString()}`;
      const response = await braveFetch("Brave news search", url, apiKey, signal);
      const data = await parseJson<NewsResponse>(response, "Brave news search");

      const results = data.results ?? [];
      const mutatedByGoggles = data.mutated_by_goggles ?? false;
      const details = { query, results: results.length, mutatedByGoggles };
      if (results.length === 0) {
        return {
          content: [{ type: "text", text: `No news results found for: "${query}".` }],
          details,
        };
      }

      const text = results.map(formatNewsItem).join("\n");
      return {
        content: [{ type: "text", text: `News results for "${query}":\n${text}` }],
        details,
      };
    },
    renderCall(args, theme, context) {
      const query = args.query.length > 120 ? `${args.query.slice(0, 117)}...` : args.query;
      let text = theme.fg("toolTitle", theme.bold("news_search ")) + theme.fg("accent", query);
      if (!context.expanded) text += " " + theme.fg("dim", `(${keyHint("app.tools.expand", "to expand")})`);
      return new Text(text, 0, 0);
    },
    renderResult(result, { expanded, isPartial }, theme) {
      if (isPartial) return new Text(theme.fg("warning", "Searching..."), 0, 0);
      if (!expanded) return new Text("", 0, 0);

      const output = textContent(result);
      return new Text(theme.fg(resultIsError(result) ? "error" : "muted", output || "No content"), 0, 0);
    },
  });

  pi.registerTool({
    name: "place_search",
    label: "Place Search",
    description:
      "Search for places (businesses, points of interest, addresses, cities, streets) using the Brave Place Search API. " +
      "Anchor by coordinates or a location string, or omit both for a global search. " +
      "Returns name, address, coordinates, rating, opening hours, phone, categories, and distance.",
    promptSnippet: "Search for places and points of interest with address, rating, hours, and coordinates",
    promptGuidelines: [
      "Use place_search to find physical places, businesses, and points of interest. Provide coordinates or a location string to anchor the search, and omit the query to browse an area.",
    ],
    parameters: Type.Object({
      query: Type.Optional(
        Type.String({
          description:
            "What to look for, e.g. coffee shops, pizza, museums. Omit to browse general places in an area.",
        }),
      ),
      location: Type.Optional(
        Type.String({
          description:
            'Location name. US: "city state country" (e.g. "san francisco ca united states"). Non-US: "city country" (e.g. "tokyo japan").',
        }),
      ),
      latitude: Type.Optional(
        Type.Number({
          description: "Latitude of the search center (-90.0 to 90.0). Required together with longitude.",
          minimum: -90,
          maximum: 90,
        }),
      ),
      longitude: Type.Optional(
        Type.Number({
          description: "Longitude of the search center (-180.0 to 180.0). Required together with latitude.",
          minimum: -180,
          maximum: 180,
        }),
      ),
      radius: Type.Optional(
        Type.Number({
          description: "Search radius bias around the coordinates, in meters. A bias, not a hard cutoff.",
          minimum: 0,
        }),
      ),
      count: Type.Optional(
        Type.Integer({
          description: `Number of results to return (1-100, default ${DEFAULT_PLACE_COUNT}).`,
          minimum: 1,
          maximum: 100,
        }),
      ),
      country: Type.Optional(
        Type.String({ description: 'Two-letter country code (ISO 3166-1 alpha-2), such as "us".' }),
      ),
      searchLang: Type.Optional(Type.String({ description: 'Language for search results, such as "en".' })),
      uiLang: Type.Optional(Type.String({ description: 'UI language, such as "en-US".' })),
      units: Type.Optional(
        StringEnum(["metric", "imperial"] as const, {
          description: "Units of measurement for distance values.",
        }),
      ),
      safesearch: Type.Optional(
        StringEnum(["off", "moderate", "strict"] as const, {
          description: "Safe search level.",
        }),
      ),
      spellcheck: Type.Optional(
        Type.Boolean({
          description: "Whether to apply spellcheck to the query (default true).",
        }),
      ),
    }),
    async execute(_toolCallId, params, signal) {
      const apiKey = requireApiKey();

      const query = typeof params.query === "string" ? params.query.trim() : "";
      const location = typeof params.location === "string" ? params.location.trim() : "";
      const hasCoords = params.latitude !== undefined || params.longitude !== undefined;

      if (!query && !location && !hasCoords) {
        throw new Error("place_search needs a query, a location, or coordinates.");
      }
      if ((params.latitude === undefined) !== (params.longitude === undefined)) {
        throw new Error("place_search latitude and longitude must be provided together.");
      }

      const searchParams = new URLSearchParams();
      if (query) searchParams.set("q", query);
      if (location) searchParams.set("location", location);
      if (params.latitude !== undefined) searchParams.set("latitude", String(params.latitude));
      if (params.longitude !== undefined) searchParams.set("longitude", String(params.longitude));
      if (params.radius !== undefined) searchParams.set("radius", String(params.radius));
      if (params.count !== undefined) searchParams.set("count", String(params.count));
      if (params.country !== undefined) searchParams.set("country", params.country);
      if (params.searchLang !== undefined) searchParams.set("search_lang", params.searchLang);
      if (params.uiLang !== undefined) searchParams.set("ui_lang", params.uiLang);
      if (params.units !== undefined) searchParams.set("units", params.units);
      if (params.safesearch !== undefined) searchParams.set("safesearch", params.safesearch);
      if (params.spellcheck !== undefined) searchParams.set("spellcheck", String(params.spellcheck));

      const url = `${PLACE_ENDPOINT}?${searchParams.toString()}`;
      const response = await braveFetch("Brave place search", url, apiKey, signal);
      const data = await parseJson<PlaceResponse>(response, "Brave place search");

      const results = data.results ?? [];
      const addresses = data.addresses ?? [];
      const streets = data.streets ?? [];
      const cities = data.cities ?? [];
      const countries = data.countries ?? [];
      const regions = data.regions ?? [];
      const neighborhoods = data.neighborhoods ?? [];

      const total =
        results.length +
        addresses.length +
        streets.length +
        cities.length +
        countries.length +
        regions.length +
        neighborhoods.length;

      const label = query || location || "the given area";
      if (total === 0) {
        return {
          content: [{ type: "text", text: `No places found for: "${label}".` }],
          details: { query: label, results: 0 },
        };
      }

      const sections: string[] = [];
      if (results.length > 0) {
        sections.push(results.map(formatPlaceItem).join("\n"));
      }
      if (addresses.length > 0) {
        sections.push(`Addresses:\n${addresses.map(formatAddressItem).join("\n")}`);
      }
      if (streets.length > 0) {
        sections.push(`Streets:\n${streets.map(formatAddressItem).join("\n")}`);
      }
      const geoBuckets: Array<[string, GeoPlace[]]> = [
        ["Cities", cities],
        ["Countries", countries],
        ["Regions", regions],
        ["Neighborhoods", neighborhoods],
      ];
      for (const [bucketLabel, items] of geoBuckets) {
        if (items.length > 0) {
          sections.push(`${bucketLabel}:\n${items.map(formatGeoPlace).join("\n")}`);
        }
      }

      const headingParts = ["Places"];
      if (query) headingParts.push(`matching "${query}"`);
      if (data.location?.name) headingParts.push(`near ${data.location.name}`);

      return {
        content: [{ type: "text", text: `${headingParts.join(" ")}:\n${sections.join("\n\n")}` }],
        details: { query: label, results: total },
      };
    },
    renderCall(args, theme, context) {
      const raw =
        args.query ??
        args.location ??
        (args.latitude !== undefined && args.longitude !== undefined
          ? `${args.latitude}, ${args.longitude}`
          : "");
      const shown = raw.length > 120 ? `${raw.slice(0, 117)}...` : raw;
      let text = theme.fg("toolTitle", theme.bold("place_search ")) + theme.fg("accent", shown);
      if (!context.expanded) text += " " + theme.fg("dim", `(${keyHint("app.tools.expand", "to expand")})`);
      return new Text(text, 0, 0);
    },
    renderResult(result, { expanded, isPartial }, theme) {
      if (isPartial) return new Text(theme.fg("warning", "Searching..."), 0, 0);
      if (!expanded) return new Text("", 0, 0);

      const output = textContent(result);
      return new Text(theme.fg(resultIsError(result) ? "error" : "muted", output || "No content"), 0, 0);
    },
  });
}
