---
name: context-to-spec
description: Formats already-gathered context into a requirements or technical specification document with stable IDs and explicit open questions.
disable-model-invocation: true
metadata:
  version: 2026-12-10
---

# Context To Spec

Format already-available context into a `Requirements` or `Technical Spec` document or a custom structure if requested, scaled to the scope of the work. Work only from context already in the conversation and explicitly referenced files, no unsolicited repo/ticket exploration. Record every unknown, ambiguity, or contradiction as an `OQ-` item. Output in chat by default; write a file only when requested.

## Rules

- **Provenance:** List every input used in `Sources`. Untagged items are confirmed from sources, when a grilling decision ledger is in context, only ledger entries count as confirmed decisions. Tag derivations not explicitly stated in sources with `[Inferred]`, and unverified premises that materially affect the outcome with `Assumed → A-xxx`.
- **Record each fact once** where it belongs: rules and validations inside their functional requirements `FR-`, contract details in `Interfaces & Contracts`, entity meaning in `Data & Domain Model` or `Storage & Data Models`.
- **Category discipline:** Record a missing requirement as an open question `OQ-` not a risk `R-`. Keep non-functional requirements `NFR-` for quality attributes rather than restated functional behavior. Omit acceptance criteria that merely restate their `FR-`.
- **Materiality:** Include an optional section, assumption, decision, risk, or open question only when it materially affects scope, design, estimation, or delivery.
- **Testability:** Make every requirement measurable and observable, or attach an `OQ-` asking for the missing criterion.
- **Contradictions:** Record conflicting source statements as an `OQ-` citing both sources.
- **Living documents:** On updates, preserve existing IDs and mark removed items `~~FR-XXX~~ Removed: <reason>`.
- **Thin context:** Even when context is sparse, produce the requested structure tightly and set the Readiness verdict to `Blocked by OQ-...`.

## Sections

**Core** (always evaluate—write it, mark `N/A: <reason>`, or link an `OQ-`):
- `Summary` — 2–3 bullet TL;DR + **Readiness verdict** (`Ready` | `Ready with OQs` | `Blocked by OQ-xxx`).
- `Sources` — artifacts, tickets, files, or discussions used.
- `Scope` — `In Scope` and `Out of Scope`.
- `Functional Requirements` (`FR-`).
- `Assumptions` (`A-`).
- `Open Questions` (`OQ-`).

**Optional** (suggested; include only when material, omit silently otherwise; add other sections when material):
- **Requirements:** `Problem Statement`, `Goals & Success Criteria`, `Actors & Stakeholders`, `Workflows / Primary Flow` (+ Observable Success for task-level), `Data & Domain Model`, `Integrations & Dependencies` (Direction, Protocol, Purpose, Data, Impact), `Non-Functional Requirements` (`NFR-`), `Exceptions & Failure Handling` (`EX-`), `Acceptance Criteria` (`AC-`, cross-cutting only), `Constraints`, `Milestones`, `Risks` (`R-`), `Glossary`.
- **Technical Spec:** `Background & Context`, `Constraints`, `Non-Functional Requirements` (`NFR-`), `Decisions & Trade-offs` (`D-`), `Architecture` (Overview, Diagrams only if they beat prose, Components & Responsibilities, Storage & Data Models, Interfaces & Contracts, Security), `Testing Strategy`, `Implementation & Rollout Plan` (phases with T-shirt sizes when large; otherwise plain steps), `Risks` (`R-`).

## IDs and Item Format

Use 3-digit padded IDs, MoSCoW priority only (`Must Have` / `Should Have` / `Could Have` / `Won't Have`), bold field labels (`**Details:** ...`), and two trailing spaces at the end of field lines for tight line breaks in Markdown.

- `### FR-001 | <MoSCoW>: <summary>` — `**Details:**` (+ optional `**Rules:**`, `**Design implications:**`, non-obvious `**Acceptance criteria:**`)
- `### NFR-001 | <Category>: <summary>` — `**Details:**`, `**Target:**` (measurable), `**Measurement:**`
- `### D-001: <summary>` — `**Context:**`, options with pros/cons (`~~rejected~~`), `**Decision:**` & rationale
- `### A-001: <summary>` — `**Details:**`, `**Affects:**`, `**Impact if wrong:**`
- `### OQ-001: <summary>` — `**Question:**`, `**Affects:**`, `**Why it matters:**` (+ optional `**Owner:**`, `**Needed by:**`)
- `### R-001 | <Low|Medium|High> / <Low|Medium|High>: <summary>` — `**Details:**`, `**Mitigation:**`
- `### EX-001: <summary>` — `**Scenario:**`, `**Expected behavior:**`
- `### AC-001: <summary>` — `**Given:**`, `**When:**`, `**Then:**` (or observable check)

## Audit

Before returning the document, verify:
1. Every core section is filled, marked `N/A: <reason>`, or linked to an `OQ-`; only material optional sections appear.
2. Every requirement is testable or linked to an `OQ-`.
3. Every inferred or assumed item is tagged; confirmed facts trace to `Sources` (or the decision ledger, if present).
4. Every `A-` and `OQ-` lists affected IDs; every contradiction cites both sources.
5. No fact is duplicated across sections.
