# Web tools design

## Purpose

The `pi-web-tools` Pi extension package provides a `web_fetch` tool and four Brave Search tools: `web_search`, `news_search`, `image_search`, and `place_search`.

`web_fetch` retrieves static public HTML, plain-text, Markdown, and JSON pages. The Brave Search tools query the Brave Search API and return results as model-readable text.

`web_fetch` blocks local network access and known malicious domains. The model cannot set request headers, request bodies, or credentials.

## Scope

- Anonymous `GET` requests for public `http` and `https` URLs on scheme-default ports (`80` and `443`).
- Extracted text output only. No JavaScript rendering, no PDF extraction, no second-model summarization, and no page cache.
- Persistent state is limited to blocklist cache data and refresh status in `~/.pi/agent/state/web-tools/`.

## Packaging and installation

`package.json` declares `"pi": { "extensions": ["./src/index.ts"] }` and `"keywords": ["pi-package"]` so Pi discovers the extension via `pi install git:github.com/bcrisp4/pi-web-tools` or local package installs.

Host-provided Pi packages (`@earendil-works/pi-ai`, `@earendil-works/pi-coding-agent`, `@earendil-works/pi-tui`, `typebox`) are declared in `peerDependencies` with `"*"` and in `devDependencies` for local testing and typechecking.

`BRAVE_API_KEY` stays in the process environment; the extension does not persist it.

## Components

Modules live under `src/`. The [invariants](invariants.md) identify which modules own network access, credentials and persistent state.

- `index.ts`: Registers `web_fetch`, delegates Brave Search tool registration, registers `/web-tools-refresh` and `/web-tools-status`, and wires the blocklist store and fetcher.
- `search.ts` defines Pi schemas, formats results and renders search tools in the TUI.
- `goggles.ts` validates and encodes Brave reranking rules.
- `brave.ts` owns the fixed HTTPS endpoints, credential, retry policy and JSON error handling. Callers supply a search kind and query parameters. Redirects fail so a new destination cannot receive the subscription header.
- `feeds.ts` downloads only the configured threat feeds, with separate time and size limits.
- `policy.ts`: Parses and validates URLs, hostnames, redirects, and IP addresses.
- `blocklist.ts`: Parses host/domain/URL lines, validates and persists the atomic JSON cache, and performs domain and parent-domain matching.
- `fetch.ts`: Validates DNS results in the socket lookup callback, executes pinned HTTP requests via Undici, follows validated redirects, rejects non-2xx responses and unsupported content types before reading bodies, and enforces body size limits.
- `html.ts`: Uses parse5 and an iterative traversal to bound call stack use on deeply nested documents. Removes non-content HTML elements, preserves structure for `<br>` and tables, and normalizes text without corrupting Markdown indentation or JSON strings.
- `truncate.ts`: Applies Pi's standard 50 KB / 2,000-line head truncation while preserving leading prefixes on oversized first lines.

## Tool interface

### `web_fetch`

Accepts `{ url: string }`.

Returns any cache warning first, followed by the final URL, HTTP status, content type, redirect count and extracted text. The warning must fit even if the URL alone exceeds the output limit.

### Brave Search tools

`web_search`, `news_search`, `image_search`, and `place_search` validate parameters, query the Brave Search API with a 30-second timeout, retry HTTP 429 once (honoring `Retry-After` up to 10 seconds), format results, and truncate outputs to Pi defaults. `web_search` and `news_search` accept up to 3 Goggles values (hosted URLs and/or inline rules).

## Request policy

- Accepts absolute `http` and `https` URLs only.
- Rejects malformed URLs, usernames, passwords, fragments, and non-default ports.
- Sends anonymous `GET` requests with fixed `User-Agent` (`pi-web-tools/0.1.0`) and `Accept` headers.
- Disables automatic redirects; validates each `Location` header before following, up to 5 redirects.
- Rejects non-2xx HTTP responses before checking content type or reading the body.
- Accepts `text/html`, `text/plain`, `text/markdown`, `text/x-markdown`, and `application/json`; rejects unsupported content types before reading the body.
- Rejects declared `Content-Length` values that are invalid or exceed 5 MB, and stops streaming responses at 5 MB.
- Enforces a 10-second per-request deadline and a 30-second redirect-chain deadline.

## Network isolation

- Blocks IPv4 and IPv6 literals in URLs.
- Blocks `localhost`, `.localhost`, non-ICANN suffixes, and bare public suffixes (`com`, `co.uk`).
- Blocks all non-unicast IPv4 and IPv6 address ranges, including loopback, private, link-local, multicast, unspecified, broadcast, documentation, reserved, carrier-grade NAT, unique-local IPv6, NAT64, 6to4, Teredo, and all IPv4-mapped IPv6 addresses.
- Resolves and validates every DNS record inside Undici's custom socket `lookup` callback before opening a socket, preventing DNS rebinding.
- Keeps default TLS certificate validation and SNI enabled.

## Threat blocklist

The extension maintains a local set of normalized domain names. A match blocks the hostname and every subdomain.

- Refreshes at most once every 24 hours, deduplicating concurrent refreshes per process.
- Uses a 5-minute retry cooldown for `ensureCurrent()` when all sources fail, without overwriting `refreshedAt`.
- Isolates caller cancellation signals from shared in-flight refreshes.
- Fetches fixed HTTPS feed URLs with `redirect: "error"`, `credentials: "omit"`, a 30-second timeout, and a 20 MB decompressed byte cap.
- Validates cache JSON structure on load, preserving corrupt cache files on disk and surfacing `cacheError`.
- Writes compact JSON to a temporary file in the state directory, fsyncs the file, atomically renames it over `blocklist.json`, and fsyncs the directory.

## Cache failure policy

- On partial or failed refresh with prior valid data, retains prior domains and timestamps, records per-source errors, and emits a stale-cache warning.
- With no valid cache, permits public targets and emits an unavailable-cache warning while keeping all local-network and static-request blocks active.

## Commands

- `/web-tools-refresh`: Forces a blocklist refresh and notifies with per-source results or errors.
- `/web-tools-status`: Reports cache age, unique domain count, cache error (if any), and per-source counts, update times, and errors.

## Errors

Throws clear errors for policy blocks, malformed URLs, non-2xx HTTP responses, DNS/connection/TLS failures, timeouts, redirect limits, oversized responses, unsupported content types, missing `BRAVE_API_KEY`, invalid Goggles syntax, and Brave API errors. Policy and HTTP errors do not include response bodies.

## Tests

The [session test](../test/session.test.ts) starts the installed Pi CLI against a loopback provider in a temporary home. It exercises package discovery, tool schemas, a real cache lookup and the error returned to the model. The [live test](../test/page.integration.ts) uses public DNS and TLS independently of the cache.

Unit tests use injected DNS/HTTP fakes and mocked `fetch` without contacting public services. They cover URL/hostname/IP policy, feed parsing and atomic cache persistence, HTML/Markdown/JSON extraction, redirect/size/status/content-type enforcement, truncation, Brave Search tools, Goggles validation, retries, and TUI renderers.

## Non-goals

JavaScript rendering, forms, POST requests, authentication, cookies, arbitrary headers, PDF extraction, file downloads, page caching, and model-generated summaries.
