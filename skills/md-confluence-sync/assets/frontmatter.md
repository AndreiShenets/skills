# Frontmatter Contract

Every synchronized Markdown file starts with YAML frontmatter.

## Fields

| Field | Requirement | Meaning |
|---|---|---|
| `title` | Always | Exact Confluence page title |
| `confluence` | Always | Full page URL; empty only before page creation |
| `source` | Always | Repository-root-relative Markdown path |
| `sourceUrl` | Always | Repository URL for the Markdown source |
| `spaceId` | Create | Numeric Confluence space ID |
| `parentId` | Create | ID of the parent page or container |
| `metadata.lastSyncedAt` | Always | Last successful synchronization |
| `metadata.lastModifiedAt` | Always | Last source change |

Use UTC `YYYY-MM-DD HH:mm:ss` timestamps. An empty `lastSyncedAt` means no synchronization baseline is known.

```yaml
---
title: Team | Document
confluence: https://example.atlassian.net/wiki/spaces/TEAM/pages/123456/Team+Document
source: docs/document.md
sourceUrl: https://example.com/repository/blob/main/docs/document.md
spaceId: 12345
parentId: 67890
metadata:
  lastSyncedAt: 2026-08-31 12:00:00
  lastModifiedAt: 2026-08-31 11:45:00
---
```

## Timestamp Rules

- `lastModifiedAt` tracks changes to authored Markdown, authored frontmatter, and referenced local images or source files.
- Synchronization-managed changes to `confluence` and `lastSyncedAt` do not by themselves advance `lastModifiedAt`.

Keep `title`, `source`, and `sourceUrl` aligned with the file after moves or renames.
