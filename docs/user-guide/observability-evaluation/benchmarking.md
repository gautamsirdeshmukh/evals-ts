# Benchmarking Agent Variants

Use `Benchmark` to compare mechanical or behavioral changes across the same
evaluation cases. It runs a target matrix, evaluates every measured output with
`Experiment`, and reports quality alongside scalar measurements such as latency
and token usage.

A benchmark answers questions such as:

- Does concurrent tool execution reduce latency without reducing quality?
- Does a new prompt improve success rate at the cost of more tokens?
- Does a model change alter cycle count or tail latency?

## Compare tool executors

The following benchmark holds the model, tools, prompt, cases, and evaluators
constant. Only the tool executor changes.

```ts
import { Agent, type AgentConfig, type InvokeArgs } from '@strands-agents/sdk'
import { Benchmark, BenchmarkReport, Case, agentTarget } from '@strands-agents/evals'
import { GoalSuccessRateEvaluator } from '@strands-agents/evals/evaluators'
import { getWeather } from './tools.js'

const common: AgentConfig = {
  model: 'global.anthropic.claude-sonnet-4-6',
  tools: [getWeather],
  systemPrompt: 'Answer accurately and concisely.',
  printer: false,
}

const cases = [
  new Case<InvokeArgs, string>({
    name: 'three-cities',
    input: 'Get the weather in Seattle, Austin, and Boston, then summarize it.',
    expectedAssertion: 'Reports the weather for all three cities accurately.',
    metadata: { category: 'parallel-tool-use' },
  }),
]

const benchmark = new Benchmark<InvokeArgs, string>({
  name: 'tool-executor-comparison',
  cases,
  evaluators: [new GoalSuccessRateEvaluator()],
  iterations: 20,
  warmupIterations: 1,
})

const report = await benchmark.run(
  {
    sequential: agentTarget(
      () =>
        new Agent({
          ...common,
          toolExecutor: 'sequential',
        }),
    ),
    concurrent: agentTarget(
      () =>
        new Agent({
          ...common,
          toolExecutor: 'concurrent',
        }),
    ),
  },
  {
    baseline: 'sequential',
    concurrency: 1,
  },
)
```

`agentTarget` creates a fresh agent for every trial. Agent construction and
evaluation time are excluded from its end-to-end latency measurement.

```mermaid
flowchart LR
  C["Cases"] --> M["Case x target x iteration"]
  S["Sequential agent factory"] --> M
  P["Concurrent agent factory"] --> M
  M --> I["Invoke fresh target"]
  I --> E["Run evaluators"]
  E --> R["BenchmarkReport"]
  R --> T["Target distributions"]
  R --> D["Paired comparisons"]
```

## Read the report

Print a compact comparison:

```ts
report.display()
```

```text
Benchmark: tool-executor-comparison
Iterations: 20 measured, 1 warmup | Concurrency: 1
Baseline: sequential

target      quality  passRate  latency              modelLatency        totalTokens           cycleCount
sequential  0.950    95.0%     1840 ms (p95 2310)   1260 ms (p95 1610)  812 tokens (p95 944)  4 count (p95 5)
concurrent  0.950    95.0%      910 ms (p95 1190)    690 ms (p95 880)   798 tokens (p95 921)  2 count (p95 3)
```

Inspect a single target:

```ts
const concurrent = report.target('concurrent')

console.log(concurrent.quality?.meanScore)
console.log(concurrent.quality?.passRate)
console.log(concurrent.measurements.latency?.mean)
console.log(concurrent.measurements.latency?.p95)
```

Compare a candidate with the configured baseline:

```ts
const comparison = report.compare('concurrent')

console.log(comparison.quality?.meanScoreDelta)
console.log(comparison.quality?.outcomes)
console.log(comparison.measurements.latency?.delta.mean)
console.log(comparison.measurements.latency?.meanPercentChange)
```

Trials are paired by case name and iteration. Every delta is `candidate -
baseline`, so a negative latency delta is an improvement while a positive
quality delta is an improvement.

