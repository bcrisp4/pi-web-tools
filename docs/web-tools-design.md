# Web tools design

## Purpose

The `web-tools` Pi extension provides a `web_fetch` tool and four Brave Search tools: `web_search`, `news_search`, `image_search`, and `place_search`.

The `web_fetch` tool retrieves static public HTML, plain-text, Markdown, and JSON pages. The Brave Search tools query the Brave Search API and return search results as model-readable text.

The tool blocks local network access and known malicious domains. The model cannot set request headers, request bodies, or credentials.

## Scope

Version one supports anonymous `GET` requests for `http` and `https` URLs.

Version one accepts ports `80` and `443` only. The tool rejects PDF documents and all other binary content.

Version one returns extracted plain text. The tool does not run JavaScript or call a second model for summaries.

The tool stores no page cache. The extension stores only blocklist data and blocklist refresh status.

## Location and installation

The Git repository is `~/src/pi-web-tools`.

The extension source is `~/src/pi-web-tools/`.

A symlink exposes the extension to Pi:

```text
~/.pi/agent/extensions/pi-web-tools -> ~/src/pi-web-tools
```

The Brave Search tools require the `BRAVE_API_KEY` environment variable. The API key stays in the environment; the extension does not store it.

The extension stores state in `~/.pi/agent/state/web-tools/`.

## Components

`index.ts` registers the `web_fetch` tool, the Brave Search tools, and the extension commands.

`search.ts` registers the four Brave Search tools, validates parameters and Goggles rules, retries rate-limited requests, and formats search results.

`policy.ts` parses URLs, validates hostnames, validates IP addresses, and checks ports, redirects, and response types.

`blocklist.ts` downloads threat feeds, parses domain and URL data, writes an atomic cache, and matches hostnames.

`fetch.ts` resolves DNS, creates HTTP requests, follows redirects, checks response limits, and extracts text.

`html.ts` removes non-content HTML elements and converts visible document content to normalized plain text.

## Tool interface

### `web_fetch`

`web_fetch` accepts one required parameter:

```ts
{ url: string }
```

The tool returns the final URL, page content type, and extracted plain text. The tool also returns a warning when no current blocklist cache exists.

The tool uses the Pi standard output limit of 50 KB or 2,000 lines. `web_fetch` uses the first content that meets either limit.

### Brave Search tools

`web_search`, `news_search`, `image_search`, and `place_search` validate their parameters, build Brave Search API requests, and format results as plain text. `web_search` and `news_search` accept optional Goggles values for custom re-ranking. The tools use a 30-second request timeout and retry HTTP 429 responses once, honouring `Retry-After` up to 10 seconds. See the repository README for the full parameter and output descriptions.

## Request policy

The tool accepts an absolute `http` or `https` URL.

The tool rejects URLs with a username, password, fragment, or port other than the scheme default. The tool rejects URLs with malformed hostnames.

The tool sends an anonymous `GET` request. The tool sends a fixed `User-Agent` and `Accept` header. The model cannot set headers, cookies, credentials, or a request body.

The tool disables automatic redirects. It validates each `Location` URL before the next request. The tool permits at most five redirects.

The tool accepts `text/html`, `text/plain`, `text/markdown`, `text/x-markdown`, and `application/json` responses. The tool rejects `application/pdf`, image, archive, audio, video, font, executable, and unknown response types.

The tool rejects a response with a declared body larger than 5 MB. The tool stops an active response after 5 MB.

The tool sets a ten-second deadline for each request. The tool sets a 30-second deadline for the complete redirect chain.

## Network isolation

The tool blocks direct IP literals. It also blocks all non-public IPv4 and IPv6 addresses.

The block includes loopback, private, link-local, multicast, unspecified, documentation, reserved, carrier-grade NAT, unique-local IPv6, and IPv4-mapped IPv6 addresses.

The tool blocks `localhost`, names in `.localhost`, and names without a public DNS suffix.

Before every connection, the tool resolves the hostname. It validates every DNS result before it opens a socket.

The HTTP client uses a custom DNS lookup callback for the connection. The callback validates the address that the socket uses. This prevents DNS rebinding between a separate policy lookup and the connection lookup.

The client keeps certificate hostname validation and TLS Server Name Indication for HTTPS requests. The extension does not disable certificate validation.

## Threat blocklist

The extension maintains a local set of normalized domain names. A match blocks the requested hostname and every subdomain of that domain.

The extension refreshes the cache at most once every 24 hours. A tool call starts a refresh after the interval expires. The refresh runs once per process at a time.

The initial sources are:

| Source | Data | Source URL |
| --- | --- | --- |
| URLhaus | Malware distribution hosts | `https://urlhaus.abuse.ch/downloads/hostfile/` |
| CERT Polska Warning List v2 | Phishing and fraud domains | `https://hole.cert.pl/domains/v2/domains.txt` |
| OpenPhish Community Feed | Phishing URLs and domains | `https://raw.githubusercontent.com/openphish/public_feed/refs/heads/main/feed.txt` |

The parser extracts hostnames from hosts-format lines, domain lines, and absolute URLs. It ignores comments, blank lines, invalid hostnames, local names, and IP addresses.

The refresh client fetches the three fixed HTTPS source URLs. It does not follow redirects. It limits each source response to 20 MB.

The cache stores the normalized domain set, source URLs, source update times, entry counts, source errors, and the cache schema version. The extension writes a temporary cache file and atomically replaces the prior cache after all valid source results complete.

The OpenPhish Community Feed permits non-commercial use only. The extension will document this requirement in its README. Commercial workloads must not use this extension while it includes that source.

## Cache failure policy

The extension uses the last valid cache when a refresh fails. The tool returns a warning that identifies the stale cache or failed source.

If no cache exists, `web_fetch` permits public targets and returns a warning. The local-network policy and static request policy remain active.

A failed source does not delete valid entries from another source. The cache status records every source failure.

## Commands

`/web-tools-refresh` refreshes the blocklist cache and reports per-source results.

`/web-tools-status` reports cache age, total domain count, per-source entry counts, update times, and source errors.

## Errors

The tool throws an error for each policy block, DNS failure, connection failure, TLS failure, timeout, redirect loop, oversized response, and unsupported content type.

The error names the failed stage and rule. The error does not include response content after a failed policy check.

## Tests

Tests use local fixtures and injected DNS and HTTP client functions. Tests do not request public services.

The test suite verifies:

- URL scheme, credentials, port, and malformed-host blocks.
- IPv4, IPv6, IPv4-mapped IPv6, loopback, private, link-local, multicast, and reserved-address blocks.
- Local hostname blocks and DNS rebinding checks.
- Exact-domain and parent-domain blocklist matches.
- Parse blocklists and replace the cache atomically.
- Return warnings for missing and stale caches.
- Validate redirects and enforce redirect limits, deadlines, response limits, and content-type blocks.
- Extract HTML and truncate output.

## Non-goals

Version one does not render JavaScript pages. It does not support forms, POST requests, authentication, cookies, arbitrary headers, PDF text extraction, file downloads, page cache storage, or page summaries from a model.
