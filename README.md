# pi-web-tools

Pi extension package that provides safe web content retrieval (`web_fetch`) and Brave Search tools (`web_search`, `news_search`, `image_search`, `place_search`).

Requires Pi and Node.js 22.19 or later. Search queries go to Brave. Page requests go directly to the requested site. Read the [security policy](SECURITY.md) and [feed terms](#threat-feeds) before use.

## Install

Install directly from GitHub with Pi:

```bash
pi install git:github.com/bcrisp4/pi-web-tools
```

Or install from a local clone:

```bash
git clone https://github.com/bcrisp4/pi-web-tools.git
cd pi-web-tools
npm ci
pi install ./
```

To use the Brave Search tools, set `BRAVE_API_KEY` in the environment before starting Pi:

```bash
export BRAVE_API_KEY=your-api-key
```

Reload Pi after changing the API key or updating the extension.

Brave API access depends on the selected Brave subscription. See the [Brave Search API documentation](https://api.search.brave.com/app/documentation).

## Tools

### `web_fetch`

Retrieves static public HTML, plain text, Markdown, and JSON pages as extracted text.

The tool accepts one required parameter: `{ url: string }`. It returns the final URL, HTTP status, content type, redirect count, optional cache warning, and extracted text. Non-2xx HTTP responses return an error without reading the response body.

### `web_search`

Searches the Brave LLM Context API and returns extracted text with source URLs.

Parameters include query, result count, maximum context tokens, freshness, country, language, relevance threshold, SafeSearch, and Goggles reranking.

### `news_search`

Searches recent news articles.

Results include the title, publisher, URL, description, article age, publication date, and optional extra snippets. Parameters include pagination, freshness, country, languages, SafeSearch, spellchecking, and Goggles reranking.

### `image_search`

Searches images from a text query through the Brave Image Search API.

Results include:

- Source page URL
- Original image URL
- Brave-proxied thumbnail URL
- Image dimensions when available
- Source domain
- Confidence level
- Page fetch timestamp

Parameters include query, result count from 1 to 200, country, search language, SafeSearch, and spellchecking. Image search has no offset parameter. Use `count` to request more results.

This tool does not support reverse image search. The Brave API does not expose an image upload or visual similarity endpoint.

### `place_search`

Searches businesses, points of interest, addresses, streets, and geographic areas.

Searches can use a query, a location string, or a latitude and longitude pair. Results can include addresses, coordinates, phone numbers, ratings, hours, categories, cuisine, prices, distances, and URLs.

## Brave Search request behavior

All search tools read `BRAVE_API_KEY` from the environment and send it in the `X-Subscription-Token` header.

Search requests reject redirects and use a 30-second timeout. The extension retries HTTP 429 responses once and honors the `Retry-After` header up to a 10-second delay. Pi cancellation signals cancel active requests and retry waits.

The extension returns readable errors for missing API keys, empty queries, invalid Goggles rules, non-JSON responses, and failed HTTP requests.

## Brave Search API endpoints

- Web context: `https://api.search.brave.com/res/v1/llm/context`
- News: `https://api.search.brave.com/res/v1/news/search`
- Images: `https://api.search.brave.com/res/v1/images/search`
- Places: `https://api.search.brave.com/res/v1/local/place_search`

## `web_fetch` security policy

The `web_fetch` tool sends anonymous `GET` requests only. It blocks:

- URLs with credentials, fragments, or non-default ports
- IPv4 and IPv6 IP literals in URLs
- All non-public addresses: loopback, private, link-local, multicast, unspecified, broadcast, reserved, carrier-grade NAT, unique-local IPv6, NAT64, 6to4, Teredo, and IPv4-mapped IPv6
- `localhost` and `.localhost` names
- Hostnames without a registrable public ICANN domain (including bare public suffixes such as `com` or `co.uk`)
- Known malicious domains from threat blocklists

The tool validates every DNS lookup result in the socket lookup callback before opening a connection to prevent DNS rebinding attacks.

The tool accepts `http` and `https` schemes only. It uses the fixed `User-Agent` header `pi-web-tools/0.1.0` and accepts `text/html`, `text/plain`, `text/markdown`, `text/x-markdown`, and `application/json` content types. Unsupported content types and non-2xx responses are rejected before reading the response body.

## Threat feeds

The extension maintains a local blocklist cache that refreshes at most once every 24 hours (with a 5-minute retry cooldown when all feeds fail). The cache stores normalized domain names from these sources:

| Source | Data | URL |
| --- | --- | --- |
| URLhaus (via `malware-filter`) | Malware distribution domains | `https://malware-filter.gitlab.io/malware-filter/urlhaus-filter-domains.txt` |
| HaGeZi Threat Intelligence Feeds (Medium) | Malware, C2, phishing, scam, and cryptojacking domains | `https://raw.githubusercontent.com/hagezi/dns-blocklists/main/wildcard/tif.medium-onlydomains.txt` |
| CERT Polska Warning List v2 | Phishing and fraud domains | `https://hole.cert.pl/domains/v2/domains.txt` |
| OpenPhish Community Feed | Phishing URLs and domains | `https://raw.githubusercontent.com/openphish/public_feed/refs/heads/main/feed.txt` |

The OpenPhish Community Feed permits non-commercial use only. Commercial users must not use this extension while `BLOCKLIST_SOURCES` includes that source. See [src/blocklist.ts](src/blocklist.ts) for the current source list.

The extension matches requested hostnames against the blocklist. A match blocks the exact domain and all subdomains.

When a refresh fails, the tool uses the last valid cache and includes a warning in the output header. When no cache exists, the tool permits public targets and returns a warning. All local-network policy blocks remain active.

Cache files are stored in `~/.pi/agent/state/web-tools/`.

## Commands

`/web-tools-refresh` refreshes the blocklist cache immediately and reports per-source results.

`/web-tools-status` displays cache age, total domain count, cache errors (if any), per-source entry counts, update timestamps, and source errors.

## Limits

- Maximum 5 redirects per `web_fetch` request
- Maximum 5 MB `web_fetch` response body
- 10-second timeout per `web_fetch` request
- 30-second timeout for complete redirect chain
- 20 MB limit per blocklist source
- 30-second timeout per blocklist source fetch
- 30-second timeout per Brave Search request
- Tool output for `web_fetch` and all search tools is limited to Pi defaults: 50 KB or 2,000 lines, whichever is reached first

## Known limits

`web_fetch` does not:

- Render JavaScript or dynamic pages
- Support POST requests, forms, or file uploads
- Send custom headers, cookies, or credentials
- Parse PDF documents or extract text from PDFs
- Download or cache page content
- Generate summaries or call additional models
- Cache DNS results between requests

## Development

Run `npm ci` and `just check`. See [Contributing](CONTRIBUTING.md) for live verification and repository checks.

The [design](docs/design.md) describes the module boundaries. The [invariants](docs/invariants.md) link each guarantee to its checks.

## License

MIT. See [LICENSE](LICENSE). Note the non-commercial usage restriction for the OpenPhish Community Feed above.
