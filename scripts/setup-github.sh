#!/usr/bin/env bash
# Apply GitHub repository settings, actions permissions, security features,
# labels, and branch/tag rulesets for bcrisp4/pi-web-tools.
# Idempotent: updates existing rulesets in place.
# Requires: gh authenticated as a repository admin.
set -euo pipefail

repo="${1:-bcrisp4/pi-web-tools}"

echo "Repository settings for $repo"
gh api --method PATCH "repos/$repo" --silent --input - <<'JSON'
{
  "has_wiki": false,
  "has_projects": false,
  "has_discussions": false,
  "allow_squash_merge": true,
  "allow_merge_commit": false,
  "allow_rebase_merge": false,
  "allow_auto_merge": true,
  "delete_branch_on_merge": true,
  "squash_merge_commit_title": "PR_TITLE",
  "squash_merge_commit_message": "PR_BODY",
  "security_and_analysis": {
    "secret_scanning": { "status": "enabled" },
    "secret_scanning_push_protection": { "status": "enabled" }
  }
}
JSON

echo "Actions workflow permissions"
gh api --method PUT "repos/$repo/actions/permissions/workflow" --silent --input - <<'JSON'
{
  "default_workflow_permissions": "read",
  "can_approve_pull_request_reviews": false
}
JSON

echo "Security features"
gh api --method PUT "repos/$repo/vulnerability-alerts" --silent
gh api --method PUT "repos/$repo/automated-security-fixes" --silent
gh api --method PUT "repos/$repo/private-vulnerability-reporting" --silent

echo "Labels"
gh label create dependencies --repo "$repo" --force --color 0366d6 \
  --description "Dependency update"

put_ruleset() {
  local name="$1" body id
  body="$(cat)"
  id="$(gh api "repos/$repo/rulesets" --jq ".[] | select(.name == \"$name\") | .id")"
  if [ -n "$id" ]; then
    gh api --method PUT "repos/$repo/rulesets/$id" --silent --input - <<<"$body"
  else
    gh api --method POST "repos/$repo/rulesets" --silent --input - <<<"$body"
  fi
  echo "Ruleset: $name"
}

# No bypass actors: every change to main goes through a pull request with green checks.
# Required approvals is 0 because a sole maintainer cannot approve their own PR.
# TypeScript is analyzed alongside Actions for the src/*.ts extension.
put_ruleset main <<'JSON'
{
  "name": "main",
  "target": "branch",
  "enforcement": "active",
  "conditions": { "ref_name": { "include": ["~DEFAULT_BRANCH"], "exclude": [] } },
  "bypass_actors": [],
  "rules": [
    { "type": "deletion" },
    { "type": "non_fast_forward" },
    {
      "type": "pull_request",
      "parameters": {
        "required_approving_review_count": 0,
        "dismiss_stale_reviews_on_push": true,
        "require_code_owner_review": false,
        "require_last_push_approval": false,
        "required_review_thread_resolution": true,
        "allowed_merge_methods": ["squash"]
      }
    },
    {
      "type": "required_status_checks",
      "parameters": {
        "strict_required_status_checks_policy": true,
        "required_status_checks": [
          { "context": "CI OK" },
          { "context": "Dependency review" },
          { "context": "Analyze (actions)" },
          { "context": "Analyze (javascript-typescript)" }
        ]
      }
    },
    {
      "type": "code_scanning",
      "parameters": {
        "code_scanning_tools": [
          {
            "tool": "CodeQL",
            "security_alerts_threshold": "high_or_higher",
            "alerts_threshold": "errors"
          }
        ]
      }
    }
  ]
}
JSON

# Only repository admins can create, move, or delete v* release tags.
put_ruleset "release tags" <<'JSON'
{
  "name": "release tags",
  "target": "tag",
  "enforcement": "active",
  "conditions": { "ref_name": { "include": ["refs/tags/v*"], "exclude": [] } },
  "bypass_actors": [
    { "actor_id": 5, "actor_type": "RepositoryRole", "bypass_mode": "always" }
  ],
  "rules": [
    { "type": "creation" },
    { "type": "update" },
    { "type": "deletion" },
    { "type": "non_fast_forward" }
  ]
}
JSON
