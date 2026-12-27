# The 14-Section Canonical Failure-Lesson Schema

Every failure lesson documented in `Failure-lessons/` must adhere to these 14 sections without omission:

1. **Context:** Where and when the problem appeared (repository, environment, tools, architectural boundaries).
2. **What happened:** Factual, non-speculative narrative of the failure event.
3. **Observable symptom:** The tangible error message, crash trace, terminal log, or user alert.
4. **Impact:** Why the failure matters (data corruption, silent bypass, broken build, security hole, token waste).
5. **Incorrect assumption:** The flawed belief held by the model, human developer, or architecture.
6. **Root cause:** Clearly labeled as `Confirmed`, `Strongly indicated`, `Open hypothesis`, or `Unknown`, followed by the exact technical mechanism.
7. **Why the architecture allowed it:** The systemic lack of checks, loose interfaces, or missing guardrails that permitted the bug to manifest.
8. **Fix:** The architectural and code-level resolution implemented.
9. **Verification:** Exact reproducible commands, automated tests, or terminal outputs proving the fix works.
10. **Prevention rule:** The permanent invariant that must be upheld in future changes.
11. **Reusable lesson:** How this learning generalizes to other languages, frameworks, or systems.
12. **Related code:** Stable symbols, file paths, or module boundaries involved.
13. **Related tests:** Automated regression tests protecting the invariant.
14. **Status:** `Resolved`, `Partially mitigated`, `Unresolved`, or `Superseded`.

---

# The 8-Section Summary Report

When delivering learning extraction results to the user, output these 8 concise sections:

1. **Learning Tools & Sources Inspected:** Transcripts, test logs, git diffs.
2. **Dossier Files Created/Updated:** Links to `Failure-lessons/*.md`.
3. **Registry Index Delta:** Updates to `Failure-lessons/lessons-index.md`.
4. **Core Lessons Extracted:** 1-2 sentence summary of each lesson.
5. **Rules We Now Enforce:** Concise invariant statements.
6. **Failure-to-Test Mappings:** How each failure is covered by a test.
7. **Unresolved Knowledge & Open Hypotheses:** Any gaps requiring further proof.
8. **AGENTS.md / GEMINI.md Updates:** The exact brief rules added.
