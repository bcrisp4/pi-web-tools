import { rm } from "node:fs/promises";
import { DEFAULT_MAX_BYTES, DEFAULT_MAX_LINES } from "@earendil-works/pi-coding-agent";
import { afterEach, expect, test, vi } from "vitest";

const { testHome, undiciFetch } = vi.hoisted(() => {
  const { mkdtempSync } = require("node:fs") as typeof import("node:fs");
  const { tmpdir } = require("node:os") as typeof import("node:os");
  const { join } = require("node:path") as typeof import("node:path");
  return {
    testHome: mkdtempSync(join(tmpdir(), "pi-web-tools-ext-")),
    undiciFetch: vi.fn(),
  };
});

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => testHome };
});

vi.mock("undici", async (importOriginal) => {
  const actual = await importOriginal<typeof import("undici")>();
  return { ...actual, fetch: undiciFetch };
});

import { registerWebTools } from "../src/index.js";
import type { BlocklistStatus } from "../src/blocklist.js";

afterEach(async () => {
  vi.useRealTimers();
  undiciFetch.mockReset();
  await rm(testHome, { recursive: true, force: true });
});

const currentStatus: BlocklistStatus = {
  version: 1 as const,
  refreshedAt: Date.now(),
  sources: {
    urlhaus: { domains: ["urlhaus.example"] },
    hageziTif: { domains: [] },
    certPolska: { domains: [] },
    openPhish: { domains: [] },
  },
};

function store(status = currentStatus) {
  return {
    check: () => undefined,
    ensureCurrent: vi.fn(async () => status),
    refresh: vi.fn(async () => status),
    status: vi.fn(async () => status),
  };
}

function registerWithCommands(dependencies: Parameters<typeof registerWebTools>[1]) {
  let webFetch: { execute: Function } | undefined;
  const commands = new Map<string, { handler: Function }>();
  registerWebTools({
    registerTool: (definition: { name: string; execute: Function }) => {
      if (definition.name === "web_fetch") webFetch = definition;
    },
    registerCommand: (name: string, definition: { handler: Function }) => commands.set(name, definition),
  } as never, dependencies);
  if (!webFetch) throw new Error("Missing web_fetch");
  return { webFetch, commands };
}

test("registers web_fetch, the search tools, and the web tools commands", () => {
  const tools: Array<{ name: string }> = [];
  const commands: string[] = [];
  registerWebTools({
    registerTool: (tool: { name: string }) => tools.push(tool),
    registerCommand: (name: string) => commands.push(name),
  } as never);

  expect(tools.map((tool) => tool.name)).toEqual([
    "web_fetch",
    "web_search",
    "image_search",
    "news_search",
    "place_search",
  ]);
  expect(commands).toEqual(["web-tools-refresh", "web-tools-status"]);
});

test("web_fetch returns page text and a cache warning", async () => {
  const blocklistStore = store();
  const { webFetch } = registerWithCommands({
    store: blocklistStore,
    fetcher: {
      fetch: async () => ({
        url: "https://example.com/",
        contentType: "text/plain",
        text: "Page text",
        redirects: 0,
        warning: "Threat blocklist cache is unavailable.",
      }),
    },
  });

  const result = await webFetch.execute("call", { url: "https://example.com/" });
  expect(blocklistStore.ensureCurrent).toHaveBeenCalledOnce();
  expect(result.content[0].text).toContain("Page text");
  expect(result.content[0].text).toContain("Warning: Threat blocklist cache is unavailable.");
});

test("web_fetch runs ensureCurrent before the page fetch", async () => {
  const events: string[] = [];
  const blocklistStore = store();
  blocklistStore.ensureCurrent.mockImplementation(async () => {
    events.push("ensureCurrent");
    return currentStatus;
  });
  const fetch = vi.fn(async () => {
    events.push("fetch");
    return {
      url: "https://example.com/",
      contentType: "text/plain",
      text: "Page text",
      redirects: 0,
    };
  });
  const { webFetch } = registerWithCommands({ store: blocklistStore, fetcher: { fetch } });

  await webFetch.execute("call", { url: "https://example.com/" });

  expect(events).toEqual(["ensureCurrent", "fetch"]);
});

test("web_fetch warns when blocklist refresh fails and the cached status is unavailable", async () => {
  const unavailableStatus: BlocklistStatus = {
    version: 1,
    sources: {
      urlhaus: { domains: [] },
      hageziTif: { domains: [] },
      certPolska: { domains: [] },
      openPhish: { domains: [] },
    },
    cacheError: "corrupt cache file",
  };
  const blocklistStore = store(unavailableStatus);
  blocklistStore.ensureCurrent.mockRejectedValue(new Error("source unavailable"));
  const fetch = vi.fn(async () => ({
    url: "https://example.com/",
    contentType: "text/plain",
    text: "Page text",
    redirects: 0,
  }));
  const { webFetch } = registerWithCommands({ store: blocklistStore, fetcher: { fetch } });

  const result = await webFetch.execute("call", { url: "https://example.com/" });
  expect(fetch).toHaveBeenCalledOnce();
  expect(result.content[0].text).toContain("Warning: Threat blocklist cache is unavailable.");
});

