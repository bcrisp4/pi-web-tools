import { expect, test } from "vitest";
import { BLOCKLIST_SOURCES, parseFeedDomains, type BlocklistSource } from "../src/blocklist.js";
import { loadThreatFeed } from "../src/feeds.js";

test.each(Object.keys(BLOCKLIST_SOURCES) as BlocklistSource[])(
  "%s returns a usable domain list",
  async (source) => {
    const body = await loadThreatFeed(source, BLOCKLIST_SOURCES[source]);
    expect(parseFeedDomains(body).size).toBeGreaterThan(0);
  },
  45_000,
);
