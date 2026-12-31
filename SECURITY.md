# Security policy

Report vulnerabilities through [GitHub private vulnerability reporting](https://github.com/bcrisp4/pi-web-tools/security/advisories/new). Include the affected commit, a minimal reproduction and the impact. Remove credentials, sensitive URLs and personal data.

## Trust boundaries

1. Model-supplied page URLs and redirect targets are untrusted. The page transport restricts schemes, ports and addresses. Public sites can still observe your IP address, path and query. HTTP offers no transport confidentiality.
2. Search queries, location parameters and Goggles go to Brave. Search requests reject redirects. The extension runs in Pi's process and shares its environment with other extensions.
3. Feed downloads trust the configured HTTPS publishers. Blocklists can miss threats. If refresh fails, public pages remain available with a warning. Local network checks stay active.
4. Retrieved text can contain misleading instructions or sensitive data. Pi can send it to your model provider and retain it in session history. Treat it as untrusted input.

See [invariants](docs/invariants.md) for the checks and [design](docs/design.md) for limits and failure handling.
