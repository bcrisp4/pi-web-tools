import { access, mkdir, open, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parse as parseDomain } from "tldts";
import { normalizeHostname } from "./policy.js";

export const BLOCKLIST_REFRESH_MS = 24 * 60 * 60 * 1000;
export const BLOCKLIST_CACHE_FILE = "blocklist.json";
export const BLOCKLIST_SOURCES = {
  urlhaus: "https://urlhaus.abuse.ch/downloads/hostfile/",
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
    
    let candidate: string;
    
    if (trimmed.includes(" ")) {
      const parts = trimmed.split(/\s+/);
      candidate = parts[1] || "";
    } else if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
      try {
        const url = new URL(trimmed);
        const normalized = normalizeHostname(url.hostname);
        domains.add(normalized);
        continue;
      } catch {
        continue;
      }
    } else {
      candidate = trimmed;
    }
    
    if (!candidate) continue;
    
    try {
      const normalized = normalizeHostname(candidate);
      domains.add(normalized);
    } catch {
      // Skip invalid domains (IPs, localhost, non-public suffix)
    }
  }
  
  return domains;
}

export class BlocklistStore {
  private cachePath: string;
  private cachedStatus: BlocklistStatus | null = null;
  private domainSet: Set<string> = new Set();
  private refreshPromise: Promise<BlocklistStatus> | null = null;
  
  constructor(
    private stateDir: string,
    private loadFeed: FeedLoader,
    private now: () => number
  ) {
    this.cachePath = join(stateDir, BLOCKLIST_CACHE_FILE);
  }
  
  async ensureCurrent(signal?: AbortSignal): Promise<BlocklistStatus> {
    const status = await this.status();
    
    if (!status.refreshedAt || this.now() - status.refreshedAt >= BLOCKLIST_REFRESH_MS) {
      return await this.refresh(signal);
    }
    
    return status;
  }
  
  refresh(signal?: AbortSignal): Promise<BlocklistStatus> {
    if (!this.refreshPromise) {
      this.refreshPromise = this.refreshCache(signal).finally(() => {
        this.refreshPromise = null;
      });
    }
    return this.refreshPromise;
  }

  private async refreshCache(signal?: AbortSignal): Promise<BlocklistStatus> {
    const currentStatus = await this.status();
    const nextStatus: BlocklistStatus = {
      ...currentStatus,
      sources: { ...currentStatus.sources },
    };

    const fetchPromises = Object.entries(BLOCKLIST_SOURCES).map(async ([source, url]) => {
      const sourceKey = source as BlocklistSource;
      try {
        const text = await this.loadFeed(sourceKey, url, signal);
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
    
    nextStatus.refreshedAt = this.now();
    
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
      const status = JSON.parse(content) as BlocklistStatus;
      this.cachedStatus = status;
      this.rebuildDomainSet(status);
      return status;
    } catch (error) {
      const emptyStatus: BlocklistStatus = {
        version: 1,
        sources: {
          urlhaus: { domains: [] },
          certPolska: { domains: [] },
          openPhish: { domains: [] },
        },
      };
      
      if (error instanceof Error && error.message.includes("JSON")) {
        emptyStatus.cacheError = "corrupt cache file";
      } else if (error instanceof SyntaxError) {
        emptyStatus.cacheError = "corrupt cache file";
      }
      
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
    const tmpPath = join(this.stateDir, `blocklist-${Date.now()}-${Math.random()}.json`);
    const content = JSON.stringify(status, null, 2);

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

async function removeIfExists(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch {
    // The file may not exist (e.g. writeFile itself failed) or removal may
    // fail for other reasons. Either way, the original error from the
    // caller takes priority and cleanup here is best-effort.
  }
}
