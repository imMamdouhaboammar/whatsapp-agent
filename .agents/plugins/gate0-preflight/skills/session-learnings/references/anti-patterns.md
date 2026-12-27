# Learning & Failure Lessons Anti-Patterns

Avoid these common traps when extracting learnings from sessions:

### 1. The Ticket-Number Fallacy
- **Anti-Pattern:** Naming lessons after Jira issues, PR numbers, or days of the week (`Bug #143`, `Fix from PR #92`, `Tuesday Issue`).
- **Correction:** Organize strictly by stable, descriptive failure classes (`Non-atomic resource publication`, `Passive Hook Timing & Silent Rule Truncation Amnesia`).

### 2. Superficial Symptom Patching
- **Anti-Pattern:** Recording a one-line fix without identifying why the architecture allowed it (`"We added an if-statement"`).
- **Correction:** Trace the system flaw back to the earliest responsible boundary and explain why the gap existed.

### 3. Non-Falsifiable Regression Tests (Mandela Tests)
- **Anti-Pattern:** Writing tests that pass even when the bug is reintroduced or the fix is reverted.
- **Correction:** Enforce the 3-step falsifiability test: Fixed -> PASS, Reverted -> FAIL, Restored -> PASS.

### 4. Speculation Masquerading as Fact
- **Anti-Pattern:** Stating an unverified guess as a confirmed root cause.
- **Correction:** Label root causes honestly as `Confirmed`, `Strongly indicated`, `Open hypothesis`, or `Unknown`.

### 5. Sanitizing History
- **Anti-Pattern:** Deleting or hiding abandoned approaches or initial failures.
- **Correction:** Failed approaches often contain the most critical architectural lessons. Document what was tried and why it failed.

### 6. Rule Flooding & Context Bloat
- **Anti-Pattern:** Dumping multi-page essays into `AGENTS.md`, blowing through model context limits.
- **Correction:** Enforce the **Dual-Tier Deliverable**: 1-2 sentence actionable invariant in `AGENTS.md` pointing to the full dossier in `Failure-lessons/`.
