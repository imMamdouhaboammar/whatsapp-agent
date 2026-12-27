---
name: session-learnings
description: >-
  Convert sessions, conversations, problems, ideas, discussions, and mistakes into durable project engineering
  knowledge and failure lessons. Deeply analyzes the session trajectory, writes comprehensive 14-section failure
  dossiers in Failure-lessons/, maintains lessons-index.md, and updates AGENTS.md with brief actionable prevention rules.
  Trigger on: /session-learnings, /failure-lessons, /fable-learning, /deep-learning, /learning-from-mistakes,
  /learn, /learn-rule, or "حول المشاكل والافكار والنقاشات لدروس", "وثق الدروس المستفادة", "استخرج الدروس من الجلسة".
---

# Session Learnings & Failure Lessons Workflow (`session-learnings`)

A structured, battle-tested engineering synthesis workflow that converts session realities, bugs, failed approaches, user corrections, and architectural discussions into permanent project invariants and detailed failure lessons.

---

## Core Philosophy

$$\text{Session Realities} \xrightarrow{\text{Reality Mining}} \text{Failures, Fixes, Root Causes} \xrightarrow{\text{Distillation}} \begin{cases} \text{Detailed Dossiers:} & \texttt{Failure-lessons/*.md} \\ \text{Registry Index:} & \texttt{Failure-lessons/lessons-index.md} \\ \text{Actionable Briefs:} & \texttt{AGENTS.md (Invariants)} \end{cases}$$

> **"Pay for an engineering mistake once. After that, the project should remember it."**
>
> 1. Never produce a superficial conversational summary or simple diff changelog.
> 2. Never sanitize history: failed approaches often hold far more architectural value than the final patch.
> 3. Separate facts from hypotheses honestly (Confirmed vs. Strongly Indicated vs. Hypothesis).
> 4. Produce a **Dual-Tier Deliverable**:
>    - **Detailed Technical Dossier:** Comprehensive 14-section analysis in `Failure-lessons/<topic>.md`.
>    - **Brief Actionable Invariant:** Concise 1-2 sentence rule in `AGENTS.md` pointing directly to the failure lesson.

---

## The 6-Step Execution Protocol

```mermaid
flowchart TD
    S1["1. Reality Mining & Trajectory Inspection"] --> S2["2. Cause & Assumption Classification"]
    S2 --> S3["3. Author 14-Section Failure Dossiers in Failure-lessons/"]
    S3 --> S4["4. Update Failure-lessons/lessons-index.md"]
    S4 --> S5["5. Update AGENTS.md with Brief Invariant Rules"]
    S5 --> S6["6. 3-Step Regression Falsifiability Verification"]
```

---

### Step 1: Reality Mining & Trajectory Inspection

Review the complete session trajectory, conversation history, tool executions, terminal outputs, and git changes.
Extract knowledge across 6 critical dimensions:

1. **User Corrections & Directives:**
   - Exact phrases where the user corrected the agent (`"لا"`, `"بدل كدا"`, `"ليه حاسس الـ hook ضعيف"`, `"الموديل بيعدل عمياني"`).
   - Constraints, overrides, or preferences explicitly stated.
2. **Failed Attempts & Abandoned Paths:**
   - What was attempted first that failed, crashed, or was blocked?
   - What implicit assumptions were proven wrong?
3. **Confirmed Root Causes vs. Surface Symptoms:**
   - What was the actual underlying mechanism (e.g., protocol mismatch, silent truncation cap, stale remote commits)?
   - Why did the architecture allow the failure to occur in the first place?
4. **Verified Solutions & Smart Levers:**
   - The minimal sufficient fix that permanently resolved the root cause.
   - Automation scripts or physical hooks built instead of mere textual advice.
5. **Architectural Trade-offs & Discoveries:**
   - Framework constraints discovered (e.g., single-level directory scanners, 24 KB rule caps, lifecycle event timing).
6. **Future Prevention Requirements:**
   - The exact physical or contractual rule needed so no future agent or contributor repeats the mistake.

---

### Step 2: Cause & Assumption Classification

Every finding must classify its root cause under one of four strict labels:

- **`Confirmed`**: Proven by code inspection, runtime log traces, or reproducible tests.
- **`Strongly Indicated`**: Highly probable, backed by strong correlation, but mechanism not 100% isolated.
- **`Open Hypothesis`**: Plausible explanation requiring further validation.
- **`Unknown`**: Observable symptom documented honestly, cause not yet determined.

> [!CAUTION]
> Never present speculation or unverified guesses as historical facts.

---

### Step 3: Author 14-Section Failure Dossiers in `Failure-lessons/`

For each distinct failure class discovered in the session, create or update a dedicated document under `Failure-lessons/<topic-name>.md` following the canonical 14-section schema:

```markdown
# Failure Lesson: [Descriptive Failure Class Name]

## Context
Where and when this class of problem appeared (environment, tools, architecture).

## What happened
Factual, objective description of the event.

## Observable symptom
What engineers, users, or agents actually saw (exact error messages, user prompts).

## Impact
Why the failure mattered (data loss, silent bypass, broken CI, wasted tokens).

## Incorrect assumption
What the system or agent implicitly assumed that turned out to be wrong.

## Root cause
State one of: Confirmed | Strongly indicated | Open hypothesis | Unknown.
Explain the technical evidence and underlying mechanism.

## Why the architecture allowed it
The systemic condition or lack of guardrails that made the failure possible.

## Fix
Describe the implemented solution at the architectural and code level.

## Verification
Document how the fix was proven (real commands, unit tests, reproducible outputs).

## Prevention rule
The exact invariant that future implementations and agents must preserve.

## Reusable lesson
Where else this lesson applies across other projects, stacks, or domains.

## Related code
File paths, functions, hooks, or configurations involved.

## Related tests
Regression tests, test commands, or verification scripts protecting this invariant.

## Status
One of: Resolved | Partially mitigated | Unresolved | Superseded.
```

---

### Step 4: Update `Failure-lessons/lessons-index.md`

Maintain a central registry and index table in `Failure-lessons/lessons-index.md`:

```markdown
# Failure Lessons Registry & Invariant Index

## Registry Table

| Lesson | Failure Class | Prevention Rule | System | Status | Document |
| :--- | :--- | :--- | :--- | :--- | :--- |
| [Name] | [Class] | [Brief Rule] | [Component] | Resolved | [Link](./file.md) |

## Rules We Now Enforce
1. **[Invariant Name]:** [Summary rule]. Details in [`./file.md`](./file.md).
```

---

### Step 5: Update `AGENTS.md` with Brief Invariant Rules

To ensure active agents in future sessions follow the learned rule without exceeding the context budget, add a concise 1-2 sentence brief to `AGENTS.md` pointing to the full dossier:

```markdown
N. **[The Descriptive Invariant Name]:** [Concise 1-2 sentence actionable mandate stating what is required and what is prohibited]. Details in `Failure-lessons/<topic-name>.md`.
```

> [!IMPORTANT]
> **Placement Discipline:** Place high-priority operational rules within the top 2,000 bytes of `AGENTS.md` or `GEMINI.md` to remain completely immune to silent truncation caps.

---

### Step 6: 3-Step Regression Falsifiability Verification

Every high-impact failure lesson must link to an automated regression test verified via the 3-step falsifiability test:

$$\text{Fixed Code} \to \text{PASS} \quad \Big| \quad \text{Revert Fix} \to \text{FAIL} \quad \Big| \quad \text{Restore Fix} \to \text{PASS}$$

If a regression test continues to pass when the defect is reintroduced, it is a **Mandela Oracle** and provides false confidence.

---

## Automated Execution Script

Run the automated helper script to extract session learnings, audit transcripts, and generate dossiers:

```bash
python3 /Users/mamdouhaboammar/plugins/gate0-preflight/skills/session-learnings/scripts/extract_session_learnings.py --scan
```

---

## Deliverables Checklist

When executing this workflow, the agent must output:
1. **List of Identified Problems & Root Causes** (with Confirmed/Indicated status).
2. **Created / Updated Dossiers** in `Failure-lessons/*.md`.
3. **Updated Registry** in `Failure-lessons/lessons-index.md`.
4. **Appended Brief Rules** in `AGENTS.md`.
5. **Falsifiable Regression Evidence** (commands & test outputs).
