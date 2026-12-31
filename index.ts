import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { Agent, fetch as undiciFetch } from "undici";
import {
  BLOCKLIST_SOURCES,
  BlocklistStore,
  type BlocklistSource,
  type BlocklistStatus,
} from "./blocklist.js";
import { createPinnedRequest, createWebFetcher, readLimitedBody, type WebFetcher } from "./fetch.js";
import { registerBraveSearchTools } from "./search.js";
import { truncateToolOutput } from "./truncate.js";

const STATE_DIR = join(homedir(), ".pi", "agent", "state", "web-tools");
const SOURCE_MAX_BYTES = 20 * 1024 * 1024;
const SOURCE_TIMEOUT_MS = 30_000;
const CACHE_UNAVAILABLE_WARNING = "Threat blocklist cache is unavailable.";
const CACHE_STALE_WARNING = "Threat blocklist cache is stale.";

interface BlocklistStoreDependency {
  check(hostname: string): string | undefined;
  ensureCurrent(signal?: AbortSignal): Promise<BlocklistStatus>;
  refresh(signal?: AbortSignal): Promise<BlocklistStatus>;
  status(): Promise<BlocklistStatus>;
}

export interface WebToolsDependencies {
  fetcher?: {
    fetch(input: { url: string }, signal?: AbortSignal): Promise<{
      url: string;
      status?: number;
      contentType: string;
      text: string;
      redirects: number;
      warning?: string;
    }>;
  };
  store?: BlocklistStoreDependency;
}

export function registerWebTools(
  pi: Pick<ExtensionAPI, "registerTool" | "registerCommand">,
  dependencies: WebToolsDependencies = {},
): void {
  const store = dependencies.store ?? createStore();
  const fetcher = dependencies.fetcher ?? createFetcher(store);

  pi.registerTool({
    name: "web_fetch",
    label: "web_fetch",
    description:
      "Retrieve static public HTML, plain text, Markdown, or JSON. This tool blocks local targets and known malicious domains.",
    promptSnippet: "Fetch public web pages as safe extracted text",
    promptGuidelines: [
      "Use web_fetch for a specific public web page after the user provides its URL or web_search returns it.",
      "web_fetch cannot access JavaScript-rendered pages, PDF files, private hosts, local hosts, or known malicious domains.",
    ],
    parameters: Type.Object({
      url: Type.String({ description: "Public HTTP or HTTPS URL to retrieve" }),
    }),
    async execute(_toolCallId, { url }, signal) {
      let refreshWarning: string | undefined;
      try {
        const status = await store.ensureCurrent(signal);
        refreshWarning = cacheWarning(status);
      } catch (error) {
        if (signal?.aborted) throw error;
        refreshWarning = await warningAfterRefreshFailure(store);
      }

      const page = await fetcher.fetch({ url }, signal);
      const warning = page.warning ?? refreshWarning;
      const output = formatFetchResult(page, warning);
      const truncation = truncateToolOutput(output);

      return {
        content: [{ type: "text" as const, text: truncation.content }],
        details: { truncation },
      };
    },
  });

  registerBraveSearchTools(pi);

  pi.registerCommand("web-tools-refresh", {
    description: "Refresh the web tools threat blocklist cache",
    handler: async (_args, ctx) => {
      try {
        const status = await store.refresh();
        ctx.ui.notify(formatRefreshStatus(status), "info");
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        ctx.ui.notify(`Web tools blocklist refresh failed: ${message}`, "error");
      }
    },
  });

  pi.registerCommand("web-tools-status", {
    description: "Show web tools threat blocklist cache status",
    handler: async (_args, ctx) => {
      try {
        const status = await store.status();
        ctx.ui.notify(formatCacheStatus(status), "info");
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        ctx.ui.notify(`Web tools blocklist status failed: ${message}`, "error");
      }
    },
  });
}

export default function webToolsExtension(pi: ExtensionAPI): void {
  registerWebTools(pi);
}

