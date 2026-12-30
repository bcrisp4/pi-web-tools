import { describe, expect, test } from "vitest";
import {
  createValidatedLookup,
  createWebFetcher,
  type HttpResponse,
} from "../fetch.js";

function response(status: number, headers: Record<string, string>, body: string): HttpResponse {
  return { status, headers: new Headers(headers), body: new TextEncoder().encode(body) };
}

describe("page retrieval", () => {
  test("follows a validated redirect and returns extracted content", async () => {
    const visited: string[] = [];
    const fetcher = createWebFetcher({
      checkBlocklist: () => undefined,
      request: async (url) => {
        visited.push(url.href);
        if (url.pathname === "/start") return response(302, { location: "/guide" }, "");
        return response(200, { "content-type": "text/html" }, "<main><h1>Guide</h1></main>");
      },
    });

    await expect(fetcher.fetch({ url: "https://example.com/start" })).resolves.toMatchObject({
      url: "https://example.com/guide",
      text: "Guide",
      redirects: 1,
    });
    expect(visited).toEqual(["https://example.com/start", "https://example.com/guide"]);
  });

  test("blocks a listed hostname before a request", async () => {
    const fetcher = createWebFetcher({
      checkBlocklist: () => "evil.example",
      request: async () => response(200, { "content-type": "text/plain" }, "unexpected"),
    });

    await expect(fetcher.fetch({ url: "https://cdn.evil.com/" }))
      .rejects.toThrow("threat blocklist");
  });

  test("rejects a redirect to a local target", async () => {
    const fetcher = createWebFetcher({
      checkBlocklist: () => undefined,
      request: async () => response(302, { location: "http://127.0.0.1/" }, ""),
    });

    await expect(fetcher.fetch({ url: "https://example.com/" })).rejects.toThrow("IP literal");
  });

  test("rejects a response that exceeds the body limit", async () => {
    const fetcher = createWebFetcher({
      checkBlocklist: () => undefined,
      request: async () => response(200, { "content-type": "text/plain" }, "x".repeat(5 * 1024 * 1024 + 1)),
    });

    await expect(fetcher.fetch({ url: "https://example.com/" })).rejects.toThrow("response body");
  });

  test("rejects a streamed response that exceeds the body limit", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(3 * 1024 * 1024));
        controller.enqueue(new Uint8Array(3 * 1024 * 1024));
        controller.close();
      },
    });
    const fetcher = createWebFetcher({
      checkBlocklist: () => undefined,
      request: async () => ({
        status: 200,
        headers: new Headers({ "content-type": "text/plain" }),
        body,
      }),
    });

    await expect(fetcher.fetch({ url: "https://example.com/" })).rejects.toThrow("response body");
  });

  test("rejects an invalid declared body length", async () => {
    const fetcher = createWebFetcher({
      checkBlocklist: () => undefined,
      request: async () => response(200, { "content-length": "not-a-number", "content-type": "text/plain" }, "text"),
    });

    await expect(fetcher.fetch({ url: "https://example.com/" })).rejects.toThrow("response body");
  });

  test("returns a cache warning without a blocklist cache", async () => {
    const fetcher = createWebFetcher({
      checkBlocklist: () => undefined,
      cacheWarning: () => "Threat blocklist cache is unavailable.",
      request: async () => response(200, { "content-type": "text/plain" }, "text"),
    });

    await expect(fetcher.fetch({ url: "https://example.com/" })).resolves.toMatchObject({
      warning: "Threat blocklist cache is unavailable.",
    });
  });
});

describe("validated DNS lookup", () => {
  test("does not return a public address when any DNS result is local", async () => {
    const lookup = createValidatedLookup(async () => ["1.1.1.1", "127.0.0.1"]);
    const callback = (error: NodeJS.ErrnoException | null, addresses: unknown) => {
      expect(error).toBeInstanceOf(Error);
      expect(addresses).toBeUndefined();
    };

    await new Promise<void>((resolve, reject) => {
      lookup("example.com", {}, (error, addresses) => {
        try {
          callback(error, addresses);
          resolve();
        } catch (assertionError) {
          reject(assertionError);
        }
      });
    });
  });
});