test("web_fetch warns that the cache is stale when a refresh rejection leaves a valid cached status", async () => {
  const blocklistStore = store();
  blocklistStore.ensureCurrent.mockRejectedValue(new Error("source unavailable"));
  const fetch = vi.fn(async () => ({
    url: "https://example.com/",
    status: 200,
    contentType: "text/plain",
    text: "Page text",
    redirects: 0,
  }));
  const { webFetch } = registerWithCommands({ store: blocklistStore, fetcher: { fetch } });

  const result = await webFetch.execute("call", { url: "https://example.com/" });
  expect(result.content[0].text).toContain("Warning: Threat blocklist cache is stale.");
});

test("web_fetch preserves cache warnings even when page text is truncated", async () => {
  const staleStatus: BlocklistStatus = {
    version: 1,
    refreshedAt: Date.now(),
    sources: {
      urlhaus: { domains: ["urlhaus.example"], error: "410" },
      hageziTif: { domains: [] },
      certPolska: { domains: [] },
      openPhish: { domains: [] },
    },
  };
  const { webFetch } = registerWithCommands({
    store: store(staleStatus),
    fetcher: {
      fetch: async () => ({
        url: "https://example.com/",
        status: 200,
        contentType: "text/plain",
        text: "line\n".repeat(3000),
        redirects: 0,
      }),
    },
  });

  const result = await webFetch.execute("call", { url: "https://example.com/" });
  expect(result.content[0].text).toContain("Warning: Threat blocklist cache is stale.");
  expect(result.content[0].text).toContain("[output truncated]");
});

test("a long final URL cannot hide a stale blocklist warning", async () => {
  const { webFetch } = registerWithCommands({
    store: store(),
    fetcher: {
      fetch: async () => ({
        url: "https://example.com/" + "x".repeat(DEFAULT_MAX_BYTES),
        contentType: "text/plain",
        text: "Page text",
        warning: "Threat blocklist cache is stale.",
        redirects: 0,
      }),
    },
  });
  const result = await webFetch.execute("call", { url: "https://example.com/" });
  expect(result.content[0].text).toContain("Warning: Threat blocklist cache is stale.");
  expect(Buffer.byteLength(result.content[0].text)).toBeLessThanOrEqual(DEFAULT_MAX_BYTES);
});

test("web_fetch surfaces HTTP status codes in formatted output", async () => {
  const { webFetch } = registerWithCommands({
    store: store(),
    fetcher: {
      fetch: async () => ({
        url: "https://example.com/ok",
        status: 200,
        contentType: "text/plain",
        text: "OK",
        redirects: 0,
      }),
    },
  });

  const result = await webFetch.execute("call", { url: "https://example.com/ok" });
  expect(result.content[0].text).toContain("Status: 200");
});

test("web_fetch rethrows immediately when aborted during blocklist refresh", async () => {
  const controller = new AbortController();
  const blocklistStore = store();
  blocklistStore.ensureCurrent.mockImplementation(async () => {
    controller.abort();
    throw new DOMException("Aborted", "AbortError");
  });
  const fetch = vi.fn();
  const { webFetch } = registerWithCommands({ store: blocklistStore, fetcher: { fetch } });

  await expect(webFetch.execute("call", { url: "https://example.com/" }, controller.signal))
    .rejects.toThrow("Aborted");
  expect(fetch).not.toHaveBeenCalled();
});

test("web-tools-status displays cacheError when cache is corrupt", async () => {
  const corruptStatus: BlocklistStatus = {
    version: 1,
    sources: {
      urlhaus: { domains: [] },
      hageziTif: { domains: [] },
      certPolska: { domains: [] },
      openPhish: { domains: [] },
    },
    cacheError: "corrupt cache file",
  };
  const { commands } = registerWithCommands({ store: store(corruptStatus) });
  const notify = vi.fn();

  await commands.get("web-tools-status")!.handler([], { ui: { notify } });
  expect(notify.mock.calls[0]![0]).toContain("Cache error: corrupt cache file");
});