function createStore(): BlocklistStore {
  return new BlocklistStore(STATE_DIR, loadThreatFeed, Date.now);
}

function createFetcher(store: BlocklistStoreDependency): WebFetcher {
  return createWebFetcher({
    checkBlocklist: (hostname) => store.check(hostname),
    cacheWarning: () => undefined,
    request: createPinnedRequest(),
  });
}

async function loadThreatFeed(source: BlocklistSource, url: string, signal?: AbortSignal): Promise<string> {
  const fixedUrl = BLOCKLIST_SOURCES[source];
  if (url !== fixedUrl) throw new Error("unexpected threat feed URL");

  const agent = new Agent({ maxResponseSize: SOURCE_MAX_BYTES });
  const deadline = AbortSignal.timeout(SOURCE_TIMEOUT_MS);
  const requestSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;

  try {
    const response = await undiciFetch(fixedUrl, {
      method: "GET",
      redirect: "error",
      credentials: "omit",
      dispatcher: agent,
      signal: requestSignal,
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`threat feed request failed: ${response.status}`);
    }
    if (!response.body) throw new Error("threat feed response has no body");
    return await readLimitedBody(response.body as ReadableStream<Uint8Array>, SOURCE_MAX_BYTES);
  } finally {
    await agent.destroy();
  }
}

async function warningAfterRefreshFailure(store: BlocklistStoreDependency): Promise<string> {
  try {
    const status = await store.status();
    if (status.cacheError || !hasDomains(status)) return CACHE_UNAVAILABLE_WARNING;
    return CACHE_STALE_WARNING;
  } catch {
    return CACHE_UNAVAILABLE_WARNING;
  }
}

function cacheWarning(status: BlocklistStatus): string | undefined {
  if (status.cacheError || !hasDomains(status)) return CACHE_UNAVAILABLE_WARNING;
  if (Object.values(status.sources).some((source) => source.error)) {
    return CACHE_STALE_WARNING;
  }
  return undefined;
}

function hasDomains(status: BlocklistStatus): boolean {
  return Object.values(status.sources).some((source) => source.domains.length > 0);
}

function formatFetchResult(
  page: { url: string; status?: number; contentType: string; text: string; redirects: number },
  warning: string | undefined,
): string {
  const header = [`Fetched: ${page.url}`];
  if (page.status !== undefined) header.push(`Status: ${page.status}`);
  header.push(`Content-Type: ${page.contentType}`, `Redirects: ${page.redirects}`);
  // Place warnings in the header before page text so head-truncation of large
  // pages cannot silently drop security notices.
  if (warning) header.push(`Warning: ${warning}`);
  return [...header, "", page.text].join("\n");
}

function formatRefreshStatus(status: BlocklistStatus): string {
  return ["Web tools blocklist refresh", ...formatSourceStatus(status)].join("\n");
}

function formatCacheStatus(status: BlocklistStatus): string {
  const age = status.refreshedAt ? `${Math.max(0, Date.now() - status.refreshedAt)} ms` : "unavailable";
  const lines = [
    "Web tools blocklist status",
    `Cache age: ${age}`,
    `Total domains: ${domainCount(status)}`,
  ];
  if (status.cacheError) lines.push(`Cache error: ${status.cacheError}`);
  return [...lines, ...formatSourceStatus(status)].join("\n");
}

function formatSourceStatus(status: BlocklistStatus): string[] {
  return (Object.keys(BLOCKLIST_SOURCES) as BlocklistSource[]).map((source) => {
    const sourceStatus = status.sources[source];
    const count = sourceStatus.domains.length;
    const update = sourceStatus.updatedAt ? `, updated: ${new Date(sourceStatus.updatedAt).toISOString()}` : "";
    const error = sourceStatus.error ? `, error: ${sourceStatus.error}` : "";
    return `${source}: ${count} domains${update}${error}`;
  });
}

function domainCount(status: BlocklistStatus): number {
  return new Set(Object.values(status.sources).flatMap((source) => source.domains)).size;
}
