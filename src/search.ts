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
 * Requires the `BRAVE_API_KEY` environment variable.
 */
import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { StringEnum } from "@earendil-works/pi-ai";
import { Container, Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { braveSearch } from "./brave.js";
import { appendGoggles, GogglesParam, validateGoggles } from "./goggles.js";
import { truncateToolOutput } from "./truncate.js";

const DEFAULT_COUNT = 10;
const DEFAULT_NEWS_COUNT = 20;
const DEFAULT_IMAGE_COUNT = 50;
const DEFAULT_PLACE_COUNT = 20;
const DEFAULT_MAX_TOKENS = 4096;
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

function stringEnum<const T extends readonly string[]>(
  values: T,
  options?: { description?: string; default?: T[number] },
) {
  return Type.Unsafe<T[number]>(StringEnum(values, options));
}

function textContent(result: { content: Array<{ type: string; text?: string }> }): string {
  return result.content
    .filter((item): item is { type: "text"; text: string } => item.type === "text" && typeof item.text === "string")
    .map((item) => item.text)
    .join("\n");
}

type SearchRenderContext = Parameters<NonNullable<ToolDefinition["renderCall"]>>[2];
type SearchTheme = Parameters<NonNullable<ToolDefinition["renderCall"]>>[1];

function createSearchRenderers<TArgs>(
  toolName: string,
  extractSummary: (args: Partial<TArgs> | undefined) => string,
) {
  return {
    renderCall(
      args: TArgs,
      theme: SearchTheme,
      context: SearchRenderContext,
    ) {
      const raw = extractSummary(args);
      const shown = raw.length > 120 ? `${raw.slice(0, 117)}...` : raw;
      let text = theme.fg("toolTitle", theme.bold(`${toolName} `)) + theme.fg("accent", shown);
      if (!context.expanded) {
        const hint = context.keyHint("app.tools.expand", "to expand");
        if (hint) text += " " + theme.fg("dim", `(${hint})`);
      }
      return new Text(text, 0, 0);
    },
    renderResult(
      result: { content: Array<{ type: string; text?: string }> },
      { expanded, isPartial }: { expanded: boolean; isPartial: boolean },
      theme: SearchTheme,
      context: SearchRenderContext,
    ) {
      if (isPartial) return new Text(theme.fg("warning", "Searching..."), 0, 0);

      const output = textContent(result);
      if (context.isError) {
        return new Text(theme.fg("error", output || "Search failed"), 0, 0);
      }
      if (!expanded) return new Container();

      return new Text(theme.fg("muted", output || "No content"), 0, 0);
    },
  };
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
        stringEnum(["strict", "balanced", "lenient", "disabled"] as const, {
          description: "Relevance threshold for including content.",
        }),
      ),
      safesearch: Type.Optional(
        stringEnum(["off", "moderate", "strict"] as const, {
          description: "Adult content filtering.",
        }),
      ),
      goggles: GogglesParam,
    }),
    async execute(_toolCallId, params, signal) {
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

      const data = await braveSearch<BraveResponse>("web", "Brave search", searchParams, signal);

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

      const truncation = truncateToolOutput(sections.join("\n\n"));
      return {
        content: [{ type: "text", text: truncation.content }],
        details: { query, results: resultCount, ...(truncation.truncated ? { truncation } : {}) },
      };
    },
    ...createSearchRenderers<{ query?: string }>("web_search", (args) =>
      typeof args?.query === "string" ? args.query : "",
    ),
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
      searchLang: Type.Optional(Type.String({ description: 'Language for search results, such as "en".' })),
      safesearch: Type.Optional(
        stringEnum(["off", "strict"] as const, {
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

      const data = await braveSearch<ImageResponse>("image", "Brave image search", searchParams, signal);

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

      const truncation = truncateToolOutput(`${heading}\n${results.map(formatImageItem).join("\n")}`);
      return {
        content: [{ type: "text", text: truncation.content }],
        details: { ...details, ...(truncation.truncated ? { truncation } : {}) },
      };
    },
    ...createSearchRenderers<{ query?: string }>("image_search", (args) =>
      typeof args?.query === "string" ? args.query : "",
    ),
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
        stringEnum(["off", "moderate", "strict"] as const, {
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

      const data = await braveSearch<NewsResponse>("news", "Brave news search", searchParams, signal);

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
      const truncation = truncateToolOutput(`News results for "${query}":\n${text}`);
      return {
        content: [{ type: "text", text: truncation.content }],
        details: { ...details, ...(truncation.truncated ? { truncation } : {}) },
      };
    },
    ...createSearchRenderers<{ query?: string }>("news_search", (args) =>
      typeof args?.query === "string" ? args.query : "",
    ),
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
        stringEnum(["metric", "imperial"] as const, {
          description: "Units of measurement for distance values.",
        }),
      ),
      safesearch: Type.Optional(
        stringEnum(["off", "moderate", "strict"] as const, {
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

      const data = await braveSearch<PlaceResponse>("place", "Brave place search", searchParams, signal);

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

      const truncation = truncateToolOutput(`${headingParts.join(" ")}:\n${sections.join("\n\n")}`);
      return {
        content: [{ type: "text", text: truncation.content }],
        details: { query: label, results: total, ...(truncation.truncated ? { truncation } : {}) },
      };
    },
    ...createSearchRenderers<{ query?: string; location?: string; latitude?: number; longitude?: number }>(
      "place_search",
      (args) =>
        (typeof args?.query === "string" && args.query) ||
        (typeof args?.location === "string" && args.location) ||
        (args?.latitude !== undefined && args?.longitude !== undefined
          ? `${args.latitude}, ${args.longitude}`
          : ""),
    ),
  });
}
