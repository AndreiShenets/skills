---
name: md-confluence-sync
description: Synchronize Markdown files with Confluence while preserving frontmatter, comments, attachments, and Confluence-only content.
disable-model-invocation: true
---

# Markdown-Confluence Sync

Synchronize explicitly selected Markdown with Confluence pages. Markdown is authoritative; a pull or an explicit overwrite accepts one side for that operation only. Follow the Atlassian MCP tool contracts for all Confluence reads, writes, and attachments.

## Gate

1. Require the Atlassian Rovo MCP v2 server (`https://mcp.atlassian.com/v2/mcp`). If it is unavailable, say so and stop.
2. Require an explicit file or unambiguous glob. Validate its [frontmatter](./assets/frontmatter.md), then select create, push, pull, or explicit overwrite.
3. For an existing page, decide by change state before editing anything.

## Change State

Compare at whole-second precision:

```text
localChanged  = lastModifiedAt > lastSyncedAt
remoteChanged = published version modified after lastSyncedAt
                or a pending draft differs from the published page
```

An empty `lastSyncedAt` for an existing page means unknown state: ask which side to accept unless an explicit overwrite is already accepted.

| Flow | State | Action |
|---|---|---|
| Push or pull | Both changed | Stop and ask; no merge baseline exists |
| Push | Local only | Push |
| Push | Remote only | Stop and ask whether to pull or overwrite |
| Pull | Remote only | Pull |
| Pull | Local only | Stop and ask whether to push or discard local changes |
| Push or pull | Neither | Report no changes and stop |
| Explicit overwrite | Any | Continue only after the user accepts the losses |

## Sync Rules

- Frontmatter stays in Markdown. The [disclaimer](./assets/templates/template-confluence-disclaimer.md) stays in Confluence: prepend or refresh it on every write, strip it on pull.
- Represent authored Markdown faithfully: headings, tables, hard line breaks, and code block content. If something cannot be represented, or space instructions conflict with faithful synchronization, stop and ask; never drop or rewrite it silently.
- On push, change only what the Markdown changed. Content that exists only in Confluence (macros, layouts, mentions, unsupported media) stays in place.
- Before an edit touches text carrying an inline comment, ask the user.
- When the Markdown references local images or diagram source files, follow the [image rules](./assets/images.md).
- After a write, re-read the page and confirm the title and authored content landed and, unless overwriting, that inline comments and Confluence-only content survived. Only then update synchronization metadata.

## Flows

| Flow | Steps | Metadata on success |
|---|---|---|
| Create | Create a classic `page` under `spaceId`/`parentId` with the disclaimer and Markdown content | Set `confluence` URL and `lastSyncedAt` |
| Push | Apply the Markdown changes to the current page under the sync rules | Refresh `confluence` if the title slug changed; set `lastSyncedAt` |
| Pull | When the published page and a pending draft differ, ask which to import. Import representable content and title; keep existing source-relative image and source-file links; import no Confluence-only markup, IDs, or transient URLs; report unsupported constructs at the end | Set `lastModifiedAt` and `lastSyncedAt` to the same UTC time |
| Explicit overwrite | After acceptance that inline comments get unanchored and Confluence-only content and edits are lost, replace the whole body | Same as push |

## Failure And Completion

Page writes, attachment uploads, and local edits are separate, non-transactional side effects. On success, report omitted pull content, preserved Confluence-only content, and any accepted comment detachment. On failure, leave synchronization metadata unchanged, report what already happened (page URL, uploaded attachments), and ask how to proceed.
