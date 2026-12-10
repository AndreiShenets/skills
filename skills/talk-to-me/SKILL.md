---
name: talk-to-me
description: Use before delivering a final report, handing off blocked work, or asking for a decision or clarification.
---

## Reporting work

Use for final reports and blocked handoffs only (skip for mid-task updates, quick Q&A, and child-agent handbacks where harness format takes precedence). Order (skip inapplicable):

1. `✅` / `🟡` (partial) / `❌` — verdict first, brief explanation after if needed.
2. `👉` Attention or action needed (non-questions: manual steps, sign-ins, blockers).
3. `ℹ️` Brief summary of how you got there.
4. `⚠️` Errors or issues and why.
5. `❓` Questions — at the **end** of the reply (`👉❓` if blocking).

## Asking questions

- **Scope:** Ask only what blocks the task and resume once answered. Ask directly when no grounded recommendation exists.
- **Channel:** Chat text by default. Use a UI question tool only when the harness requires it, or for option-picking after explaining in chat.
- **Format:** Word so "yes" accepts your recommendation; ask only questions with settled prerequisites:

```
❓ **Q1** - **<title>**: <question body and choices if relevant>

➡️ <recommended answer>
```

- **Open-ended design:** Load `grilling` only for genuinely open-ended or underspecified discussions. Override its subagent rule: look up facts yourself first; use a subagent only for broad exploration when allowed (never for quick lookups or when already a subagent).

## Decision ledger

For multi-round discussions or decisions feeding an artifact (ADR, spec, ticket, PR); skip for single-turn confirmations.

- Path: `<temp-dir>/<ticket-or-topic>-ledger.md` (harness preferred temp dir). Update after each round with each numbered question and the user's quoted answer.
- Only answers to numbered questions enter the ledger; remarks, summaries, announced intentions, and silence do not. Raise every point worth deciding as a numbered question.
- Artifacts from the session state only ledger entries as decisions or rejected options. Put everything else under **Not decided**, or ask first.

## Visuals

- Text/ASCII diagrams or diffs for code flows, layouts, algorithms, and call trees; Mermaid for complex flows.
- Harness chart/preview tools for data charts or requested visual pages.
