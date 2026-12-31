import { promises as dns } from "node:dns";
import type { LookupFunction } from "node:net";
import { Agent, fetch as undiciFetch } from "undici";
import { assertSupportedContentType, extractDocumentText } from "./html.js";
import {
  assertPublicAddresses,
  type DnsAddress,
  validateInitialUrl,
  validateRedirectUrl,
  WebPolicyError,
} from "./policy.js";

export const MAX_REDIRECTS = 5;
export const MAX_BODY_BYTES = 5 * 1024 * 1024;
export const REQUEST_TIMEOUT_MS = 10_000;
export const CHAIN_TIMEOUT_MS = 30_000;

const REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308]);

export interface HttpResponse {
  status: number;
  headers: Headers;
  body: Uint8Array | ReadableStream<Uint8Array>;
  dispose?(): Promise<void>;
}

export interface WebFetchResult {
  url: string;
  status: number;
  contentType: string;
  text: string;
  redirects: number;
  warning?: string;
}

export interface WebFetcherDependencies {
  checkBlocklist(hostname: string): string | undefined;
  cacheWarning?(): string | undefined;
  request(url: URL, signal?: AbortSignal): Promise<HttpResponse>;
}

export interface WebFetcher {
  fetch(input: { url: string }, signal?: AbortSignal): Promise<WebFetchResult>;
}

export type DnsResolver = (
  hostname: string,
  options: { all: true; verbatim: true },
) => Promise<(DnsAddress | string)[]>;

export function createWebFetcher(dependencies: WebFetcherDependencies): WebFetcher {
  return {
    async fetch(input, signal) {
      const chainSignal = withDeadline(signal, CHAIN_TIMEOUT_MS);
      let url = validateInitialUrl(input.url);
      let redirects = 0;

      while (true) {
        assertAllowed(url, dependencies.checkBlocklist);
        const response = await dependencies.request(url, chainSignal);

        try {
          if (REDIRECT_STATUS_CODES.has(response.status)) {
            if (redirects >= MAX_REDIRECTS) {
              throw new WebPolicyError("redirect limit", String(MAX_REDIRECTS));
            }
            const location = response.headers.get("location");
            if (!location) throw new WebPolicyError("redirect location", url.href);
            url = validateRedirectUrl(location, url);
            redirects += 1;
            continue;
          }

          if (response.status < 200 || response.status >= 300) {
            throw new Error(`web_fetch failed (HTTP ${response.status}): ${url.href}`);
          }

          const contentType = response.headers.get("content-type") || "";
          assertSupportedContentType(contentType);

          const contentLength = response.headers.get("content-length");
          if (contentLength && isBodyTooLarge(contentLength)) {
            throw new WebPolicyError("response body", "content length exceeds limit");
          }

          const text = extractDocumentText(contentType, await readLimitedBody(response.body, MAX_BODY_BYTES));
          const warning = dependencies.cacheWarning?.();
          return {
            url: url.href,
            status: response.status,
            contentType,
            text,
            redirects,
            ...(warning ? { warning } : {}),
          };
        } finally {
          await response.dispose?.();
        }
      }
    },
  };
}

export function createValidatedLookup(resolver: DnsResolver = resolveDnsAddresses): LookupFunction {
  return (hostname, options, callback) => {
    void resolver(hostname, { all: true, verbatim: true }).then(
      (results) => {
        try {
          const records = results.map(toDnsAddress);
          assertPublicAddresses(records);
          if (options?.all) {
            callback(null, records);
          } else {
            callback(null, records[0].address, records[0].family);
          }
        } catch (error) {
          callback(toErrnoError(error), undefined as never);
        }
      },
      (error) => callback(toErrnoError(error), undefined as never),
    );
  };
}

export function createPinnedRequest(): WebFetcherDependencies["request"] {
  const lookup = createValidatedLookup();

  return async (url, signal) => {
    const agent = new Agent({
      connect: {
        autoSelectFamily: true,
        lookup,
      },
    });
    const requestSignal = withDeadline(signal, REQUEST_TIMEOUT_MS);

    try {
      const response = await undiciFetch(url, {
        method: "GET",
        redirect: "manual",
        credentials: "omit",
        headers: {
          Accept: "text/html, text/markdown, text/x-markdown, application/json;q=0.9, text/plain;q=0.8",
          "User-Agent": "pi-web-tools/0.1.0",
        },
        dispatcher: agent,
        signal: requestSignal,
      });
      const body = (response.body as ReadableStream<Uint8Array> | null) ?? new Uint8Array(0);

      return {
        status: response.status,
        headers: copyHeaders(response.headers),
        body,
        dispose: async () => {
          if (body instanceof ReadableStream) {
            await body.cancel().catch(() => undefined);
          }
          await agent.destroy();
        },
      };
    } catch (error) {
      await agent.destroy();
      throw error;
    }
  };
}

export async function readLimitedBody(body: HttpResponse["body"], maxBytes: number): Promise<string> {
  if (body instanceof Uint8Array) {
    if (body.byteLength > maxBytes) {
      throw new WebPolicyError("response body", "body exceeds limit");
    }
    return new TextDecoder().decode(body);
  }

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        throw new WebPolicyError("response body", "body exceeds limit");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

async function resolveDnsAddresses(hostname: string): Promise<DnsAddress[]> {
  const records = await dns.lookup(hostname, { all: true, verbatim: true });
  return records.map(({ address, family }) => ({ address, family: family as 4 | 6 }));
}

function toDnsAddress(record: DnsAddress | string): DnsAddress {
  if (typeof record === "string") {
    return { address: record, family: record.includes(":") ? 6 : 4 };
  }
  return record;
}

function assertAllowed(url: URL, checkBlocklist: WebFetcherDependencies["checkBlocklist"]): void {
  const match = checkBlocklist(url.hostname);
  if (match) throw new WebPolicyError("threat blocklist", match);
}

function isBodyTooLarge(contentLength: string): boolean {
  const trimmed = contentLength.trim();
  if (!/^\d+$/.test(trimmed)) return true;
  const size = Number(trimmed);
  return !Number.isSafeInteger(size) || size > MAX_BODY_BYTES;
}

function copyHeaders(source: { forEach(callback: (value: string, name: string) => void): void }): Headers {
  const headers = new Headers();
  source.forEach((value, name) => headers.set(name, value));
  return headers;
}

function withDeadline(signal: AbortSignal | undefined, timeout: number): AbortSignal {
  const deadline = AbortSignal.timeout(timeout);
  return signal ? AbortSignal.any([signal, deadline]) : deadline;
}

function toErrnoError(error: unknown): NodeJS.ErrnoException {
  if (error instanceof Error) return error as NodeJS.ErrnoException;
  return Object.assign(new Error(String(error)), { code: "EDNS" }) as NodeJS.ErrnoException;
}
