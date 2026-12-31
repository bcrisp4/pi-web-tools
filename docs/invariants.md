# Invariants and verification

## Network and state

| ID | Guarantee | Evidence |
| --- | --- | --- |
| INV-01 | Every page hop passes URL and blocklist checks. The socket lookup validates all DNS answers before connecting. Only anonymous GETs on default ports are allowed. | [URL and address policy](../test/policy.test.ts), [redirects and lookup](../test/fetch.test.ts), [live TLS](../test/page.integration.ts) |
| INV-02 | The Brave client alone reads the key. It sends the subscription header only to fixed Brave endpoints and rejects redirects. Feed URLs are fixed and separate from model input. | [Loopback redirect](../test/search.test.ts), [feed requests](../test/extension.test.ts), [live feeds](../test/feeds.integration.ts), [Pi session](../test/session.test.ts) |
| INV-03 | The only extension state on disk is the blocklist cache. Publish it by atomic rename. A failed feed keeps its previous domains. Cancellation by one caller leaves a shared refresh running. | [Cache persistence and concurrency](../test/blocklist.test.ts) |
| INV-04 | A failed refresh may allow public pages. Report stale or missing protection before the URL so truncation preserves the warning. Network restrictions always apply. | [Warnings and truncation](../test/extension.test.ts), [blocked subdomain](../test/session.test.ts) |

The [import check](../scripts/check-imports.mjs) flags accidental uses of network or filesystem APIs outside their owning modules. It checks source patterns. Review changes to the actual transport and cache paths as well.

## Tool contracts

| ID | Behaviour | Evidence |
| --- | --- | --- |
| CON-01 | Pi discovers all five tools through the package manifest. Provider requests exclude the subscription token. | [CLI session](../test/session.test.ts) |
| CON-02 | Reject unsupported types, non-success statuses and oversized responses. Preserve structured whitespace, table separators and visible main text without running scripts. | [Transport](../test/fetch.test.ts), [extraction](../test/html.test.ts) |
| CON-03 | Search retries a rate limit once, respects cancellation and caps the delay at ten seconds. Truncated model output stays within Pi's byte and line limits. | [Search](../test/search.test.ts), [output](../test/extension.test.ts) |
