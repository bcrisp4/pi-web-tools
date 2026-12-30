# Web tools

Pi extension that provides safe web content retrieval and Brave Search tools.

## Install

Set the Brave Search API key in the environment before Pi starts:

```bash
export BRAVE_API_KEY=your-api-key
```

Create a symlink in your Pi extensions directory:

```bash
mkdir -p ~/.pi/agent/extensions
ln -s ~/src/pi-web-tools ~/.pi/agent/extensions/pi-web-tools
```

Verify the symlink:

```bash
readlink ~/.pi/agent/extensions/pi-web-tools
```

Expected output: `/Users/ben/src/pi-web-tools`

Reload Pi after you change the API key or the extension.

Brave API access depends on the selected Brave subscription. See the [Brave Search API documentation](https://api.search.brave.com/app/documentation).

## Tools

### `web_fetch`

Retrieves static public HTML, plain text, Markdown, and JSON pages as extracted text.

The tool accepts one required parameter: `{ url: string }`. It returns the final URL, content type, redirect count, and extracted plain text. It also returns a warning when no current blocklist cache exists.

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

All search tools use the `BRAVE_API_KEY` environment variable and send it in the `X-Subscription-Token` header.

Requests use a 30-second timeout. The extension retries HTTP 429 responses once and honors the `Retry-After` header up to a 10-second delay. Pi cancellation signals cancel active requests and retry waits.

The extension returns readable errors for missing API keys, empty queries, non-JSON responses, and failed HTTP requests.

## Brave Search API endpoints

- Web context: `https://api.search.brave.com/res/v1/llm/context`
- News: `https://api.search.brave.com/res/v1/news/search`
- Images: `https://api.search.brave.com/res/v1/images/search`
- Places: `https://api.search.brave.com/res/v1/local/place_search`

## `web_fetch` security policy

The `web_fetch` tool sends anonymous `GET` requests only. The tool blocks:

- URLs with credentials, fragments, or non-default ports
- IP addresses in URLs
- All non-public addresses: loopback, private, link-local, multicast, reserved, carrier-grade NAT, unique-local IPv6, IPv4-mapped IPv6
- `localhost` and `.localhost` names
- Hostnames without a public DNS suffix
- Known malicious domains from threat blocklists

The tool validates DNS results before each connection to prevent DNS rebinding attacks.

The tool accepts `http` and `https` schemes only. It uses the fixed `User-Agent` header `ben-pi-web-fetch/1.0` and accepts `text/html`, `text/plain`, `text/markdown`, `text/x-markdown`, and `application/json` content types.

The tool rejects PDF documents, images, archives, audio, video, fonts, executables, and unknown content types.

## Threat feeds

The extension maintains a local blocklist cache that refreshes at most once every 24 hours. The cache stores normalized domain names from these sources:

| Source | Data | URL |
| --- | --- | --- |
| URLhaus | Malware distribution hosts | `https://urlhaus.abuse.ch/downloads/hostfile/` |
| CERT Polska Warning List v2 | Phishing and fraud domains | `https://hole.cert.pl/domains/v2/domains.txt` |
| OpenPhish Community Feed | Phishing URLs and domains | `https://raw.githubusercontent.com/openphish/public_feed/refs/heads/main/feed.txt` |

The OpenPhish Community Feed permits non-commercial use only. Commercial users must not use this extension while the `BLOCKLIST_SOURCES` configuration includes that source. See `blocklist.ts` for the current source list.

The extension matches requested hostnames against the blocklist. A match blocks the exact domain and all subdomains.

When a refresh fails, the tool uses the last valid cache and returns a warning. When no cache exists, the tool permits public targets and returns a warning. All local-network policy blocks remain active.

Cache files are stored in `~/.pi/agent/state/web-tools/`.

## Commands

`/web-tools-refresh` refreshes the blocklist cache immediately and reports per-source results.

`/web-tools-status` displays cache age, total domain count, per-source entry counts, update timestamps, and source errors.

## Limits

- Maximum 5 redirects per `web_fetch` request
- Maximum 5 MB `web_fetch` response body
- 10-second timeout per `web_fetch` request
- 30-second timeout for complete redirect chain
- 20 MB limit per blocklist source
- 30-second timeout per blocklist source fetch
- 30-second timeout per Brave Search request
- `web_fetch` output is limited to Pi defaults: 50 KB or 2,000 lines, whichever is reached first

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

Install dependencies:

```bash
npm install
```

Run unit tests:

```bash
npm test
```

Run the TypeScript check:

```bash
npm run typecheck
```
