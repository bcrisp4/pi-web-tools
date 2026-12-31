import { mkdtemp, readdir, readFile, rm, writeFile as realWriteFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "web-tools-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  failRename.value = false;
  failWriteFile.value = false;
  failTmpSync.value = false;
  failDirSync.value = false;
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

const { renameSpy, openSpy, failRename, failWriteFile, failTmpSync, failDirSync } = vi.hoisted(() => ({
  renameSpy: vi.fn(),
  openSpy: vi.fn(),
  failRename: { value: false },
  failWriteFile: { value: false },
  failTmpSync: { value: false },
  failDirSync: { value: false },
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    writeFile: async (...args: Parameters<typeof actual.writeFile>) => {
      if (failWriteFile.value) throw new Error("write file failed");
      return actual.writeFile(...args);
    },
    open: async (...args: Parameters<typeof actual.open>) => {
      openSpy(...args);
      const fd = await actual.open(...args);
      const path = String(args[0]);
      // Temp cache files end in ".json"; the state directory handle does not.
      const isTmpFileHandle = path.endsWith(".json");
      if (isTmpFileHandle && failTmpSync.value) {
        return {
          sync: async () => {
            throw new Error("tmp fsync failed");
          },
          close: () => fd.close(),
        };
      }
      if (!isTmpFileHandle && failDirSync.value) {
        return {
          sync: async () => {
            throw new Error("dir fsync failed");
          },
          close: () => fd.close(),
        };
      }
      return fd;
    },
    rename: async (oldPath: string, newPath: string) => {
      renameSpy(oldPath, newPath);
      if (failRename.value) throw new Error("rename failed");
      await actual.rename(oldPath, newPath);
    },
  };
});

import {
  BLOCKLIST_FAILURE_COOLDOWN_MS,
  BLOCKLIST_SOURCES,
  BlocklistStore,
  parseFeedDomains,
} from "../src/blocklist.js";


test("uses the direct OpenPhish Community Feed URL", () => {
  expect(BLOCKLIST_SOURCES.openPhish)
    .toBe("https://raw.githubusercontent.com/openphish/public_feed/refs/heads/main/feed.txt");
});

test("parses host, domain, and URL feed records", () => {
  expect(parseFeedDomains("127.0.0.1 malware.com\nphish.com\nhttps://login.bad.com/path\n"))
    .toEqual(new Set(["malware.com", "phish.com", "login.bad.com"]));
});

test("blocks a listed domain and its subdomains", async () => {
  const stateDir = await makeTempDir();
  const store = new BlocklistStore(stateDir, async () => "evil.com\n", () => Date.now());
  await store.ensureCurrent();

  expect(store.check("evil.com")).toBe("evil.com");
  expect(store.check("cdn.evil.com")).toBe("evil.com");
  expect(store.check("safe.com")).toBeUndefined();
});

test("retains the prior source data when a refresh fails", async () => {
  const stateDir = await makeTempDir();
  let fail = false;
  const store = new BlocklistStore(
    stateDir,
    async () => {
      if (fail) throw new Error("source unavailable");
      return "evil.com\n";
    },
    () => Date.now(),
  );
  await store.ensureCurrent();
  fail = true;
  await store.refresh();

  expect(store.check("evil.com")).toBe("evil.com");
  expect((await store.status()).sources.urlhaus.error).toBe("source unavailable");
});

test("writes valid cache JSON through an atomic replacement", async () => {
  const stateDir = await makeTempDir();
  const store = new BlocklistStore(stateDir, async () => "evil.com\n", () => Date.now());
  await store.ensureCurrent();

  const saved = JSON.parse(await readFile(join(stateDir, "blocklist.json"), "utf8"));
  expect(saved.version).toBe(1);
  expect(saved.sources.urlhaus.domains).toEqual(["evil.com"]);
});

test("stores exact normalized hostname for absolute URL feed records", () => {
  const domains = parseFeedDomains("https://login.phishing.com/steal\nhttps://api.malware.com/backdoor");
  expect(domains).toEqual(new Set(["login.phishing.com", "api.malware.com"]));
  expect(domains.has("phishing.com")).toBe(false);
  expect(domains.has("malware.com")).toBe(false);
});

test("retains prior updatedAt timestamp when a source refresh fails", async () => {
  const stateDir = await makeTempDir();
  let fail = false;
  let time = 1000;
  const store = new BlocklistStore(
    stateDir,
    async () => {
      if (fail) throw new Error("network error");
      return "evil.com\n";
    },
    () => time,
  );
  await store.ensureCurrent();
  const firstUpdate = (await store.status()).sources.urlhaus.updatedAt;
  
  time = 2000;
  fail = true;
  await store.refresh();
  
  const status = await store.status();
  expect(status.sources.urlhaus.updatedAt).toBe(firstUpdate);
  expect(status.sources.urlhaus.error).toBe("network error");
});

test("does not write cache when all sources fail in a refresh", async () => {
  const stateDir = await makeTempDir();
  const store = new BlocklistStore(
    stateDir,
    async () => { throw new Error("all sources down"); },
    () => Date.now(),
  );
  await store.refresh();
  
  await expect(readFile(join(stateDir, "blocklist.json"), "utf8")).rejects.toThrow();
});

test("preserves corrupt cache file and exposes error state", async () => {
  const stateDir = await makeTempDir();
  const cachePath = join(stateDir, "blocklist.json");
  const corruptContent = "{invalid json}";
  await import("node:fs/promises").then(fs => fs.writeFile(cachePath, corruptContent, "utf8"));
  
  const store = new BlocklistStore(stateDir, async () => "evil.com\n", () => Date.now());
  const status = await store.status();
  
  expect(status.cacheError).toBeDefined();
  expect(await readFile(cachePath, "utf8")).toBe(corruptContent);
});

test("stores exact normalized hostname for hosts-file and one-domain records", () => {
  const domains = parseFeedDomains("127.0.0.1 login.phishing.com\ncdn.phishing.com");
  expect(domains).toEqual(new Set(["login.phishing.com", "cdn.phishing.com"]));
  expect(domains.has("phishing.com")).toBe(false);
});

test("check() supports listed parent domain plus subdomains", async () => {
  const stateDir = await makeTempDir();
  const store = new BlocklistStore(
    stateDir,
    async () => "phishing.com\n",
    () => Date.now(),
  );
  await store.ensureCurrent();

  expect(store.check("phishing.com")).toBe("phishing.com");
  expect(store.check("login.phishing.com")).toBe("phishing.com");
  expect(store.check("cdn.phishing.com")).toBe("phishing.com");
});

test("retains a prior source when a successful feed is empty", async () => {
  const stateDir = await makeTempDir();
  let feed = "evil.com\n";
  const store = new BlocklistStore(stateDir, async () => feed, () => Date.now());
  await store.ensureCurrent();

  feed = "";
  await store.refresh();

  expect(store.check("evil.com")).toBe("evil.com");
  expect((await store.status()).sources.urlhaus.error).toBe("empty threat feed");
});

test("clears a corrupt cache error after a valid refresh", async () => {
  const stateDir = await makeTempDir();
  await import("node:fs/promises").then((fs) =>
    fs.writeFile(join(stateDir, "blocklist.json"), "{invalid json}", "utf8"),
  );
  const store = new BlocklistStore(stateDir, async () => "evil.com\n", () => Date.now());

  expect((await store.status()).cacheError).toBe("corrupt cache file");
  await store.refresh();

  expect((await store.status()).cacheError).toBeUndefined();
});

test("creates the cache temporary file in the state directory", async () => {
  renameSpy.mockClear();
  const stateDir = await makeTempDir();
  const store = new BlocklistStore(stateDir, async () => "evil.com\n", () => Date.now());

  await store.ensureCurrent();

  expect(renameSpy).toHaveBeenCalledOnce();
  expect(dirname(renameSpy.mock.calls[0]![0])).toBe(stateDir);
  expect(renameSpy.mock.calls[0]![1]).toBe(join(stateDir, "blocklist.json"));
});

test("fsyncs the state directory after the cache rename", async () => {
  openSpy.mockClear();
  renameSpy.mockClear();
  const stateDir = await makeTempDir();
  const store = new BlocklistStore(stateDir, async () => "evil.com\n", () => Date.now());

  await store.ensureCurrent();

  const renameCallIndex = renameSpy.mock.invocationCallOrder[0]!;
  const dirOpenCall = openSpy.mock.calls.find((call) => call[0] === stateDir);
  expect(dirOpenCall).toBeDefined();
  const dirOpenIndex = openSpy.mock.invocationCallOrder[openSpy.mock.calls.indexOf(dirOpenCall!)];
  expect(dirOpenIndex).toBeGreaterThan(renameCallIndex);
});

test("retains the old status and domain set when the cache write fails", async () => {
  failRename.value = false;
  const stateDir = await makeTempDir();
  let feed = "evil.com\n";
  const store = new BlocklistStore(stateDir, async () => feed, () => Date.now());
  await store.ensureCurrent();

  feed = "safe-now.com\n";
  failRename.value = true;
  await expect(store.refresh()).rejects.toThrow("rename failed");
  failRename.value = false;

  const status = await store.status();
  expect(status.sources.urlhaus.domains).toEqual(["evil.com"]);
  expect(store.check("evil.com")).toBe("evil.com");
  expect(store.check("safe-now.com")).toBeUndefined();
});

test("removes the temporary cache file when rename fails", async () => {
  failRename.value = false;
  failWriteFile.value = false;
  failTmpSync.value = false;
  failDirSync.value = false;
  const stateDir = await makeTempDir();
  const store = new BlocklistStore(stateDir, async () => "evil.com\n", () => Date.now());

  failRename.value = true;
  await expect(store.refresh()).rejects.toThrow("rename failed");
  failRename.value = false;

  const entries = await readdir(stateDir);
  expect(entries.filter((name) => name.startsWith("blocklist-"))).toEqual([]);
});

test("removes the temporary cache file when the temp file fsync fails", async () => {
  failRename.value = false;
  failWriteFile.value = false;
  failTmpSync.value = false;
  failDirSync.value = false;
  const stateDir = await makeTempDir();
  const store = new BlocklistStore(stateDir, async () => "evil.com\n", () => Date.now());

  failTmpSync.value = true;
  await expect(store.refresh()).rejects.toThrow("tmp fsync failed");
  failTmpSync.value = false;

  const entries = await readdir(stateDir);
  expect(entries.filter((name) => name.startsWith("blocklist-"))).toEqual([]);
});

test("removes the temporary cache file when writeFile fails", async () => {
  failRename.value = false;
  failWriteFile.value = false;
  failTmpSync.value = false;
  failDirSync.value = false;
  const stateDir = await makeTempDir();
  const store = new BlocklistStore(stateDir, async () => "evil.com\n", () => Date.now());

  failWriteFile.value = true;
  await expect(store.refresh()).rejects.toThrow("write file failed");
  failWriteFile.value = false;

  const entries = await readdir(stateDir);
  expect(entries.filter((name) => name.startsWith("blocklist-"))).toEqual([]);
});

test("does not delete the completed cache file when the directory fsync fails after a successful rename", async () => {
  failRename.value = false;
  failWriteFile.value = false;
  failTmpSync.value = false;
  failDirSync.value = false;
  const stateDir = await makeTempDir();
  const store = new BlocklistStore(stateDir, async () => "evil.com\n", () => Date.now());

  failDirSync.value = true;
  await expect(store.refresh()).rejects.toThrow("dir fsync failed");
  failDirSync.value = false;

  const entries = await readdir(stateDir);
  expect(entries.filter((name) => name.startsWith("blocklist-"))).toEqual([]);
  expect(entries).toContain("blocklist.json");
  const saved = JSON.parse(await readFile(join(stateDir, "blocklist.json"), "utf8"));
  expect(saved.sources.urlhaus.domains).toEqual(["evil.com"]);
});

test("deduplicates concurrent refreshes", async () => {
  const stateDir = await makeTempDir();
  let release: (value: string) => void;
  const feed = new Promise<string>((resolve) => {
    release = resolve;
  });
  const loadFeed = vi.fn(async () => feed);
  const store = new BlocklistStore(stateDir, loadFeed, () => Date.now());

  const first = store.refresh();
  const second = store.refresh();
  release!("evil.com\n");
  await Promise.all([first, second]);

  expect(loadFeed).toHaveBeenCalledTimes(Object.keys(BLOCKLIST_SOURCES).length);
});

test("parses tab-separated hosts, multiple hosts per line, and inline comments while ignoring bare public suffixes", () => {
  const parsed = parseFeedDomains([
    "127.0.0.1\tmalware.com",
    "0.0.0.0 first.com second.com # trailing comment",
    "phish.com # inline comment",
    "com",
    "co.uk",
    "https://login.bad.com/path#frag",
  ].join("\n"));

  expect(parsed).toEqual(new Set([
    "malware.com",
    "first.com",
    "second.com",
    "phish.com",
    "login.bad.com",
  ]));
});

test("treats a structurally invalid cache JSON file as corrupt instead of throwing", async () => {
  const stateDir = await makeTempDir();
  const cachePath = join(stateDir, "blocklist.json");
  await realWriteFile(cachePath, JSON.stringify({ version: 1, sources: {} }), "utf8");

  const store = new BlocklistStore(stateDir, async () => "evil.com\n", () => Date.now());
  const status = await store.status();

  expect(status.cacheError).toBe("corrupt cache file");
  expect(status.sources.urlhaus.domains).toEqual([]);
  expect(status.sources.hageziTif.domains).toEqual([]);
  expect(status.sources.certPolska.domains).toEqual([]);
  expect(status.sources.openPhish.domains).toEqual([]);
});

test("does not advance refreshedAt when all sources fail and retries after cooldown", async () => {
  const stateDir = await makeTempDir();
  let time = 10_000;
  let fail = true;
  const loadFeed = vi.fn(async () => {
    if (fail) throw new Error("offline");
    return "evil.com\n";
  });
  const store = new BlocklistStore(stateDir, loadFeed, () => time);

  const sourceCount = Object.keys(BLOCKLIST_SOURCES).length;
  const failedStatus = await store.ensureCurrent();
  expect(failedStatus.refreshedAt).toBeUndefined();
  expect(loadFeed).toHaveBeenCalledTimes(sourceCount);

  // Within cooldown, ensureCurrent does not hammer unreachable feeds.
  time += 1000;
  await store.ensureCurrent();
  expect(loadFeed).toHaveBeenCalledTimes(sourceCount);

  // After cooldown, ensureCurrent retries and populates the cache.
  fail = false;
  time += BLOCKLIST_FAILURE_COOLDOWN_MS;
  const recovered = await store.ensureCurrent();
  expect(recovered.refreshedAt).toBe(time);
  expect(store.check("evil.com")).toBe("evil.com");
});

test("aborting one caller does not abort a shared refresh for other callers", async () => {
  const stateDir = await makeTempDir();
  let release: (value: string) => void;
  const feed = new Promise<string>((resolve) => {
    release = resolve;
  });
  const store = new BlocklistStore(stateDir, async () => feed, () => Date.now());

  const controller = new AbortController();
  const first = store.ensureCurrent(controller.signal);
  const second = store.ensureCurrent();

  controller.abort();
  await expect(first).rejects.toThrow(/abort/i);

  release!("evil.com\n");
  const status = await second;
  expect(status.sources.urlhaus.error).toBeUndefined();
  expect(store.check("evil.com")).toBe("evil.com");
});
