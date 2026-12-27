# Issue worker brief (fill every `<…>`; send nothing else)

You are fixing **one** GitHub issue in `<owner>/<repo>`, issue **#<N>: <title>**.

## What you own
- Work only in your own worktree or branch: `fix/<N>-<slug>`, based on the latest `origin/main` (`<main_sha>`).
- Files you may change: `<paths/globs>`. If the fix needs any other file, **stop and report**; don't edit it.
- Things you must not do: merge, edit `main`, touch other branches, change lockfiles or `package.json`
  (unless your files include them), or modify the human's main checkout.

## Definition of done
1. Read `AGENTS.md`. Its rules override your habits (bun only, file-size limits, failure lessons).
2. **RED**: write a test that encodes the issue's expected behavior. Run it and copy in the failing output.
   It must fail because the behavior is missing, not because of a typo or import error.
3. **GREEN**: make the smallest change that passes the test. Don't add options, refactors, or "while I'm here"
   edits.
4. Look up library behavior with context7 (`resolve-library-id` → `query-docs`), not from memory.
5. Run `/test-guard` on your test diff and fix any violation of rules 1, 2, or 8.
6. Run the full suite on all cores, plus build and lint: `TEST_CONCURRENCY=<cores> bun run test:all && (cd ui && bun run build) && bun run lint && bun run check:file-size`.
   If anything is red, including failures you didn't cause, name it in your report.
7. Run `anti_slop_diff_guard` on your diff, read the whole diff yourself, then open a PR:
   - title: a conventional commit, e.g. `fix(<scope>): <behavior> (#<N>)`
   - body: `Closes #<N>`, the root cause in 1–3 sentences, the RED output, the GREEN output, and the test command
     you ran.

## Stop and report (don't guess) if
- the expected behavior is ambiguous or needs a product decision
- the fix needs files you don't own, or secrets or credentials
- the same failure is still there after 3 attempts
- you get any 401/403

## Report back (this exact shape)
```
issue: #<N>
status: pr_opened | blocked
pr: <url or none>
head_sha: <sha>
files_changed: <list>
red_evidence: <failing test name + 1-line failure>
green_evidence: <suite summary line: pass/fail counts>
unrelated_failures: <none | names>
blocker: <none | one concrete question for the human>
```