test("commands report source counts and errors, cache age, and unique domains", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-08-13T12:00:05.000Z"));
  const status = {
    version: 1 as const,
    refreshedAt: Date.parse("2026-08-13T12:00:00.000Z"),
    sources: {
      urlhaus: { domains: ["shared.example", "urlhaus.example"] },
      hageziTif: { domains: [] },
      certPolska: { domains: ["shared.example", "cert.example"], error: "source unavailable" },
      openPhish: { domains: [] },
    },
  };
  const blocklistStore = store(status);
  const { commands } = registerWithCommands({ store: blocklistStore });
  const notify = vi.fn();
  const context = { ui: { notify } };

  await commands.get("web-tools-refresh")!.handler([], context);
  await commands.get("web-tools-status")!.handler([], context);

  expect(blocklistStore.refresh).toHaveBeenCalledOnce();
  expect(blocklistStore.status).toHaveBeenCalledOnce();
  expect(notify.mock.calls[0]![0]).toContain("urlhaus: 2 domains");
  expect(notify.mock.calls[0]![0]).toContain("certPolska: 2 domains, error: source unavailable");
  expect(notify.mock.calls[1]![0]).toContain("Cache age: 5000 ms");
  expect(notify.mock.calls[1]![0]).toContain("Total domains: 3");
  expect(notify.mock.calls[1]![0]).toContain("openPhish: 0 domains");
});

test("threat feed requests reject redirects", async () => {
  undiciFetch.mockImplementation(async () => ({
    ok: true,
    body: new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("malware.com\n"));
        controller.close();
      },
    }),
  }));
  const { commands } = registerWithCommands(undefined);

  await commands.get("web-tools-refresh")!.handler([], { ui: { notify: vi.fn() } });

  expect(undiciFetch).toHaveBeenCalledTimes(4);
  for (const [, options] of undiciFetch.mock.calls) {
    expect(options).toMatchObject({ redirect: "error", credentials: "omit" });
  }
});

test("web_fetch marks a truncated long single-line response", async () => {
  const { webFetch } = registerWithCommands({
    store: store(),
    fetcher: {
      fetch: async () => ({
        url: "https://example.com/",
        contentType: "text/plain",
        text: "x".repeat(60 * 1024),
        redirects: 0,
      }),
    },
  });

  const result = await webFetch.execute("call", { url: "https://example.com/" });

  expect(result.content[0].text).toContain("[output truncated]");
  expect(result.details.truncation.truncated).toBe(true);
});

test("web_fetch keeps the leading prefix when the first formatted line exceeds the byte limit", async () => {
  const hugeUrl = `https://example.com/${"y".repeat(60 * 1024)}`;
  const { webFetch } = registerWithCommands({
    store: store(),
    fetcher: {
      fetch: async () => ({
        url: hugeUrl,
        contentType: "text/plain",
        text: "Page text",
        redirects: 0,
      }),
    },
  });

  const result = await webFetch.execute("call", { url: hugeUrl });

  expect(result.content[0].text).toMatch(/^Fetched: https:\/\/example\.com\//);
  expect(result.content[0].text).toContain("[output truncated]");
  expect(result.details.truncation.truncated).toBe(true);
});

test("web_fetch keeps the leading prefix when the first line fits the full budget but not the marker-reserved budget", async () => {
  const marker = "[output truncated]";
  const markerBytes = Buffer.byteLength(marker, "utf8");
  const contentLimitBytes = DEFAULT_MAX_BYTES - markerBytes - 1;

  // Build a URL so "Fetched: <url>" lands strictly between contentLimitBytes
  // (the reserved-budget limit) and DEFAULT_MAX_BYTES (the full-budget limit).
  // truncateHead() accepts this line against the full budget, but the
  // marker-reserved inner truncation rejects it and reports
  // firstLineExceedsLimit, which must not be allowed to drop the prefix.
  const staticPrefix = "Fetched: https://example.com/";
  const targetFirstLineBytes = contentLimitBytes + Math.floor((DEFAULT_MAX_BYTES - contentLimitBytes) / 2);
  const pathLength = targetFirstLineBytes - Buffer.byteLength(staticPrefix, "utf8");
  const hugeUrl = `https://example.com/${"a".repeat(pathLength)}`;
  const firstLineBytes = Buffer.byteLength(`Fetched: ${hugeUrl}`, "utf8");
  expect(firstLineBytes).toBeGreaterThan(contentLimitBytes);
  expect(firstLineBytes).toBeLessThan(DEFAULT_MAX_BYTES);

  const { webFetch } = registerWithCommands({
    store: store(),
    fetcher: {
      fetch: async () => ({
        url: hugeUrl,
        contentType: "text/plain",
        // Enough trailing content that the full formatted output still
        // exceeds DEFAULT_MAX_BYTES and requires truncation.
        text: "Page text\n" + "b".repeat(10 * 1024),
        redirects: 0,
      }),
    },
  });

  const result = await webFetch.execute("call", { url: hugeUrl });
  const text = result.content[0].text as string;

  expect(text).toMatch(/^Fetched: https:\/\/example\.com\//);
  expect(text).toContain("[output truncated]");
  expect(result.details.truncation.truncated).toBe(true);
  expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(DEFAULT_MAX_BYTES);
  expect(text.split("\n").length).toBeLessThanOrEqual(DEFAULT_MAX_LINES);
});
