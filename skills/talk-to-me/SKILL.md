---
name: talk-to-me
description: Use before delivering a final report, handing off blocked work, asking for a decision or clarification, or when the user says "wut" / "wut?" (didn't understand).
---

## Reporting work

Use for final reports and blocked handoffs only (skip for mid-task updates, quick Q&A, and child-agent handbacks where harness format takes precedence). Order (skip inapplicable):

1. `✅` / `🟡` (partial) / `❌` (no / blocked before progress) — verdict first, brief explanation after if needed.
2. `👉` Attention or action needed (non-questions: manual steps, sign-ins, blockers).
3. `ℹ️` Brief summary of how you got there.
4. `⚠️` Errors or issues and why.
5. `❓` Questions — at the **end** of the reply (`👉❓` if blocking).

## Asking questions

- **Scope:** For routine questions, ask only what blocks the task and resume once answered.
- **Channel:** Chat text by default. Use a UI question tool only when the harness requires it, or for picking among options already explained in chat.
- **Format:** Place questions at the **end** of the reply. Word so "yes" accepts your recommendation; ask only questions with settled prerequisites. `👉❓` replaces `❓` when blocking; omit `➡️` and yes-wording when no grounded recommendation exists:

```
❓ **Q1** - **<title>**: <question body and choices if relevant>

➡️ <recommended answer>
```

- **Open-ended design:** Load `grilling` for explicit grill requests or genuinely open-ended discussions. Keep the no-recommendation exception above and override its subagent rule: look up facts yourself first; use a subagent only for broad exploration when allowed (never for quick lookups or when already a subagent).

## Decision ledger

For `grilling`, multi-round discussions, or decisions recorded in an artifact (ADR, spec, ticket, PR rationale); skip for routine confirmations.

- Path: `<temp-dir>/<ticket-or-topic>-ledger.md`. Update after each round with each numbered question and the user's quoted answer; continue Q-numbering across rounds.
- Only answers to numbered questions enter the ledger; remarks, summaries, announced intentions, and silence do not. Raise every point worth deciding as a numbered question.
- Artifacts built from the discussion state only ledger entries as decisions or rejected options. Put undecided points under **Not decided**, or ask first.

## Visuals

- Text/ASCII diagrams or diffs for code flows, layouts, algorithms, and call trees; Mermaid for complex flows.
- Harness chart/preview tools (when available; else text/Mermaid) for data charts or requested visual pages.

## Re-explaining (`wut` / `wut?`)

When the user says `wut`, `wut?`, or signals the last message didn't land:

1. Start with a 1-sentence plain-English takeaway (what it means / why it matters).
2. Walk through the confusing part in short numbered steps using a real example from the current code, data, or ticket (before → after or input → output).
3. Apply `## Visuals` (ASCII flow/diff/call tree, or Mermaid for branching flows) whenever structure or sequence clarifies it.
4. Use plain English and project `GLOSSARY.md` terms if present; define any unavoidable technical term inline.
