import { randomUUID } from "node:crypto";
import { access, mkdir, open, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import ipaddr from "ipaddr.js";
import { normalizeHostname } from "./policy.js";

export const BLOCKLIST_REFRESH_MS = 24 * 60 * 60 * 1000;
export const BLOCKLIST_FAILURE_COOLDOWN_MS = 5 * 60 * 1000;
export const BLOCKLIST_CACHE_FILE = "blocklist.json";
export const BLOCKLIST_SOURCES = {
  urlhaus: "https://malware-filter.gitlab.io/malware-filter/urlhaus-filter-domains.txt",
  hageziTif: "https://raw.githubusercontent.com/hagezi/dns-blocklists/main/wildcard/tif.medium-onlydomains.txt",
  certPolska: "https://hole.cert.pl/domains/v2/domains.txt",
  openPhish: "https://raw.githubusercontent.com/openphish/public_feed/refs/heads/main/feed.txt",
} as const;

export type BlocklistSource = keyof typeof BLOCKLIST_SOURCES;

export interface CachedSource {
  domains: string[];
  updatedAt?: number;
  error?: string;
}

export interface BlocklistStatus {
  version: 1;
  refreshedAt?: number;
  sources: Record<BlocklistSource, CachedSource>;
  cacheError?: string;
}

export type FeedLoader = (source: BlocklistSource, url: string, signal?: AbortSignal) => Promise<string>;

export function parseFeedDomains(text: string): Set<string> {
  const domains = new Set<string>();

  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
      const urlToken = trimmed.split(/\s+/, 1)[0];
      try {
        const url = new URL(urlToken);
        domains.add(normalizeHostname(url.hostname));
      } catch {
        // Skip invalid URLs, IP literals, localhost, and non-public suffixes.
      }
      continue;
    }

    const uncommented = trimmed.split("#", 1)[0].trim();
    if (!uncommented) continue;

    const parts = uncommented.split(/\s+/);
    const candidates = parts.length > 1 && ipaddr.isValid(parts[0]) ? parts.slice(1) : [parts[0]];

    for (const candidate of candidates) {
      if (!candidate) continue;
      try {
        domains.add(normalizeHostname(candidate));
      } catch {
        // Skip invalid domains (IPs, localhost, non-public suffix, bare TLDs).
      }
    }
  }

  return domains;
}

export class BlocklistStore {
  private cachePath: string;
  private cachedStatus: BlocklistStatus | null = null;
  private domainSet: Set<string> = new Set();
  private refreshPromise: Promise<BlocklistStatus> | null = null;
  private lastFailedRefreshAt: number | undefined;

  constructor(
    private stateDir: string,
    private loadFeed: FeedLoader,
    private now: () => number,
  ) {
    this.cachePath = join(stateDir, BLOCKLIST_CACHE_FILE);
  }

  async ensureCurrent(signal?: AbortSignal): Promise<BlocklistStatus> {
    if (signal?.aborted) throw createAbortError();

    const status = await this.status();
    const needsRefresh =
      !status.refreshedAt || this.now() - status.refreshedAt >= BLOCKLIST_REFRESH_MS;

    if (!needsRefresh) {
      return status;
    }

    if (
      this.lastFailedRefreshAt !== undefined &&
      this.now() - this.lastFailedRefreshAt < BLOCKLIST_FAILURE_COOLDOWN_MS
    ) {
      return status;
    }

    return await this.refresh(signal);
  }

  refresh(signal?: AbortSignal): Promise<BlocklistStatus> {
    if (signal?.aborted) {
      return Promise.reject(createAbortError());
    }

    if (!this.refreshPromise) {
      this.refreshPromise = this.refreshCache().finally(() => {
        this.refreshPromise = null;
      });
    }

    return raceWithSignal(this.refreshPromise, signal);
  }

