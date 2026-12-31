import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { json } from "node:stream/consumers";
import { promisify } from "node:util";
import { expect, test } from "vitest";

interface ChatRequest {
  tools: { function: { name: string } }[];
  messages: { role: string; content: string }[];
}

test("Pi loads the package and reports a blocked subdomain to the provider", async ({ onTestFinished }) => {
  const home = await mkdtemp(join(tmpdir(), "pi-web-session-"));
  onTestFinished(() => rm(home, { recursive: true, force: true }));
  const agent = join(home, ".pi", "agent");
  const cache = join(agent, "state", "web-tools");
  await mkdir(cache, { recursive: true });
  await writeFile(join(cache, "blocklist.json"), JSON.stringify({
    version: 1,
    refreshedAt: Date.now(),
    sources: {
      urlhaus: { domains: ["example.com"] },
      hageziTif: { domains: [] },
      certPolska: { domains: [] },
      openPhish: { domains: [] },
    },
  }));

  const requests: ChatRequest[] = [];
  const provider = createServer(async (request, response) => {
    requests.push(await json(request) as ChatRequest);
    const call = {
      index: 0, id: "call_1", type: "function",
      function: { name: "web_fetch", arguments: JSON.stringify({ url: "https://cdn.example.com/" }) },
    };
    const first = requests.length === 1;
    const delta = first ? { role: "assistant", tool_calls: [call] } : { role: "assistant", content: "OK" };
    const chunk = { choices: [{ index: 0, delta, finish_reason: first ? "tool_calls" : "stop" }] };
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    response.end(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`);
  });
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  onTestFinished(() => provider[Symbol.asyncDispose]());
  const address = provider.address();
  if (!address || typeof address === "string") throw new Error("Missing provider address");
  await writeFile(join(agent, "models.json"), JSON.stringify({
    providers: {
      localtest: {
        baseUrl: `http://127.0.0.1:${address.port}/v1`,
        api: "openai-completions", apiKey: "dummy", models: [{ id: "test" }],
      },
    },
  }));

  const run = promisify(execFile)(process.execPath, [
    resolve("node_modules/.bin/pi"), "--no-extensions", "-e", process.cwd(),
    "--no-builtin-tools", "--no-context-files", "--no-session", "--model", "localtest/test",
    "-p", "Fetch the page",
  ], {
    cwd: home, timeout: 15_000,
    env: { HOME: home, PATH: process.env.PATH, PI_OFFLINE: "1", BRAVE_API_KEY: "private-test-token" },
  });

  // Pi reads piped input until EOF even when the prompt is an argument.
  run.child.stdin?.end();
  await run;

  expect(requests).toHaveLength(2);
  expect(requests[0]?.tools.map(tool => tool.function.name).sort()).toEqual([
    "image_search", "news_search", "place_search", "web_fetch", "web_search",
  ]);
  expect(requests[1]?.messages.find(message => message.role === "tool")?.content)
    .toContain("threat blocklist: example.com");
  expect(JSON.stringify(requests)).not.toContain("private-test-token");
}, 20_000);
