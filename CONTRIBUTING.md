# Contributing

Use Node.js 22.19 or later, npm and [just](https://github.com/casey/just). Repository checks also use ShellCheck and uv.

1. Create a feature branch in a separate worktree under `.agents/worktrees/`. Run `npm ci` there.
2. Read the [design](docs/design.md) and relevant [invariants](docs/invariants.md). Reproduce behaviour changes with a failing test first. Use real Pi and mock only external boundaries.
3. Run the applicable checks below.
4. Open a pull request against `main`. Resolve conversations and squash merge once CI, dependency review and both CodeQL checks pass.

## Checks

| Command | Coverage |
| --- | --- |
| `just check` or `npm run check` | Import restrictions, strict types and Vitest. Includes a real Pi process with a temporary home and loopback provider. No provider credentials or public network required after installation. |
| `just integration` | Fetch RFC 9110 over public DNS and TLS with the production page transport. Download and parse each [threat feed](README.md#threat-feeds), including the non-commercial OpenPhish feed. Uses no Brave credits. |
| `just lint-repo` | ShellCheck, zizmor and actionlint. |
| `npm audit` | Known advisories in the dependency tree. |

For interactive verification run `pi --no-extensions -e "$PWD"`. Check `/web-tools-status`, fetch a public page and confirm a local URL is rejected. The first fetch may refresh feeds. Search needs `BRAVE_API_KEY`.

Keep development SDK versions pinned and Pi peer ranges compatible with the host. Revisit the scoped minimatch override when Pi updates its pinned dependency. The override applies to this checkout, not the user's Pi installation.

## Repository administration

Once the initial main branch exists, an administrator can run `scripts/setup-github.sh bcrisp4/pi-web-tools` with authenticated GitHub CLI access. It applies squash-only merging, read-only workflow defaults, security features, a dependency label and rules for main and release tags. Keep required contexts aligned with workflow job names.
