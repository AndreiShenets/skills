# Issue tracker: on-premises Azure DevOps

## Configuration

Copy this template to `docs/agents/issue-tracker.md` in the target repository, replace the placeholders below, and link that file from its existing `AGENTS.md`/`CLAUDE.md` issue-tracker section. Keep the global engineering skills unchanged.

Work items and specs live in **<project>** on **<server>/<collection>**. Load the `azure-devops` skill. In commands below, `azdo` means:

```text
node "<installed-skill-path>/scripts/azdo.mjs" --server https://<server> --collection <collection> --project <project>
```

Use the actual installed path, not a new shell alias or an assumed executable. Explicit tracker context is required even inside a clone: the tracker project can differ from the Git project. Discover syntax through `azdo issue --help` and `azdo issue <operation> --help`. Do not substitute the generic GET-only `api` command for work-item writes.

Choose existing types using `azdo issue types --json name,states,fields` and fill these in before using this tracker:

| Role | Work-item type |
|---|---|
| Spec / wayfinder map | <spec-type> |
| Implementation ticket / decision child | <ticket-type> |

For a Basic process, Epic → Issue or Issue → Task are useful hierarchy pairs. Choose types appropriate to the project's process; same-level parent/child links may not display on backlogs. Labels are work-item tags, not types or workflow states; no separate label creation command is needed.

## Operations

Every command below uses the full configured invocation above. Bodies are UTF-8 files; keep multiline Markdown out of shell variables. `--body-file -` also accepts piped UTF-8 input.

| Intent | Command |
|---|---|
| Publish a spec or ticket | `azdo issue create --type "<type>" --title "..." --body-file issue.md --label ready-for-agent` |
| Read full ticket and discussion | `azdo issue view <id> --json number,title,body,bodyFormat,rev,type,state,status,labels,assignees,comments,parent,children,blockedBy,createdBy,createdDate,changedDate,url` |
| Find the triage queue | `azdo issue list --state open --limit 0 --json number,title,body,labels,comments,assignees,createdDate,url` |
| Filter by tag | `azdo issue list --label ready-for-agent --state open --limit 0 --json number,title,body,labels,assignees,url` |
| Replace title/body | `azdo issue edit <id> --title "..." --body-file issue.md --if-rev <rev-from-prior-read>` |
| Add a comment | `azdo issue comment <id> --body-file comment.md` |
| Add/remove tags atomically | `azdo issue edit <id> --add-label ready-for-agent --remove-label needs-triage` |
| Link a child to its spec/map | `azdo issue edit <child-id> --parent <parent-id>` |
| Create a child already linked | `azdo issue create --type "<ticket-type>" --title "..." --body-file ticket.md --parent <spec-id>` |
| Add native blocking edges | `azdo issue edit <blocked-id> --blocked-by <blocker-id>,<other-blocker-id>` |
| Remove blocking edges | `azdo issue edit <blocked-id> --remove-blocked-by <blocker-id>` |
| Link an external source spec | `azdo issue edit <id> --link https://<spec-url>` |
| Claim an unassigned ticket | `azdo issue edit <id> --assignee @me --if-unassigned` |
| Clear assignment deliberately | `azdo issue edit <id> --unassign` |
| Close / reopen | `azdo issue close <id>` / `azdo issue reopen <id>` |

`number` and `id` are the same collection-wide work-item ID. References to source specs must be real parent links or spec hyperlinks, not just unlinked titles. Work-item IDs and PR IDs are separate namespaces; a bare `#42` means a work item here, never an inferred PR.

## Bodies, states and recovery

- Markdown uses escaped HTML `<pre>` source, not rendered Markdown, on this Server API. Line endings normalize to LF; headings, checkboxes, code and Unicode stay in the returned source. Native HTML is returned untouched with `bodyFormat=html`; pass `--body-format html` when editing it. Server sanitization that rewrites submitted source produces exit 8: inspect the saved body before further edits. Never silently convert an existing HTML body to Markdown.
- Body edits must use the revision returned alongside that exact body. On a revision conflict, read the latest body, merge the intended change, and deliberately submit with its new revision. Tags and links are delta edits protected by the CLI's own revision test; no automatic retry.
- `status=open` covers Proposed/InProgress/Resolved categories; `status=closed` covers Completed/Removed. `state` holds the project's real state name. Close selects the unique Completed state; reopen prefers the unique Proposed state, otherwise InProgress. Supply `--state "<name>"` if ambiguous, after checking `issue types`.
- To close with an explanation, post and verify a comment first, then close. These are two operations, not an atomic combined write. If close fails, do not post the same comment again.
- Exit 7 means outcome unknown; exit 8 means mutation succeeded but verification/output failed. Read the item/discussion or list possible created items in the original project; never automatically resubmit a create/comment. `issue create` prints a browser URL; `--json id,url` requests structured identity.
- Lists include only visible items, are not snapshots, and default to 30 unless `--limit 0` is supplied. `comments=null` means not loaded. Use a comment-inclusive view or select comments explicitly when triage needs activity history.
- `issue delete <id> --yes` is soft deletion, not closing or permanent removal. Use it only for explicitly authorized cleanup; do not infer permission to delete real tickets from a skill's “prune” instruction.

## Wayfinding operations

- **Map:** create one `<spec-type>` item tagged `wayfinder:map`; its body holds Notes / Decisions so far / Fog.
- **Child:** create a `<ticket-type>` item with `--parent <map-id>` and exactly its `wayfinder:<type>` tag (`research`, `prototype`, `grilling`, `task`).
- **Blocking:** `--blocked-by` adds Predecessor links on the blocked child, pointing at blockers. `blockedBy` returns all predecessor IDs, including completed blockers: read each blocker's `status`; only open blockers gate the child.
- **Frontier:** list all open children using `issue list --parent <map-id> --state open --limit 0 --json number,title,assignees,blockedBy,url`. Drop assigned children and those with any open blocker, then take the first in the map's order (the CLI itself sorts by ID).
- **Claim:** `--assignee @me --if-unassigned` is the session's first write; an assigned item or revision conflict means someone else may have claimed it. Refresh the frontier rather than taking over.
- **Resolve:** add the answer as a verified comment, close the child, then read the latest map body/revision and append a context pointer using `--if-rev`.

## Pull requests as a triage surface

**PRs as a request surface: no.** Work-item operations do not label, close, or inspect PR diffs. PR operations remain under `azdo pr`; enable broader PR triage only after documenting its separate capabilities and conventions.
