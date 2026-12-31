import { describe, expect, test } from "vitest";
import {
  createValidatedLookup,
  createWebFetcher,
  type HttpResponse,
} from "../src/fetch.js";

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
      status: 200,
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

  test.each(["not-a-number", "-1", "1.5"])("rejects an invalid declared body length %s", async (length) => {
    const fetcher = createWebFetcher({
      checkBlocklist: () => undefined,
      request: async () => response(200, { "content-length": length, "content-type": "text/plain" }, "text"),
    });

    await expect(fetcher.fetch({ url: "https://example.com/" })).rejects.toThrow("response body");
  });

  test("rejects unsupported content type before reading the response stream", async () => {
    let readStarted = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        readStarted = true;
        controller.enqueue(new Uint8Array(1024));
        controller.close();
      },
    }, { highWaterMark: 0 });
    const fetcher = createWebFetcher({
      checkBlocklist: () => undefined,
      request: async () => ({
        status: 200,
        headers: new Headers({ "content-type": "application/pdf" }),
        body,
      }),
    });

    await expect(fetcher.fetch({ url: "https://example.com/file.pdf" })).rejects.toThrow("content type");
    expect(readStarted).toBe(false);
  });

  test("enforces the redirect limit", async () => {
    const fetcher = createWebFetcher({
      checkBlocklist: () => undefined,
      request: async (url) => response(302, { location: `${url.pathname}x` }, ""),
    });

    await expect(fetcher.fetch({ url: "https://example.com/a" })).rejects.toThrow("redirect limit");
  });

  test.each([403, 404, 500])("rejects HTTP %i responses before reading the body", async (status) => {
    let readStarted = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        readStarted = true;
        controller.enqueue(new Uint8Array(1024));
        controller.close();
      },
    }, { highWaterMark: 0 });
    const fetcher = createWebFetcher({
      checkBlocklist: () => undefined,
      request: async () => ({
        status,
        headers: new Headers({ "content-type": "application/octet-stream" }),
        body,
      }),
    });

    await expect(fetcher.fetch({ url: "https://example.com/missing" })).rejects.toThrow(`HTTP ${status}`);
    expect(readStarted).toBe(false);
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
      lookup("example.com", { all: true }, (error, addresses) => {
        try {
          callback(error, addresses);
          resolve();
        } catch (assertionError) {
          reject(assertionError);
        }
      });
    });
  });

  test("returns a single address and family when options.all is falsy and an array when options.all is true", async () => {
    const lookup = createValidatedLookup(async () => [
      { address: "1.1.1.1", family: 4 },
      { address: "2606:4700:4700::1111", family: 6 },
    ]);

    const single = await new Promise<{ address: unknown; family: unknown }>((resolve, reject) => {
      lookup("example.com", {}, (error, address, family) => {
        if (error) reject(error);
        else resolve({ address, family });
      });
    });
    expect(single).toEqual({ address: "1.1.1.1", family: 4 });

    const all = await new Promise<unknown>((resolve, reject) => {
      lookup("example.com", { all: true }, (error, addresses) => {
        if (error) reject(error);
        else resolve(addresses);
      });
    });
    expect(all).toEqual([
      { address: "1.1.1.1", family: 4 },
      { address: "2606:4700:4700::1111", family: 6 },
    ]);
  });
});
