import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_LINES,
  truncateHead,
  type ExtensionAPI,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { Agent, fetch as undiciFetch } from "undici";
import {
  BLOCKLIST_SOURCES,
  BlocklistStore,
  type BlocklistSource,
  type BlocklistStatus,
} from "./blocklist.js";
import { createPinnedRequest, createWebFetcher, type WebFetcher } from "./fetch.js";
import { registerBraveSearchTools } from "./search.js";

const STATE_DIR = join(homedir(), ".pi", "agent", "state", "web-tools");
const SOURCE_MAX_BYTES = 20 * 1024 * 1024;
const SOURCE_TIMEOUT_MS = 30_000;
const CACHE_UNAVAILABLE_WARNING = "Threat blocklist cache is unavailable.";
const TRUNCATION_MARKER = "[output truncated]";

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
    description: "Retrieve static public HTML, plain text, Markdown, or JSON. This tool blocks local targets and known malicious domains.",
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
      } catch {
        refreshWarning = await warningAfterRefreshFailure(store);
      }

      const page = await fetcher.fetch({ url }, signal);
      const warning = page.warning ?? refreshWarning;
      const output = formatFetchResult(page, warning);
      const truncation = truncateFetchResult(output);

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
      const status = await store.refresh();
      ctx.ui.notify(formatRefreshStatus(status), "info");
    },
  });

  pi.registerCommand("web-tools-status", {
    description: "Show web tools threat blocklist cache status",
    handler: async (_args, ctx) => {
      const status = await store.status();
      ctx.ui.notify(formatCacheStatus(status), "info");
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

  await mkdir(STATE_DIR, { recursive: true });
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
    if (!response.ok) throw new Error(`threat feed request failed: ${response.status}`);
    return await response.text();
  } finally {
    await agent.close();
  }
}

async function warningAfterRefreshFailure(store: BlocklistStoreDependency): Promise<string | undefined> {
  try {
    return cacheWarning(await store.status());
  } catch {
    return CACHE_UNAVAILABLE_WARNING;
  }
}

function cacheWarning(status: BlocklistStatus): string | undefined {
  if (status.cacheError || domainCount(status) === 0) return CACHE_UNAVAILABLE_WARNING;
  if (Object.values(status.sources).some((source) => source.error)) {
    return "Threat blocklist cache is stale.";
  }
  return undefined;
}

function truncateFetchResult(output: string) {
  const truncation = truncateHead(output, {
    maxBytes: DEFAULT_MAX_BYTES,
    maxLines: DEFAULT_MAX_LINES,
  });
  if (!truncation.truncated) return truncation;

  const contentLimit = {
    maxBytes: DEFAULT_MAX_BYTES - Buffer.byteLength(TRUNCATION_MARKER, "utf8") - 1,
    maxLines: DEFAULT_MAX_LINES - 1,
  };

  let content: string;
  if (truncation.firstLineExceedsLimit) {
    // truncateHead cannot keep a leading prefix when the first line alone
    // exceeds the byte limit. Truncate that line by hand so the caller still
    // sees the start of the output instead of an empty body.
    const firstLine = output.split("\n", 1)[0] ?? "";
    const prefix = truncateStringToBytes(firstLine, contentLimit.maxBytes);
    content = prefix ? `${prefix}\n${TRUNCATION_MARKER}` : TRUNCATION_MARKER;
  } else {
    const reserved = truncateHead(output, contentLimit);
    if (reserved.firstLineExceedsLimit) {
      // The first line fits the full byte budget but not the smaller
      // budget reserved for the truncation marker. truncateHead() reports
      // this by returning empty content, which would otherwise drop the
      // leading prefix entirely. Truncate the first line by hand instead.
      const firstLine = output.split("\n", 1)[0] ?? "";
      const prefix = truncateStringToBytes(firstLine, contentLimit.maxBytes);
      content = prefix ? `${prefix}\n${TRUNCATION_MARKER}` : TRUNCATION_MARKER;
    } else {
      content = reserved.content ? `${reserved.content}\n${TRUNCATION_MARKER}` : TRUNCATION_MARKER;
    }
  }

  const outputLines = content.split("\n").length;

  return {
    ...truncation,
    content,
    outputLines,
    outputBytes: Buffer.byteLength(content, "utf8"),
  };
}

function truncateStringToBytes(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";

  let bytes = 0;
  let end = 0;

  for (let i = 0; i < text.length; ) {
    const codePoint = text.codePointAt(i);
    if (codePoint === undefined) break;
    const char = String.fromCodePoint(codePoint);
    const charBytes = Buffer.byteLength(char, "utf8");

    if (bytes + charBytes > maxBytes) break;

    bytes += charBytes;
    i += char.length;
    end = i;
  }

  return text.slice(0, end);
}

function formatFetchResult(
  page: { url: string; contentType: string; text: string; redirects: number },
  warning: string | undefined,
): string {
  const parts = [
    `Fetched: ${page.url}`,
    `Content-Type: ${page.contentType}`,
    `Redirects: ${page.redirects}`,
    "",
    page.text,
  ];
  if (warning) parts.push("", `Warning: ${warning}`);
  return parts.join("\n");
}

function formatRefreshStatus(status: BlocklistStatus): string {
  return ["Web tools blocklist refresh", ...formatSourceStatus(status)].join("\n");
}

function formatCacheStatus(status: BlocklistStatus): string {
  const age = status.refreshedAt ? `${Math.max(0, Date.now() - status.refreshedAt)} ms` : "unavailable";
  return [
    "Web tools blocklist status",
    `Cache age: ${age}`,
    `Total domains: ${domainCount(status)}`,
    ...formatSourceStatus(status),
  ].join("\n");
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
