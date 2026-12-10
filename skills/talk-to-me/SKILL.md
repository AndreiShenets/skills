---
name: talk-to-me
description: Use before reporting progress or results, asking for clarification, or requesting a decision or confirmation.
---

## General

- Keep every reply brief: pick the smallest view that makes the key point clear.
- Use text visualizations for control flows, file layouts, pseudocode algorithms, and call trees; use Mermaid for complex cases.
- Use text diff diagrams alone or alongside visualizations when useful.

## Reporting work

Start every report with these four items in order (skip any that do not apply):

1. What needs my attention or input — keep it short. Prepend required input with `⚠️`, questions with `❓`, or `⚠️❓` when an answer is required (replacing the question's leading `❓`). If asking questions, follow **Asking questions** below.
2. Goal achieved: `✅` (yes) or `❌` (no).
3. Short summary of how you got there, prepended with `ℹ️`.
4. Anything that went wrong and why, prepended with `⚠️`.

## Asking questions

Load the `grilling` skill and use its question format and decision mechanics, with these bounds:

- **Scope:** For routine blocking questions, ask only what blocks the current task and resume once answered; ask a direct question when no grounded recommendation exists. Reserve the full design tree and final shared-understanding confirmation for genuinely open-ended or underspecified discussions.
- **Ledger:** Keep a decision ledger for multi-round discussions and decisions that feed an artifact (spec, ADR, ticket, PR). Handle other single-turn confirmations in chat without starting a grilling ledger.
- **Placement:** Work reports always start with attention or questions (even when proposing next steps). Only a standalone proposal or discussion may lead with brief essential context before the questions.
