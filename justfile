check:
    npm run check

test:
    npm test

typecheck:
    npm run typecheck

integration:
    npm test -- --mode integration

lint-repo:
    shellcheck scripts/*.sh
    uvx zizmor .github/workflows
    uvx --from actionlint-py actionlint