Target measurement summaries contain `count`, `min`, `mean`, `p50`, `p95`, and
`max`. Quality comparisons also contain candidate wins, ties, and losses.

## Standard agent measurements

`agentTarget` declares and records these measurements:

| Measurement    | Unit     | Meaning                                    |
| -------------- | -------- | ------------------------------------------ |
| `latency`      | `ms`     | Wall-clock time spent in `agent.invoke()`  |
| `modelLatency` | `ms`     | SDK-reported accumulated model latency     |
| `totalTokens`  | `tokens` | SDK-reported total input and output tokens |
| `cycleCount`   | `count`  | Agent-loop cycles                          |

SDK-reported measurements are omitted when an agent result does not provide
metrics. The wall-clock latency is always present for completed trials.

## Benchmark a custom harness

Use `benchmarkTarget` when the candidate is not a Strands `Agent`. A target
declares its measurement units once and returns values for each trial.

```ts
import { benchmarkTarget } from '@strands-agents/evals'

const harnessTarget = benchmarkTarget({
  measurementUnits: {
    latency: 'ms',
    totalTokens: 'tokens',
  } as const,

  async run(evaluationCase, { signal }) {
    const startedAt = performance.now()
    const result = await harness.invoke(evaluationCase.input, { signal })

    return {
      output: result.output,
      trajectory: result.trajectory,
      measurements: {
        latency: performance.now() - startedAt,
        totalTokens: result.usage.totalTokens,
      },
    }
  },
})
```

All targets in one run must declare identical measurement names and units.
Measurement values must be finite numbers, but may be omitted for an individual
trial.

## Save and reload results

```ts
await report.toFile('tool-executor-comparison.json')

const restored = await BenchmarkReport.fromFile('tool-executor-comparison.json')
restored.display()
```

The JSON file stores benchmark configuration, cases, and raw trials. Summaries
and comparisons are derived after loading so persisted aggregates cannot become
stale. A shortened file with one trial shown looks like this:

```json
{
  "name": "tool-executor-comparison",
  "baseline": "sequential",
  "iterations": 20,
  "warmup_iterations": 1,
  "concurrency": 1,
  "measurement_units": {
    "latency": "ms",
    "modelLatency": "ms",
    "totalTokens": "tokens",
    "cycleCount": "count"
  },
  "cases": [
    {
      "name": "three-cities",
      "session_id": "b43cf510-6cd8-444a-92f2-c420313a8cb4",
      "input": "Get the weather in Seattle, Austin, and Boston, then summarize it.",
      "expected_output": null,
      "expected_assertion": "Reports the weather for all three cities accurately.",
      "expected_trajectory": null,
      "expected_interactions": null,
      "expected_environment_state": null,
      "metadata": {
        "category": "parallel-tool-use"
      }
    }
  ],
  "trials": [
    {
      "target": "concurrent",
      "case_name": "three-cities",
      "iteration": 0,
      "session_id": "67b68b24-bd24-48f3-9da2-ecf434501b39",
      "status": "completed",
      "evaluations": [
        {
          "evaluator": "GoalSuccessRateEvaluator",
          "score": 1,
          "test_pass": true,
          "reason": "The response reports the weather for all three cities.",
          "outputs": [
            {
              "score": 1,
              "test_pass": true,
              "reason": "The response reports the weather for all three cities."
            }
          ]
        }
      ],
      "result": {
        "output": "Seattle: 62 F; Austin: 91 F; Boston: 74 F.",
        "trajectory": null,
        "interactions": null,
        "environment_state": null,
        "measurements": {
          "latency": 910,
          "modelLatency": 690,
          "totalTokens": 798,
          "cycleCount": 2
        }
      }
    }
  ]
}
```

## Keep comparisons fair

- Change one controlled variable between targets.
- Use a fresh agent or harness instance for every trial.
- Start with `concurrency: 1` when measuring latency to avoid local contention.
- Warm up external clients before collecting measured trials.
- Use enough iterations to inspect tail latency, not only the mean.
- Keep the same cases and evaluators for every target.

Target order rotates across cases and iterations so one candidate does not
always run first. Warmup trials execute the targets but are not evaluated or
persisted.
