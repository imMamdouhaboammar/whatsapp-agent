---
name: pytest-xdist
description: >-
  Universal multi-core parallel test runner and initializer for Python projects. Configures pyproject.toml
  or pytest.ini with -n auto --dist=loadscope, provisions pytest-xdist into virtual environments, and guarantees
  test isolation across workers.
  Trigger on: /pytest-xdist, /xdist, /py-xdist, "تسريع بايثون", "توزيع الاختبارات", "pytest parallel",
  "init pytest-xdist", "run pytest parallel", "py-xdist-init".
---

# Universal Pytest-Xdist Parallel Testing (`pytest-xdist`)

Multi-core parallel test execution and project initialization protocol for all Python repositories. Accelerates test suite execution by distributing test batches across all available CPU cores using `pytest-xdist`.

---

## Performance Rationale

$$\text{Serial Execution } (T_1) \quad \xrightarrow{\text{10 Workers (arm64)}} \quad T_{\text{parallel}} \approx \frac{T_1}{N} + \mathcal{O}(\text{ipc latency}) \quad (5\times \text{ to } 9\times \text{ Speedup})$$

1. **Hardware Saturation**: Fully engages all local physical and performance cores (e.g., 10 cores on Apple Silicon) instead of idling at single-thread capacity.
2. **Deterministic Isolation**: Employs `--dist=loadscope` by default so all tests within a given module or test class execute sequentially on the same worker, preventing shared-fixture collisions and database state race conditions.
3. **Zero Fragility**: Does **not** inject unconditional `PYTEST_ADDOPTS` into the global shell profile (which causes immediate crashes in third-party environments missing `xdist`). Instead, initializes projects explicitly or invokes parallel runs via dedicated CLI tools and aliases.

---

## Universal CLI Commands

### 1. Initialize Single Project
Configures `pyproject.toml` or `pytest.ini` with `addopts = "-n auto --dist=loadscope"` and installs `pytest-xdist` into the detected local `.venv` (using `uv pip` or standard `pip`):

```bash
init-pytest-xdist /path/to/project
# Or using the shorter symlink:
py-xdist-init /path/to/project
```

### 2. Bulk Initialize Entire Workspace Tree
Recursively scans any directory, finds all Python projects (`pyproject.toml`, `pytest.ini`, `setup.py`), and initializes them in batch:

```bash
init-pytest-xdist --scan ~/Projects
```

### 3. Quick Run via Shell Alias
Execute any test suite directly across all CPU cores without altering repository configuration:

```bash
pyx
# Equivalent to:
pytest -n auto --dist=loadscope
```

---

## Configuration Reference

### `pyproject.toml` (Standard Packaging)
```toml
[tool.pytest.ini_options]
addopts = "-n auto --dist=loadscope"
testpaths = ["tests"]
```

### `pytest.ini` (Legacy or Lightweight Config)
```ini
[pytest]
addopts = -n auto --dist=loadscope
testpaths = tests
python_files = test_*.py *_test.py
python_classes = Test* *Tests
python_functions = test_*
```

---

## Distribution Strategies

| Flag | Strategy | Recommended Use Case |
| :--- | :--- | :--- |
| `--dist=loadscope` *(Default)* | Groups tests by module/class to 1 worker | Protects module-level fixtures, DB transactions, and shared state |
| `--dist=loadfile` | Groups tests strictly by file | Best when files have expensive module-level setup/teardown |
| `--dist=load` | Round-robin test distribution | Pure stateless unit tests with zero shared dependencies |
| `--dist=worksteal` | Dynamic load rebalancing | Highly uneven test runtimes (e.g., heavy integration tests mixed with unit tests) |

---

## Architectural Invariants

1. **The Global Shell Guard**: Never run `export PYTEST_ADDOPTS="-n auto"` in global shell RC files. Third-party virtual environments lacking `pytest-xdist` will instantly fail with `unrecognized arguments: -n`.
2. **The Loadscope Mandate**: Always default to `--dist=loadscope` rather than bare `--dist=load` to eliminate flaky test runs caused by concurrent fixture mutations.
3. **The UV Acceleration Invariant**: Use `uv tool` or `uv pip` for virtualenv provisioning whenever `uv` is available for sub-second, lock-free package installation.
