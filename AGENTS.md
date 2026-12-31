# pi-web-tools

## Before changing

| Change | Read | Reason |
| --- | --- | --- |
| Page requests or feeds | [Security policy](SECURITY.md), [INV-01 to INV-04](docs/invariants.md) | Every hop must preserve network restrictions, even with a stale cache. |
| Search or rendering | [Design](docs/design.md), [search tests](test/search.test.ts) | Only the Brave client handles the token. Results reach both the model and terminal. |
| SDK, manifest or dependencies | [Session test](test/session.test.ts), [contributing](CONTRIBUTING.md) | The installed CLI must discover the actual package and execute its tools. |
| CI or repository settings | [Rulesets](scripts/setup-github.sh) | Required check names must match workflow jobs to keep main mergeable. |

## After changing

| Change | Run | Reason |
| --- | --- | --- |
| Source, tests or dependencies | `just check` | Enforce module boundaries and exercise Pi in isolation. |
| Page transport or feeds | `just integration` | A fake request cannot verify DNS and TLS. |
| Scripts or workflows | `just lint-repo` | Catch shell and workflow errors before pushing. |
