import { once } from "node:events";
import { createServer } from "node:http";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";
import defaultExport, { registerWebTools } from "../src/index.js";

type ToolDefinition = {
  name: string;
  execute: (toolCallId: string, params: any, signal?: AbortSignal) => Promise<any>;
  renderCall?: (args: any, theme: any, context: any) => any;
  renderResult?: (result: any, options: any, theme: any, context: any) => any;
};

function registerTools() {
  const registeredTools: Record<string, ToolDefinition> = {};
  const mockPi = {
    registerTool: vi.fn((toolDefinition: ToolDefinition) => {
      registeredTools[toolDefinition.name] = toolDefinition;
    }),
    registerCommand: vi.fn(),
  } as unknown as ExtensionAPI;

  registerWebTools(mockPi);
  function tool(name: string) {
    const definition = registeredTools[name];
    if (!definition) throw new Error(`Missing tool: ${name}`);
    return definition;
  }
  return {
    web_search: tool("web_search"),
    image_search: tool("image_search"),
    news_search: tool("news_search"),
    place_search: tool("place_search"),
  };
}

function mockJsonResponse(body: unknown, init: { status?: number; statusText?: string; headers?: Record<string, string> } = {}) {
  const status = init.status ?? 200;
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: init.statusText ?? (status === 200 ? "OK" : "Error"),
    headers: new Headers(init.headers),
    body: { cancel: vi.fn(async () => undefined) },
    json: async () => body,
  };
}

