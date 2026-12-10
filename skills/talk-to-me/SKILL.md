---
name: talk-to-me
description: Use before delivering a final report, handing off blocked work, or asking for a decision or clarification.
---

## Reporting work

Apply this structure to final reports and blocked handoffs. Skip it for brief mid-task updates, quick Q&A, and child-agent handbacks (harness handback formats take precedence).

Lead with these items in order (skip any that do not apply):

1. `✅` (yes), `🟡` (partial / in progress), or `❌` (no) — goal verdict first, brief prose explanation after if needed.
2. `👉` Needs your attention or action (non-question items only: manual steps, sign-ins, blockers).
3. `ℹ️` Short summary of how you got there.
4. `⚠️` What went wrong and why (reserved for errors and issues).
5. `❓` Questions or decisions needed — place at the **end** of the reply (use `👉❓` when an answer is required to proceed).

## Asking questions

- **Scope:** For routine blocking questions, ask only what blocks the current task and resume once answered. Ask a direct question when no grounded recommendation exists.
- **Channel:** Ask in chat text by default. Use a UI question tool only when the harness requires it, or for option-picking after putting explanations in chat.
- **Format:** Word each question so "yes" accepts your recommendation, and ask only questions whose prerequisites are settled:

```
❓ **Q1** - **<question title>**: <question body, including choices if relevant>

➡️ <recommended answer>
```

- **Open-ended design sessions:** Load `grilling` only for genuinely open-ended or underspecified discussions. Override its subagent lookup rule: look up facts yourself first, and use a subagent only for broad exploration when your harness allows it (never for quick lookups, and never when you are already a subagent).

## Decision ledger

Keep a ledger for multi-round discussions and decisions that feed an artifact (ADR, spec, ticket, PR); handle single-turn confirmations in chat without one.

- Store it at `<temp-dir>/<ticket-or-topic>-ledger.md` (using the harness's preferred temp directory) and update it after each round with each numbered question and the user's quoted answer.
- Only the user's answer to a numbered question enters the ledger. Raise every point worth deciding as a numbered question; remarks outside one, summaries, announced intentions, and silence leave the ledger unchanged.
- An ADR, spec, ticket, or PR body from that session states only ledger entries as decisions or rejected options. Put everything else (implied codebase facts, review findings, proposals) under **Not decided**, or ask first.

## Visuals

- Use text/ASCII diagrams or text diffs for control flows, file layouts, algorithms, and call trees; use Mermaid for complex flows.
- Use harness chart/preview tools for data charts or visual pages when requested.
