# Project success charter

**Status:** incomplete — policy review required
**Last reviewed:** not yet

## Overall goal

- Outcome: Operate WhatsApp Agent through one authorized runtime per canonical session with durable, scoped capabilities and safe extension workflows
- Primary beneficiaries: Account owners and operators, Authorized sales, support and team agents, Developers and integrators
- Why it matters: Concurrent cockpit, CLI and MCP usage must observe authoritative state without competing sockets, permission drift or duplicate sends.
- Time horizon: Incremental G00-G34 delivery; no calendar or live release commitment

## Success metrics

| KPI | Why it matters | Baseline | Target / threshold | Evidence source | Review cadence |
| --- | --- | --- | --- | --- | --- |
| Concurrent session owners | Prevent session conflicts | Cross-process exclusion not yet demonstrated | Zero simultaneous owners for the same canonical session in synthetic contention tests | Real subprocess integration tests; no live WhatsApp session | Each ownership change |
| Unauthorized effects and duplicate dispatch | Protect account isolation and delivery correctness | Existing focused send and MCP tests pass; full cross-surface proof pending | Zero unauthorized effects or duplicate dispatch in deterministic acceptance tests | Negative authorization, retry and recovery tests | Each affected PR |
| MCP discovery footprint | Expose relevant capabilities without unnecessary schemas | 114 standalone tools / 44889 JSON bytes; 59 read-only / 20913 bytes; 115 with funnel / 45522 bytes | Measured scoped reduction without task-completion regression; no fabricated percentage | Versioned SDK tools/list and task benchmarks | Discovery changes |

## Project acceptance criteria

- [x] One owner and concurrent cockpit/CLI/MCP access without a fallback socket
- [x] Authorized tools, durable send intents, recovery and observable state
- [x] Complete goal-specific acceptance tests and reviewable PRs; owner controls merge and deployment

## Value rubric

- `critical`: required for project acceptance, safety, or a binding deadline.
- `high`: materially moves a priority KPI or unlocks critical/high-value work.
- `medium`: useful measurable contribution with limited leverage.
- `low`: weak, speculative, cosmetic, or currently unmeasured contribution.

When KPIs conflict, prefer: Security, data integrity, compatibility and observable correctness before convenience or speed

## Constraints and non-goals

### Constraints

- Bun, repository instructions, isolated worktrees, TDD, atomic commits and per-goal PRs
- Reuse existing /mcp route, ledgers, registries and persistence where suitable; no duplicate infrastructure
- No live send, production mutation, merge or deployment without explicit authority
- Charter checkboxes record defined acceptance criteria; implementation and validation remain pending until goal-specific evidence is verified.

### Non-goals

- Framework rewrite, global UI redesign, forced PostgreSQL cutover or multi-host HA
- Unconsented outreach, anti-ban guarantees, arbitrary tool proxy or unauthenticated remote MCP

### Unacceptable tradeoffs

- Overwriting current local Fable Patch/UI changes
- Weakening tests, auth, tenant isolation or existing public contracts without reviewed authorization
- Claiming production readiness or measured benefits without evidence

## Assumptions and open questions

- None recorded at initialization; add evidence-backed changes with history.

## Operating policy

- `[policy:backend]` **Canonical goal backend**: github_issues (customized from a ZzzOps default)
- `[policy:git_review_release]` **Git, review, and release**: Follow repository rules; otherwise keep one branch and PR per source-changing goal, continue descendants from each exact verified predecessor checkpoint, collect human PR approval at true queue exhaustion, and integrate in dependency order. Policy review remains required before execution; required checks, human merge approval, and release authority are never bypassed. (adopted from the recorded ZzzOps default)
- `[policy:execution_continuation]` **Execution and work continuation**: Continue across actionable goals under reviewed dependency and resource policy, and incorporate newly captured goals at the next safe checkpoint. (adopted from the recorded ZzzOps default)
- `[policy:verification_testing]` **Verification and testing**: Require artifact-appropriate observable evidence in small chunks; documentation and test cases need no recursive tests, while product behavior and reusable test infrastructure require direct verification. (adopted from the recorded ZzzOps default)
- `[policy:code_quality]` **Code-quality and refactoring boundaries**: Preserve behavior unless a goal explicitly authorizes a behavior change. (adopted from the recorded ZzzOps default)
- `[policy:dependencies_tooling]` **Dependencies, tooling, and generated artifacts**: Use project-native tooling; do not hand-edit generated or dependency-owned files. (customized from a ZzzOps default)
- `[policy:security_privacy_compliance]` **Security, privacy, secrets, and compliance**: Repository policy may tighten but never weaken ZzzOps safety and authority boundaries. (adopted from the recorded ZzzOps default)
- `[policy:documentation_style]` **Documentation and style**: Follow evidenced repository documentation, style, and user-communication conventions. (adopted from the recorded ZzzOps default)
- `[policy:deployment_resources]` **Deployment, environment, and resources**: Do not deploy without authority; choose bounded parallelism from the deterministic tracked-file repository size. (adopted from the recorded ZzzOps default)
- `[policy:engineering_rigor]` **Engineering rigor**: structured (adopted from the recorded ZzzOps default)
- `[policy:workflow_adherence]` **ZzzOps workflow adherence**: tracked (adopted from the recorded ZzzOps default)
- `[policy:automated_design]` **Automated design authority**: enabled (adopted from the recorded ZzzOps default)
- `[policy:autonomy_approval_parallelism]` **Autonomy, approvals, and parallelism**: Interview adaptively during goal capture; execute unattended by persisting consequential questions as durable blockers; refill valuable bounded work; use up to three worktree workers below 100 MiB (104,857,600 bytes) and read-only workers otherwise. (customized from a ZzzOps default)

Detailed rationale and review history: [PROJECT_AUDIT.md](PROJECT_AUDIT.md). Canonical policy state: [POLICY.json](POLICY.json).