function mockTheme() {
  return {
    fg: vi.fn((color: string, text: string) => `<${color}>${text}</${color}>`),
    bold: vi.fn((text: string) => `**${text}**`),
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("combined web tools extension", () => {
  it("default export registers all tools and commands", () => {
    const registeredTools: Record<string, unknown> = {};
    const mockPi = {
      registerTool: vi.fn((toolDefinition: { name: string }) => {
        registeredTools[toolDefinition.name] = toolDefinition;
      }),
      registerCommand: vi.fn(),
    } as unknown as ExtensionAPI;

    defaultExport(mockPi);

    expect(mockPi.registerTool).toHaveBeenCalledTimes(5);
    expect(mockPi.registerCommand).toHaveBeenCalledTimes(2);
    expect(registeredTools.web_fetch).toBeDefined();
    expect(registeredTools.image_search).toBeDefined();
  });
});

describe("web_search", () => {
  it("queries Brave LLM Context API and formats generic, map, and poi results", async () => {
    vi.stubEnv("BRAVE_API_KEY", "test-api-key");
    const fetchSpy = vi.fn().mockResolvedValue(
      mockJsonResponse({
        grounding: {
          generic: [
            { url: "https://docs.example.com/a", title: "Doc A", snippets: ["Snippet 1"] },
          ],
          map: [{ url: "https://maps.example.com/b", title: "Place B", snippets: ["Map snippet"] }],
          poi: { url: "https://poi.example.com/c", title: "POI C", snippets: ["POI info"] },
        },
        sources: {
          "https://docs.example.com/a": { hostname: "docs.example.com" },
        },
      }),
    );
    vi.stubGlobal("fetch", fetchSpy);

    const tools = registerTools();
    const result = await tools.web_search.execute("call-w1", {
      query: "typescript",
      count: 5,
      maxTokens: 2048,
      freshness: "pw",
      country: "gb",
      searchLang: "en",
      threshold: "balanced",
      safesearch: "moderate",
      goggles: ["$discard,site=spam.com", "https://example.com/goggle.txt"],
    });

    const [requestedUrl] = fetchSpy.mock.calls[0] as [string];
    const url = new URL(requestedUrl);
    expect(url.pathname).toBe("/res/v1/llm/context");
    expect(url.searchParams.get("q")).toBe("typescript");
    expect(url.searchParams.get("count")).toBe("5");
    expect(url.searchParams.get("maximum_number_of_tokens")).toBe("2048");
    expect(url.searchParams.get("freshness")).toBe("pw");
    expect(url.searchParams.get("country")).toBe("gb");
    expect(url.searchParams.get("search_lang")).toBe("en");
    expect(url.searchParams.get("context_threshold_mode")).toBe("balanced");
    expect(url.searchParams.get("safesearch")).toBe("moderate");
    expect(url.searchParams.getAll("goggles")).toEqual([
      "$discard,site=spam.com",
      "https://example.com/goggle.txt",
    ]);

    const text = result.content[0].text as string;
    expect(text).toContain("Doc A (docs.example.com)");
    expect(text).toContain("Local / map results:");
    expect(text).toContain("Point of interest:");
    expect(result.details).toMatchObject({ query: "typescript", results: 3 });
  });

  it("validates Goggles syntax, count, and multiline hosted URLs", async () => {
    vi.stubEnv("BRAVE_API_KEY", "test-api-key");
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const tools = registerTools();

    await expect(
      tools.web_search.execute("g1", { query: "test", goggles: "$exclude,site=reddit.com" }),
    ).rejects.toThrow(/Unknown Goggles action "\$exclude"/);

    await expect(
      tools.web_search.execute("g2", {
        query: "test",
        goggles: ["$boost,site=a.com", "$boost,site=b.com", "$boost,site=c.com", "$boost,site=d.com"],
      }),
    ).rejects.toThrow(/at most 3 values/);

    await expect(
      tools.web_search.execute("g3", {
        query: "test",
        goggles: "https://example.com/goggle.txt\n$invalid,site=bad.com",
      }),
    ).rejects.toThrow(/Unknown Goggles action "\$invalid"/);

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("truncates oversized search outputs to Pi limits", async () => {
    vi.stubEnv("BRAVE_API_KEY", "test-api-key");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        mockJsonResponse({
          grounding: {
            generic: [
              { url: "https://example.com/1", title: "Big", snippets: ["x".repeat(70 * 1024)] },
            ],
          },
        }),
      ),
    );

    const tools = registerTools();
    const result = await tools.web_search.execute("call-big", { query: "big" });
    expect(result.content[0].text).toContain("[output truncated]");
  });
});

describe("news_search", () => {
  it("queries Brave News Search API and formats articles with extra snippets", async () => {
    vi.stubEnv("BRAVE_API_KEY", "test-api-key");
    const fetchSpy = vi.fn().mockResolvedValue(
      mockJsonResponse({
        results: [
          {
            title: "Breaking Story",
            url: "https://news.example.com/story",
            description: "Summary text",
            age: "2 hours ago",
            page_age: "2026-12-30T10:00:00Z",
            profile: { name: "Example News" },
            extra_snippets: ["Extra detail"],
          },
        ],
        mutated_by_goggles: true,
      }),
    );
    vi.stubGlobal("fetch", fetchSpy);

    const tools = registerTools();
    const result = await tools.news_search.execute("call-n1", {
      query: "launch",
      count: 10,
      offset: 1,
      extraSnippets: true,
      goggles: "$boost=3,site=news.example.com",
    });

    const [requestedUrl] = fetchSpy.mock.calls[0] as [string];
    const url = new URL(requestedUrl);
    expect(url.pathname).toBe("/res/v1/news/search");
    expect(url.searchParams.get("offset")).toBe("1");
    expect(url.searchParams.get("extra_snippets")).toBe("true");
    expect(result.content[0].text).toContain("Breaking Story (Example News)");
    expect(result.content[0].text).toContain("Extra detail");
    expect(result.details).toMatchObject({ query: "launch", results: 1, mutatedByGoggles: true });
  });
});

describe("image_search", () => {
  it("executes image_search with the Brave API parameters", async () => {
    vi.stubEnv("BRAVE_API_KEY", "test-api-key");

    const fetchSpy = vi.fn().mockResolvedValue(
      mockJsonResponse({
        query: {
          altered: null,
          show_strict_warning: false,
        },
        results: [
          {
            title: "Golden Gate Bridge",
            url: "https://example.com/bridge",
            source: "example.com",
            page_fetched: "2025-08-13T12:00:00Z",
            thumbnail: {
              src: "https://imgs.search.brave.com/thumb",
              width: 500,
              height: 333,
            },
            properties: {
              url: "https://example.com/bridge.jpg",
              width: 1500,
              height: 1000,
            },
            confidence: "high",
          },
        ],
        extra: { might_be_offensive: false },
      }),
    );
    vi.stubGlobal("fetch", fetchSpy);

    const tools = registerTools();
    const result = await tools.image_search.execute("call-1", {
      query: "golden gate bridge",
      count: 2,
      country: "us",
      searchLang: "en",
      safesearch: "strict",
      spellcheck: true,
    });

    const [requestedUrl, requestInit] = fetchSpy.mock.calls[0] as [string, RequestInit];
    const url = new URL(requestedUrl);
    expect(url.pathname).toBe("/res/v1/images/search");
    expect(url.searchParams.get("q")).toBe("golden gate bridge");
    expect(url.searchParams.get("count")).toBe("2");
    expect(url.searchParams.get("country")).toBe("us");
    expect(url.searchParams.get("search_lang")).toBe("en");
    expect(url.searchParams.get("safesearch")).toBe("strict");
    expect(url.searchParams.get("spellcheck")).toBe("true");
    expect(requestInit.headers).toEqual({
      Accept: "application/json",
      "X-Subscription-Token": "test-api-key",
    });

    expect(result.content[0].text).toContain("Golden Gate Bridge (example.com)");
    expect(result.content[0].text).toContain("page: https://example.com/bridge");
    expect(result.content[0].text).toContain("image: https://example.com/bridge.jpg");
    expect(result.content[0].text).toContain("thumbnail: https://imgs.search.brave.com/thumb");
    expect(result.content[0].text).toContain("dimensions: 1500x1000");
    expect(result.content[0].text).toContain("confidence: high");
    expect(result.details).toEqual({
      query: "golden gate bridge",
      results: 1,
      alteredQuery: null,
      strictSafeSearchWarning: false,
      mightBeOffensive: false,
    });
  });

  it("uses the image API default count", async () => {
    vi.stubEnv("BRAVE_API_KEY", "test-api-key");
    const fetchSpy = vi.fn().mockResolvedValue(mockJsonResponse({ results: [] }));
    vi.stubGlobal("fetch", fetchSpy);

    const tools = registerTools();
    await tools.image_search.execute("call-2", { query: "mountains" });

    const [requestedUrl] = fetchSpy.mock.calls[0] as [string];
    expect(new URL(requestedUrl).searchParams.get("count")).toBe("50");
  });

  it("reports when strict SafeSearch removes relevant image results", async () => {
    vi.stubEnv("BRAVE_API_KEY", "test-api-key");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        mockJsonResponse({
          query: { show_strict_warning: true },
          results: [],
        }),
      ),
    );

    const tools = registerTools();
    const result = await tools.image_search.execute("call-3", { query: "blocked query" });

    expect(result.content).toEqual([
      {
        type: "text",
        text: 'No image results found for: "blocked query". Strict SafeSearch blocked relevant results.',
      },
    ]);
    expect(result.details).toEqual({
      query: "blocked query",
      results: 0,
      alteredQuery: null,
      strictSafeSearchWarning: true,
      mightBeOffensive: false,
    });
  });

  it("rejects an empty image query", async () => {
    vi.stubEnv("BRAVE_API_KEY", "test-api-key");
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    const tools = registerTools();
    await expect(tools.image_search.execute("call-4", { query: "   " })).rejects.toThrow(
      "The Brave image search query cannot be empty.",
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("place_search", () => {
  it("validates query/location/coordinate requirements", async () => {
    vi.stubEnv("BRAVE_API_KEY", "test-api-key");
    const tools = registerTools();

    await expect(tools.place_search.execute("p1", {})).rejects.toThrow(
      "place_search needs a query, a location, or coordinates.",
    );
    await expect(tools.place_search.execute("p2", { latitude: 51.5 })).rejects.toThrow(
      "place_search latitude and longitude must be provided together.",
    );
  });

  it("formats places, addresses, and geographic buckets", async () => {
    vi.stubEnv("BRAVE_API_KEY", "test-api-key");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        mockJsonResponse({
          location: { name: "London" },
          results: [
            {
              title: "Monmouth Coffee",
              categories: ["Coffee Shop"],
              postal_address: { displayAddress: "27 Monmouth St, London" },
              rating: { ratingValue: 4.7, bestRating: 5, reviewCount: 500 },
              opening_hours: { current_day: [{ abbr_name: "Mon", opens: "08:00", closes: "18:00" }] },
            },
          ],
          cities: [{ name: "London", country: "UK", coordinates: [51.5, -0.12] }],
        }),
      ),
    );

    const tools = registerTools();
    const result = await tools.place_search.execute("p3", {
      query: "coffee",
      location: "london uk",
      units: "metric",
    });

    const text = result.content[0].text as string;
    expect(text).toContain('Places matching "coffee" near London:');
    expect(text).toContain("Monmouth Coffee (Coffee Shop)");
    expect(text).toContain("Mon: 08:00-18:00");
    expect(text).toContain("Cities:\nLondon (UK) [51.5, -0.12]");
    expect(result.details).toMatchObject({ query: "coffee", results: 2 });
  });
});

describe("Brave API error handling and retries", () => {
  it("rejects missing or whitespace-only BRAVE_API_KEY", async () => {
    vi.stubEnv("BRAVE_API_KEY", "   ");
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const tools = registerTools();
    await expect(tools.web_search.execute("k1", { query: "test" })).rejects.toThrow("BRAVE_API_KEY is not set");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("does not forward the Brave token on a redirect", async ({ onTestFinished }) => {
    vi.stubEnv("BRAVE_API_KEY", "test-api-key");
    const forwarded: unknown[] = [];
    const server = createServer((request, response) => {
      if (request.url === "/search") {
        response.writeHead(302, { location: "/destination" }).end();
      } else {
        forwarded.push(request.headers["x-subscription-token"]);
        response.end("{}");
      }
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    onTestFinished(() => server[Symbol.asyncDispose]());
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing server address");
    const realFetch = fetch;
    vi.stubGlobal("fetch", (_url: string, init: RequestInit) =>
      realFetch(`http://127.0.0.1:${address.port}/search`, init));

    await expect(registerTools().web_search.execute("redirect", { query: "test" }))
      .rejects.toThrow(/request failed/);
    expect(forwarded).toEqual([]);
  });

  it("extracts nested Brave error.detail instead of generic type ErrorResponse", async () => {
    vi.stubEnv("BRAVE_API_KEY", "bad-key");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        mockJsonResponse(
          {
            type: "ErrorResponse",
            error: {
              id: "123",
              status: 401,
              code: "SUBSCRIPTION_TOKEN_INVALID",
              detail: "The provided subscription token is invalid.",
            },
          },
          { status: 401, statusText: "Unauthorized" },
        ),
      ),
    );

    const tools = registerTools();
    await expect(tools.web_search.execute("e1", { query: "test" })).rejects.toThrow(
      "Brave search failed (HTTP 401): The provided subscription token is invalid.",
    );
  });

  it("retries HTTP 429 once honoring Retry-After and returns the retry response", async () => {
    vi.stubEnv("BRAVE_API_KEY", "test-api-key");
    const first = mockJsonResponse({}, { status: 429, headers: { "retry-after": "0" } });
    const second = mockJsonResponse({
      grounding: { generic: [{ title: "Recovered", url: "https://example.com/" }] },
    });
    const fetchSpy = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    vi.stubGlobal("fetch", fetchSpy);

    const tools = registerTools();
    const result = await tools.web_search.execute("r1", { query: "rate limit" });

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(first.body.cancel).toHaveBeenCalledOnce();
    expect(result.content[0].text).toContain("Recovered");
  });

  it("aborts cleanly during a 429 retry wait with the tool label", async () => {
    vi.stubEnv("BRAVE_API_KEY", "test-api-key");
    const controller = new AbortController();
    const first = mockJsonResponse({}, { status: 429, headers: { "retry-after": "10" } });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(first));

    const tools = registerTools();
    const pending = tools.news_search.execute("r2", { query: "breaking" }, controller.signal);
    setTimeout(() => controller.abort(), 10);

    await expect(pending).rejects.toThrow("Brave news search request aborted.");
  });
});

describe("search tool renderers", () => {
  it("handles partial streaming args in renderCall and uses context.keyHint", () => {
    const tools = registerTools();
    const theme = mockTheme();
    const keyHint = vi.fn((id: string, desc: string) => `${id}:${desc}`);

    for (const name of ["web_search", "image_search", "news_search", "place_search"] as const) {
      const component = tools[name].renderCall!({}, theme, { expanded: false, keyHint });
      expect(component).toBeDefined();
    }
    expect(keyHint).toHaveBeenCalledWith("app.tools.expand", "to expand");
  });

  it("renders errors via context.isError even when collapsed", () => {
    const tools = registerTools();
    const theme = mockTheme();
    const errorResult = {
      content: [{ type: "text", text: "BRAVE_API_KEY is not set." }],
      details: {},
    };

    const collapsedError = tools.web_search.renderResult!(
      errorResult,
      { expanded: false, isPartial: false },
      theme,
      { isError: true },
    );
    const renderedLines = collapsedError.render(100).join("\n");
    expect(renderedLines).toContain("<error>BRAVE_API_KEY is not set.</error>");
  });
});
