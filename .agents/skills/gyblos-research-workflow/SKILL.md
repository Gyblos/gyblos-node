---
name: gyblos-research-workflow
description: Design and assess Gyblos experiments, performance comparisons and model evaluations. Use when a result will guide a technical decision or support a research claim.
---

# Gyblos research workflow

Start with [Task completion and evidence](../../../AGENTS.md#task-completion-and-evidence) and the repository's safety rules.

## Frame the decision

Write down what would change if the candidate wins, loses or produces an inconclusive result. Find the closest existing comparison. Identify the uncertainty a new run would resolve.

Before measuring, record the revision, baseline, candidate, primary metric and denominator, acceptable tradeoffs, rejection criteria and stopping condition. Keep any later change to those criteria visible and report the original comparison separately.

## Make the comparison credible

- For performance work, check that both implementations run their intended paths. Compare outputs before interpreting timings. Match inputs, resources and timing boundaries. Alternate run order and report paired differences and variability.
- For model evaluations, identify what can leak across splits, such as a source, session or family. Reserve evaluation groups before tuning. Count independent groups separately from repeated draws. Include benign changes and known failures alongside positive controls.
- Distinguish input origin from execution environment. A native run on synthetic inputs can establish parity for those inputs. A replay can estimate a policy's behavior on recorded cases. Neither establishes production performance on new traffic.

## Close the experiment

Record the decision, aggregate results, regressions, worst affected group, uncertainty and reproduction steps in the appropriate existing report. Include versions, seeds and resource limits where relevant. Respect the [privacy rules](../../../AGENTS.md#safety-and-privacy) when describing inputs.

If a control failed, identify which conclusions it invalidates. If a result is inconclusive, name the smallest additional observation that could change the decision. A recommendation to adopt a change still goes through the [contributor workflow](../gyblos-contributor-workflow/SKILL.md).
