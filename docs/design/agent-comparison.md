# Agent Comparison

**Status**: Implemented (experimental)

**Date**: 2026-07-20

## Problem

Strands Evals has the primitives needed to evaluate an agent: a `Case` describes
the scenario, an `Experiment` runs a task, evaluators score the result, and an
`EvaluationReport` records the outcome. Comparing two agent configurations is
possible, but the developer has to assemble the comparison themselves.

For example, consider two otherwise identical Strands agents where one executes
tool calls sequentially and the other concurrently. A fair comparison needs to:

- send both agents the same turns;
- enforce the same output contract;
- evaluate both with the same criteria and judge configuration;
- preserve each agent's output, trajectory, timing, and token usage; and
- calculate useful deltas without manually joining flat report rows.

The current primitives model one task across cases, not several named agents
against one case. This proposal fills that narrow orchestration gap.

## Goals and Non-Goals

**Goals:**

- Make comparing a small set of Strands agents feel like writing one test.
- Keep agents, tools, cases, schemas, and evaluators as ordinary Strands
  objects.
- Apply identical inputs, output validation, and evaluation criteria.
- Support paired, independent trials so stochastic behavior is summarized as a
  distribution rather than inferred from one run.
- Return a typed, agent-centric result with baseline deltas.
- Build on `Experiment` and `EvaluationReport` rather than creating a parallel
  evaluation system.

**Non-goals:**

- A new API for defining agents, tools, scenarios, or metrics.
- Perfect reproducibility from model-backed agents or judges.
- Large-scale benchmark orchestration or claims of statistical significance.
- Automatically declaring a winner across unrelated evaluation criteria.

## Proposal

Add a `ComparisonExperiment` for evaluating one `Case` against named Strands
agents. The developer constructs everything else normally.

```ts
import { Agent } from '@strands-agents/sdk'
import { Case, ComparisonExperiment } from '@strands-agents/evals'
import { OutputEvaluator, ToolCalled } from '@strands-agents/evals/evaluators'
import { z } from 'zod'

const tools = [weatherTool, flightsTool, hotelsTool]

const common = {
  model,
  tools,
  systemPrompt: `
    You are a travel planner. Gather weather, flight, and hotel information
    before recommending a trip.
  `,
}

const sequential = () =>
  new Agent({
    ...common,
    toolExecutor: 'sequential',
  })

const concurrent = () =>
  new Agent({
    ...common,
    toolExecutor: 'concurrent',
  })

const Plan = z.object({
  recommendation: z.string(),
  weather: z.string(),
  flight: z.string(),
  hotel: z.string(),
})

const comparison = new ComparisonExperiment({
  case: new Case({
    name: 'travel-planning',
    input: [
      'I prefer nonstop flights and downtown hotels. Remember that.',
      'Plan a trip to Seattle using weather, flight, and hotel information.',
    ],
  }),
  agents: { sequential, concurrent },
  baseline: 'sequential',
  trials: 10,
  outputSchema: Plan,
  evaluators: [
    new OutputEvaluator({
      model: judgeModel,
      rubric: 'Score correctness, completeness, and use of the stated preferences.',
    }),
    new ToolCalled({ toolName: 'get_weather' }),
    new ToolCalled({ toolName: 'get_flights' }),
    new ToolCalled({ toolName: 'get_hotels' }),
  ],
})

const report = await comparison.run()

report.agents.concurrent.runs[0].output
report.agents.concurrent.scores.OutputEvaluator.mean
report.agents.concurrent.metrics.totalDurationMs.p95
report.agents.concurrent.metrics.totalTokens.mean
report.deltas.concurrent
```

The factories above construct standard SDK agents and ensure that every trial
starts with fresh conversation state. A comparison with one trial may also
accept agent instances directly. The tools are standard SDK objects, while the
`Case` and evaluators are existing Evals objects. `ComparisonExperiment` only
owns repeated invocation, normalization, aggregation, and comparison.

For the initial API, a string input is one turn and a string array is an ordered
multi-turn conversation. Each agent receives the turns in the same order, and
the structured-output schema is applied only to the final turn.

## Validation and Judging

Structured output and evaluation answer different questions.

**Structured output is a hard contract.** On the final turn, the comparison
passes `outputSchema` to `agent.invoke` as `structuredOutputSchema`. The Strands
SDK validates the model response and can retry malformed output. The comparison
parses `result.structuredOutput` with the same Zod schema before exposing it as
the inferred TypeScript type. If validation fails, that agent run is an error;
it is not presented as a valid output with a low judge score.

