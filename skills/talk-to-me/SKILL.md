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

When reporting git status, highlight **pushed** and `worktree clean` in bold or backticks.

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

1. Lead with a 1-sentence takeaway.
2. Walk through it step-by-step using a real example from the current code, data, or ticket (before → after or input → output).
3. Apply `## Visuals` if applicable.
4. Write in ASD-STE100 Simplified Technical English using `GLOSSARY.md` terms if present; define unavoidable jargon inline.
