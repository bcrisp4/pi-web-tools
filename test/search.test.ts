import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";
import defaultExport, { registerWebTools } from "../index.js";

type ToolDefinition = {
  execute: (toolCallId: string, params: any, signal?: AbortSignal) => Promise<any>;
};

function registerTools(): Record<string, ToolDefinition> {
  const registeredTools: Record<string, ToolDefinition> = {};
  const mockPi = {
    registerTool: vi.fn((toolDefinition: ToolDefinition & { name: string }) => {
      registeredTools[toolDefinition.name] = toolDefinition;
    }),
    registerCommand: vi.fn(),
  } as unknown as ExtensionAPI;

  registerWebTools(mockPi);
  return registeredTools;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("combined web tools extension", () => {
  it("registers the search tools with the Pi extension harness", () => {
    const tools = registerTools();

    expect(Object.keys(tools)).toContain("web_search");
    expect(Object.keys(tools)).toContain("image_search");
    expect(Object.keys(tools)).toContain("news_search");
    expect(Object.keys(tools)).toContain("place_search");
  });

  it("executes image_search with the Brave API parameters", async () => {
    vi.stubEnv("BRAVE_API_KEY", "test-api-key");

    const fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: "OK",
      headers: new Headers(),
      json: async () => ({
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
    });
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
    const fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: "OK",
      headers: new Headers(),
      json: async () => ({ results: [] }),
    });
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
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        statusText: "OK",
        headers: new Headers(),
        json: async () => ({
          query: { show_strict_warning: true },
          results: [],
        }),
      }),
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