**Evaluators judge behavior and quality.** Every successful agent run is
normalized into the same `EvaluationData` and passed through the configured
evaluators. Deterministic evaluators check facts such as exact output or whether
a tool was called. `OutputEvaluator` applies the same rubric and pinned judge
model to each output. Trajectory- and session-level evaluators can inspect the
captured execution when the question depends on tool use or multi-turn goal
completion.

Executor behavior should be measured from traces, not inferred by an LLM. In
the sequential-versus-concurrent example, the report can show tool-call
overlap, duration, and token usage alongside evaluator scores. Duration alone
is not proof of concurrency: the model must first emit multiple tool calls in
the same assistant turn before the executor has work it can parallelize.

## How It Works

`ComparisonExperiment` is a thin composition over the existing evaluation
pipeline:

1. Clone the case once per named agent and assign each run a fresh session ID.
2. Repeat the comparison for `trials` paired trials, constructing fresh agents
   and invoking each with the same turn sequence.
3. Capture the final output, Strands metrics, and an Evals-compatible session
   trajectory.
4. Normalize each run into `TaskOutput` and evaluate it through `Experiment`.
5. Pivot the flat `EvaluationReport` into raw runs and summaries keyed by agent.
6. Summarize scores and measurements with count, mean, median, p95, minimum,
   maximum, and standard deviation, plus pass and error rates where applicable.
7. Calculate paired score, duration, and token deltas from the baseline for each
   trial, then summarize those deltas.

The returned report retains the underlying `EvaluationReport` for existing
serialization and display workflows. Its agent-facing view is typed from the
agent keys and Zod output schema:

```ts
report.agents.concurrent.runs[0].output // z.output<typeof Plan>
report.agents.concurrent.scores.OutputEvaluator.mean
report.agents.concurrent.scores.OutputEvaluator.passRate
report.agents.concurrent.metrics.totalDurationMs.p95
report.agents.concurrent.metrics.totalTokens.mean

report.deltas.concurrent.scores.OutputEvaluator.mean
report.deltas.concurrent.metrics.totalDurationMs.mean
report.deltas.concurrent.metrics.totalTokens.mean
```

An invocation failure, schema failure, and evaluator failure remain distinct so
a developer can tell whether the agent failed to run, violated its contract, or
received a poor evaluation.

## Tradeoffs and Open Questions

Accepting normal agent instances keeps a single trial small, but agents retain
conversation state. Multiple trials therefore require zero-argument functions
that construct normal agents. This is a small amount of JavaScript ceremony in
exchange for independent runs and avoids introducing an agent configuration or
builder abstraction.

A string array is a convenient multi-turn shorthand, but standard Strands
messages may be a better long-term representation if the input needs assistant
messages, multimodal content, or tool results. This should be settled before the
API is implemented.

Model-backed output and judging remain probabilistic. Pinned model versions,
temperature zero, fresh agent state, and cached outputs improve repeatability,
but the report should describe these runs as comparisons rather than
deterministic proofs.

The feature should initially live under an experimental export because it adds
a TypeScript-specific abstraction to a repository otherwise maintained as a
faithful Python port.

## Implementation

The feature is available from both the root package and the experimental
subpath:

```ts
import { ComparisonExperiment, ComparisonReport } from '@strands-agents/evals'
// or: '@strands-agents/evals/experimental/comparison'
```

Runs are sequential by default. Set `concurrency` in the constructor or pass it
to `run({ concurrency })` when throughput matters more than uncontended latency.
Trials rotate agent order to balance first-run effects.

Each successful run retains:

- the typed structured output and ordinary evaluator results;
- raw SDK local trace trees;
- an Evals `Session` with one trace per conversation turn;
- SDK token, model, cycle, and per-tool aggregates; and
- tool intervals, wall-clock time, overlap, peak concurrency, and trace
  coverage.

Local SDK agents are instrumented through tool lifecycle hooks so concurrent
calls are paired by tool-use ID. For other invokable agents, the implementation
falls back to complete intervals in `AgentResult.traces`. Incomplete intervals
are retained but excluded from overlap and concurrency calculations; the
`toolTraceCoverage` field makes that omission visible.

`ComparisonReport.toFile()` writes raw runs and the underlying
`EvaluationReport` using snake_case JSON. Agent summaries and paired deltas are
derived from the raw runs after loading, so persisted aggregates cannot become
stale.
