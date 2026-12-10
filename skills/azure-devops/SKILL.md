---
name: azure-devops
description: Use the bundled azdo CLI for on-premises Azure DevOps Server work items/issues, builds/pipelines, repositories, pull requests, comments, checks, authentication, or read-only API queries.
---

# azdo CLI

The bundled [azdo CLI](scripts/azdo.mjs) uses Node and curl; Git supplies local repository context.

## Invocation and help

Replace `<skill-path>` with this installed skill's directory. Root help lists operations; operation help provides parameters, defaults and examples. Both work offline.

```text
node "<skill-path>/scripts/azdo.mjs" --help
node "<skill-path>/scripts/azdo.mjs" pr view --help
```

Context comes from cwd or the context flags shown in help, including `--cwd` for another local repository.
Specify the trusted HTTPS server origin via `--server` or `AZURE_DEVOPS_SERVER`; inferred Git remotes are not trusted by default.
Work items and builds belong to a project, not a repository; `issue` and `build` commands need no Git repository or Code permissions when server, collection and project are explicit.

## Operations

| Operation | Capability |
|---|---|
| `issue types` | Discover project work-item types, fields and workflow state categories |
| `issue create` | Create a work item with body, tags, assignee, parent and predecessors |
| `issue view`, `issue list` | Read/find work items; optional full comments and native relationships |
| `issue edit` | Change fields, tags, assignment, parent, blocking links and spec hyperlinks with a revision guard |
| `issue comment`, `issue comments` | Add/read work-item discussion comments |
| `issue close`, `issue reopen` | Select project-specific workflow states by category, not hard-coded names |
| `issue delete` | Explicitly confirmed soft deletion to the recycle bin; no permanent destruction |
| `build list` | List recent project builds, optionally filtered by branch or definition |
| `build show` | Read one build's status, result, branch, commit, duration, and URL |
| `build wait` | Poll a build until completed or timeout (`0` succeeded/partiallySucceeded, `10` failed/canceled, `6` timeout) |
| `auth status` | Runtime, context and authentication diagnostics |
| `repo list`, `repo view` | Discover repositories and read repository details |
| `pr list`, `pr view` | Find and inspect PRs, including full descriptions |
| `pr create` | Create a PR or report an existing matching PR; no push/fork |
| `pr edit` | Update a PR's title and/or description |
| `pr threads` | Read comments and review positions; filter by author/date |
| `pr comment` | Add a PR-level comment or reply to an existing comment |
| `pr checks` | Read posted statuses and policy evaluations, not run pipelines |
| `api <path>` | One collection-relative, same-origin GET; no generic writes or automatic paging |

## Issue-tracker integration

For tracker-based engineering skills (`to-spec`, `to-tickets`, `triage`, `wayfinder`), adapt the bundled [Azure DevOps tracker template](assets/issue-tracker-azure-devops.md) into the target repository's `docs/agents/issue-tracker.md`. Existing global skills stay unchanged. This is a `gh issue`-shaped interface, not a drop-in `gh` replacement; discover supported flags through help.

Labels map to tags; work-item type is explicit. `state` is the native workflow name; `status` is `open`/`closed` by category (Resolved stays open; Completed/Removed are closed). `blockedBy` contains predecessor IDs: read their statuses before deciding whether a ticket is unblocked.

Server 7.0 descriptions/comments are HTML. Default Markdown bodies are stored as escaped preformatted **source**, not rendered Markdown; CRLF/CR becomes LF. Whole text-only `<pre>` bodies return as `bodyFormat=markdown`; other native HTML returns unchanged as `bodyFormat=html`. Use `--body-format html` when round-tripping HTML; server sanitization that changes submitted source produces exit 8, requiring read-only inspection. Replacing a body requires `--if-rev` from its prior read, preventing stale overwrites. `--assignee @me --if-unassigned` makes a guarded claim.

Lists default to 30; use `--limit 0` for all visible matches. Lists are not transaction snapshots and cannot detect work items hidden by area permissions. Comments load only through `--comments`, `--json ...comments`, or `issue comments`; otherwise the `comments` field is null, not an empty discussion. Close and comment are separate operations; post/verify the comment first, then close.

## Authentication

- **Windows:** default Windows credentials through inbox curl; `AZURE_DEVOPS_PAT` fallback only on final 401 or unavailable integrated-auth capability.
- **macOS/Linux:** externally supplied `AZURE_DEVOPS_PAT`.

Agents use the environment variable, keeping tokens out of command arguments. Authentication failures and missing prerequisites have actionable CLI diagnostics.
Work items require Work Items read/read-write and the relevant project/area permissions; creating new tags additionally requires Create tag definition permission.

## Output

Append `--fields` to an operation for offline output-field discovery. `--json <comma-separated-fields>` selects structured output; `--field <path>` emits a raw scalar without an added newline. Stdout contains data; stderr contains diagnostics.

## Exit codes

| Code | Meaning |
|---|---|
| `0` | Success, including existing-PR lookup or no configured checks |
| `1` | Runtime/transport failure |
| `2` | Usage/input error; consult operation help |
| `3` | Missing/rejected authentication |
| `4` | Permission denied |
| `5` | Not found |
| `6` | Checks pending or `build wait` timed out |
| `7` | Unknown write outcome |
| `8` | Mutation succeeded, but verification or output failed |
| `9` | Incomplete retrieval or unknown checks coverage/currentness |
| `10` | Failed checks or failed/canceled build |

Exit 7 or 8 requires read-only follow-up, not automatic resubmission of a write. No configured checks is not evidence of passed CI.
