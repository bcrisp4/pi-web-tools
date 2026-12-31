import { expect, test } from "vitest";
import { createPinnedRequest, createWebFetcher } from "../src/fetch.js";

test("fetches an RFC over public DNS and TLS with the production transport", async () => {
  const fetcher = createWebFetcher({
    checkBlocklist: () => undefined,
    request: createPinnedRequest(),
  });
  const page = await fetcher.fetch({ url: "https://www.rfc-editor.org/rfc/rfc9110.txt" });
  expect(page.status).toBe(200);
  expect(page.text).toContain("HTTP Semantics");
}, 35_000);