  private async refreshCache(): Promise<BlocklistStatus> {
    const currentStatus = await this.status();
    const nextStatus: BlocklistStatus = {
      ...currentStatus,
      sources: { ...currentStatus.sources },
    };

    const fetchPromises = Object.entries(BLOCKLIST_SOURCES).map(async ([source, url]) => {
      const sourceKey = source as BlocklistSource;
      try {
        const text = await this.loadFeed(sourceKey, url);
        const domains = Array.from(parseFeedDomains(text));
        if (domains.length === 0) throw new Error("empty threat feed");
        return { sourceKey, domains, updatedAt: this.now() };
      } catch (error) {
        return {
          sourceKey,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    });

    const results = await Promise.allSettled(fetchPromises);
    let hasAnyDomains = false;
    let anySourceSucceeded = false;

    for (const result of results) {
      if (result.status === "fulfilled") {
        const { sourceKey, domains, updatedAt, error } = result.value;
        const prior = nextStatus.sources[sourceKey];

        if (error) {
          nextStatus.sources[sourceKey] = {
            domains: prior?.domains || [],
            updatedAt: prior?.updatedAt,
            error,
          };
        } else if (domains) {
          anySourceSucceeded = true;
          nextStatus.sources[sourceKey] = {
            domains,
            updatedAt,
          };
        }

        if (nextStatus.sources[sourceKey].domains.length > 0) {
          hasAnyDomains = true;
        }
      }
    }

    if (anySourceSucceeded) {
      nextStatus.refreshedAt = this.now();
      this.lastFailedRefreshAt = undefined;
    } else {
      this.lastFailedRefreshAt = this.now();
    }

    if (hasAnyDomains) {
      delete nextStatus.cacheError;
      await this.writeCache(nextStatus);
    }

    this.cachedStatus = nextStatus;
    this.rebuildDomainSet(nextStatus);

    return nextStatus;
  }

  async status(): Promise<BlocklistStatus> {
    if (this.cachedStatus) {
      return this.cachedStatus;
    }

    try {
      await access(this.cachePath);
      const content = await readFile(this.cachePath, "utf8");
      const parsed = parseCachedStatus(JSON.parse(content));
      if (!parsed) {
        const corruptStatus = createEmptyStatus("corrupt cache file");
        this.cachedStatus = corruptStatus;
        return corruptStatus;
      }
      this.cachedStatus = parsed;
      this.rebuildDomainSet(parsed);
      return parsed;
    } catch (error) {
      const isSyntaxError =
        error instanceof SyntaxError ||
        (error instanceof Error && error.message.includes("JSON"));
      const emptyStatus = createEmptyStatus(isSyntaxError ? "corrupt cache file" : undefined);
      this.cachedStatus = emptyStatus;
      return emptyStatus;
    }
  }

  check(hostname: string): string | undefined {
    try {
      const normalized = normalizeHostname(hostname);

      if (this.domainSet.has(normalized)) {
        return normalized;
      }

      const parts = normalized.split(".");
      for (let i = 1; i < parts.length; i++) {
        const parent = parts.slice(i).join(".");
        if (this.domainSet.has(parent)) {
          return parent;
        }
      }

      return undefined;
    } catch {
      return undefined;
    }
  }

  private rebuildDomainSet(status: BlocklistStatus): void {
    this.domainSet.clear();
    for (const source of Object.values(status.sources)) {
      for (const domain of source.domains) {
        this.domainSet.add(domain);
      }
    }
  }

  private async writeCache(status: BlocklistStatus): Promise<void> {
    await mkdir(this.stateDir, { recursive: true });
    const tmpPath = join(this.stateDir, `blocklist-${Date.now()}-${randomUUID()}.json`);
    const content = JSON.stringify(status);

    try {
      await writeFile(tmpPath, content, "utf8");

      const fd = await open(tmpPath, "r+");
      try {
        await fd.sync();
      } finally {
        await fd.close();
      }

      await rename(tmpPath, this.cachePath);
    } catch (error) {
      await removeIfExists(tmpPath);
      throw error;
    }

    // The rename above already completed, so a directory fsync failure here
    // must not delete the cache file that now lives at this.cachePath. There
    // is no temporary file left to clean up at this point.
    const dirFd = await open(this.stateDir, "r");
    try {
      await dirFd.sync();
    } finally {
      await dirFd.close();
    }
  }
}

function createEmptyStatus(cacheError?: string): BlocklistStatus {
  const sources = {} as Record<BlocklistSource, CachedSource>;
  for (const key of Object.keys(BLOCKLIST_SOURCES) as BlocklistSource[]) {
    sources[key] = { domains: [] };
  }
  return {
    version: 1,
    sources,
    ...(cacheError ? { cacheError } : {}),
  };
}

function parseCachedStatus(raw: unknown): BlocklistStatus | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const candidate = raw as Record<string, unknown>;
  if (candidate.version !== 1) return null;
  if (candidate.refreshedAt !== undefined && typeof candidate.refreshedAt !== "number") return null;
  if (typeof candidate.sources !== "object" || candidate.sources === null || Array.isArray(candidate.sources)) {
    return null;
  }

  const rawSources = candidate.sources as Record<string, unknown>;
  const sources = {} as Record<BlocklistSource, CachedSource>;
  for (const key of Object.keys(BLOCKLIST_SOURCES) as BlocklistSource[]) {
    const entry = rawSources[key];
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return null;
    const record = entry as Record<string, unknown>;
    if (!Array.isArray(record.domains) || !record.domains.every((d) => typeof d === "string")) {
      return null;
    }
    if (record.updatedAt !== undefined && typeof record.updatedAt !== "number") return null;
    if (record.error !== undefined && typeof record.error !== "string") return null;
    sources[key] = {
      domains: record.domains,
      ...(record.updatedAt !== undefined ? { updatedAt: record.updatedAt } : {}),
      ...(record.error !== undefined ? { error: record.error } : {}),
    };
  }

  return {
    version: 1,
    ...(candidate.refreshedAt !== undefined ? { refreshedAt: candidate.refreshedAt } : {}),
    sources,
  };
}

function createAbortError(): Error {
  return new DOMException("The operation was aborted.", "AbortError");
}

function raceWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(createAbortError());

  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(createAbortError());
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

async function removeIfExists(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch {
    // The file may not exist (e.g. writeFile itself failed) or removal may
    // fail for other reasons. Either way, the original error from the
    // caller takes priority and cleanup here is best-effort.
  }
}
