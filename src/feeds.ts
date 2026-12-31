import { Agent, fetch as undiciFetch } from "undici";
import { BLOCKLIST_SOURCES, type BlocklistSource } from "./blocklist.js";
import { readLimitedBody } from "./fetch.js";

const SOURCE_MAX_BYTES = 20 * 1024 * 1024;
const SOURCE_TIMEOUT_MS = 30_000;

export async function loadThreatFeed(source: BlocklistSource, url: string, signal?: AbortSignal): Promise<string> {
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
