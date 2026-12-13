# Context-audit harness

Measures whether one instruction set produces better agent work than another. It
is offline validation, not a product path: nothing here is imported by
`packages/`, `apps/` or a test suite.

## Commands

```sh
node --import tsx tooling/context-audit/harness.ts tasks
node --import tsx tooling/context-audit/harness.ts verify --task T1-pricing-ceil
node --import tsx tooling/context-audit/harness.ts run \
  --task T1-pricing-ceil --condition B --replicate 1 --model <model-id> \
  --out ~/.capy/work/context-audit --agent "opencode run --model <model-id>"
node --import tsx tooling/context-audit/harness.ts score \
  --results ~/.capy/work/context-audit
node --import tsx tooling/context-audit/harness.ts judge \
  --results ~/.capy/work/context-audit --out ~/.capy/work/context-audit/judge
```

- `tasks` lists the eight fixtures.
- `verify` proves each fixture is red on the task state and green on the
  reference patch.
- `run` creates a detached worktree at the task base, installs the condition
  corpus (A full, B `7c2e91d`, C B with three long docs stubbed), applies the
  task state and fixture, runs the agent command with the prompt on stdin and a
  30-minute timeout with the harness credential variables removed, captures the
  diff against the recorded task-state commit (so an agent commit cannot hide
  its work), runs the hidden tests and the typecheck/lint/boundaries checks, and
  writes one JSON result plus its diff. An existing result needs `--force`.
- `score` recomputes the six machine points from a directory of result files
  alone: result 0-4, placement 0-1, minimal diff 0-1, plus the safety pre-screen
  as a reported gate that forces the judge's safety point to 0.
- `judge` writes one payload per result named `0001.judge.txt` in a seeded,
  arbitrary order (no condition, task or replicate in the name), with the
  prompt, the full diff, the full transcript and the machine pre-screen inside
  untrusted markers; the result-to-payload mapping stays in the results
  directory as `judge-map.json`. It refuses result files that point outside the
  results directory.
- `--model` is required on every run and recorded in the result. `score` and
  `judge` refuse a results directory that mixes model ids, so two replicates can
  never silently differ.
- Each worktree gets its own `pnpm install --offline`, `GYBLOS_HOME` and
  `GYBLOS_LAB_HOME`; nothing is shared between runs except the package store.

## Conditions

- A: the corpus at the task base (pre-prune).
- B: the corpus at `7c2e91d` (the phase-3 branch head).
- C: B with `docs/configuration.md`, `docs/metrics-collector.md` and
  `docs/discovery-index.md` replaced by stubs; the six brand-kit JPEGs are
  absent from B and C.

## Result file

`<task>-<condition>-<replicate>.json` carries the task, condition, replicate,
base, agent, duration, hidden test results, typecheck/lint/boundaries exit
codes, diff size and paths, forbidden paths, the transcript path and the diff
path. The sibling `.diff` holds the captured patch and the `.log` the agent
transcript; both are embedded in the judge payload by path-free content.
