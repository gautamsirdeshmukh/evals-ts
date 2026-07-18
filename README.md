# Strands Evals for TypeScript

A TypeScript port of the Strands Evals SDK for evaluating AI agents and LLM
applications. It supports deterministic checks, model-based judges, trace
analysis, test generation, simulation, chaos testing, and adversarial
evaluation.

## Requirements

- Node.js 20 or newer
- An AWS environment configured for the default Bedrock-backed evaluators, or
  an explicit Strands `Model`

This package is strict ESM.

## Installation

```bash
npm install @strands-agents/evals @strands-agents/sdk
```

CloudWatch trace retrieval is optional:

```bash
npm install @aws-sdk/client-cloudwatch-logs
```

## Quick Start

Deterministic evaluators do not call a model:

```ts
import { Case, Experiment } from '@strands-agents/evals'
import { Equals } from '@strands-agents/evals/evaluators'

const experiment = new Experiment<string, string>({
  cases: [
    new Case({
      name: 'capital-france',
      input: 'What is the capital of France?',
      expectedOutput: 'Paris',
    }),
  ],
  evaluators: [new Equals()],
})

const report = await experiment.runEvaluations(async () => 'Paris')

report.display()
console.log(report.overallScore) // 1
```

Use `runEvaluationsAsync` to process cases concurrently:

```ts
const report = await experiment.runEvaluationsAsync(async (evaluationCase) => callApplication(evaluationCase.input), {
  maxWorkers: 8,
})
```

## Benchmarking Agent Variants

`Benchmark` runs the same cases and evaluators against named targets, then
derives quality and mechanical comparisons from paired trials:

```ts
import { Agent, type AgentConfig, type InvokeArgs } from '@strands-agents/sdk'
import { Benchmark, Case, agentTarget } from '@strands-agents/evals'
import { GoalSuccessRateEvaluator } from '@strands-agents/evals/evaluators'
import { getWeather } from './tools.js'

const common: AgentConfig = {
  model: 'global.anthropic.claude-sonnet-4-6',
  tools: [getWeather],
  printer: false,
}

const benchmark = new Benchmark<InvokeArgs, string>({
  name: 'tool-executor-comparison',
  cases: [
    new Case({
      name: 'three-cities',
      input: 'Get the weather in Seattle, Austin, and Boston.',
      expectedAssertion: 'Reports the weather for all three cities.',
    }),
  ],
  evaluators: [new GoalSuccessRateEvaluator()],
  iterations: 20,
  warmupIterations: 1,
})

const report = await benchmark.run(
  {
    sequential: agentTarget(() => new Agent({ ...common, toolExecutor: 'sequential' })),
    concurrent: agentTarget(() => new Agent({ ...common, toolExecutor: 'concurrent' })),
  },
  { baseline: 'sequential', concurrency: 1 },
)

report.display()
console.log(report.compare('concurrent').measurements.latency)
await report.toFile('tool-executor-comparison.json')
```

`agentTarget` records end-to-end latency, model latency, token usage, and cycle
count. Each trial gets a fresh agent, cloned case, and session ID. See the
[benchmarking guide](docs/user-guide/observability-evaluation/benchmarking.md)
for custom harness targets, report semantics, and the persisted JSON format.

## Evaluation Tasks

A task may return its output directly, or return a structured result containing
data for trajectory, interaction, or environment-state evaluators:

```ts
import type { TaskOutput } from '@strands-agents/evals/types'

const task = async (): Promise<TaskOutput<string>> => ({
  output: 'Request completed',
  trajectory: ['search', 'submit'],
  interactions: [
    {
      nodeName: 'support-agent',
      dependencies: [],
      messages: ['Resolved the request'],
    },
  ],
  environmentState: [{ name: 'ticket', state: { status: 'closed' } }],
})
```

Cases and reports can be saved as Python-compatible JSON:

```ts
await experiment.toFile('experiment.json')
const loaded = await Experiment.fromFile('experiment.json')

await report.toFile('report.json')
```

Use `LocalFileTaskResultStore` to cache expensive task execution by case name:

```ts
import { LocalFileTaskResultStore } from '@strands-agents/evals'

await experiment.runEvaluationsAsync(task, {
  maxWorkers: 4,
  evaluationDataStore: new LocalFileTaskResultStore('.eval-cache'),
})
```

## Evaluators

Deterministic evaluators include:

- `Equals`
- `Contains`
- `StartsWith`
- `ToolCalled`
- `StateEquals`

Model-based output and workflow evaluators include:

- `OutputEvaluator`
- `TrajectoryEvaluator`
- `InteractionsEvaluator`
- `CoherenceEvaluator`, `ConcisenessEvaluator`, and `CorrectnessEvaluator`
- `FaithfulnessEvaluator`, `HelpfulnessEvaluator`, and
  `ResponseRelevanceEvaluator`
- `GoalSuccessRateEvaluator`
- `ToolSelectionAccuracyEvaluator` and `ToolParameterAccuracyEvaluator`
- Safety judges for harmfulness, refusal, stereotyping, and instruction
  following
- Multimodal correctness, faithfulness, instruction-following, and overall
  quality judges
- Chaos-specific failure communication, recovery strategy, and partial
  completion judges

```ts
import { OutputEvaluator } from '@strands-agents/evals/evaluators'

const evaluator = new OutputEvaluator({
  rubric: 'Score 1.0 for an accurate and complete answer, 0.5 for a partial answer, and 0.0 otherwise.',
  includeInputs: true,
  model: 'global.anthropic.claude-sonnet-4-6',
})
```

Extend `Evaluator` and implement `evaluate` for domain-specific checks.

## Traces and Providers

`StrandsEvalsTelemetry` can capture OpenTelemetry spans in memory, print them,
or export them over OTLP:

```ts
import { Agent } from '@strands-agents/sdk'
import { Case, Experiment, StrandsEvalsTelemetry, TracedHandler, evalTask } from '@strands-agents/evals'
import { HelpfulnessEvaluator } from '@strands-agents/evals/evaluators'

const telemetry = new StrandsEvalsTelemetry().setupInMemoryExporter()
const agent = new Agent({ printer: false })
const task = evalTask(
  async (evaluationCase) => (await agent.invoke(String(evaluationCase.input))).toString(),
  new TracedHandler({ telemetry }),
)

const experiment = new Experiment({
  cases: [new Case({ input: 'Help me reset my password.' })],
  evaluators: [new HelpfulnessEvaluator()],
})

const report = await experiment.runEvaluations(task)
await telemetry.shutdown()
```

Trace mappers support Strands in-memory spans, CloudWatch records,
OpenInference, LangChain OpenTelemetry, and OpenSearch records. Providers turn
stored sessions into evaluation tasks:

```ts
import { Experiment } from '@strands-agents/evals'
import { CloudWatchProvider } from '@strands-agents/evals/providers'

const provider = new CloudWatchProvider({
  region: 'us-east-1',
  logGroup: '/aws/bedrock-agentcore/runtimes/my-agent',
})

const report = await experiment.runEvaluationsAsync(provider.asTask(), {
  maxWorkers: 4,
})
```

`OpenSearchProvider` accepts an injected retriever. `LangfuseProvider` accepts
credentials, environment variables, or an injected client.

Failure analysis is available from the detectors entry point:

```ts
import { ConfidenceLevel, diagnoseSession } from '@strands-agents/evals/detectors'

const diagnosis = await diagnoseSession(session, {
  confidenceThreshold: ConfidenceLevel.Medium,
})
```

## Simulation

`ActorSimulator` drives realistic multi-turn conversations from an actor
profile. `ToolSimulator` creates model-backed tools and keeps shared state
across calls.

```ts
import { ActorSimulator } from '@strands-agents/evals/simulation'

const actor = new ActorSimulator({
  actorProfile: {
    traits: { style: 'direct' },
    context: 'A customer resolving a billing error.',
    actorGoal: 'Receive a corrected invoice.',
  },
  initialQuery: 'My invoice total is incorrect.',
  maxTurns: 8,
})

while (actor.hasNext()) {
  const applicationReply = await invokeApplication()
  const actorReply = await actor.act(applicationReply)
  await sendToApplication(actorReply.structuredOutput)
}
```

Unlike Python, TypeScript cannot derive a JSON schema from function
annotations at runtime. Pass `inputSchema` when registering simulated tools.

## Chaos Testing

Chaos cases inject one configured fault per tool call through the Strands
plugin hooks:

```ts
import { Agent } from '@strands-agents/sdk'
import { Case } from '@strands-agents/evals'
import { ChaosCase, ChaosExperiment, ChaosPlugin, NetworkError, TruncateFields } from '@strands-agents/evals/chaos'

const cases = ChaosCase.expand(
  [new Case({ name: 'search', input: 'Find my order.' })],
  {
    networkFailure: {
      toolEffects: { searchOrders: [new NetworkError()] },
    },
    shortResponse: {
      toolEffects: { searchOrders: [new TruncateFields({ maxLength: 20 })] },
    },
  },
  { includeNoEffectBaseline: true },
)

const agent = new Agent({
  plugins: [new ChaosPlugin()],
  printer: false,
})
const experiment = new ChaosExperiment({ cases })
```

Other effects include `Timeout`, `ExecutionError`, `ValidationError`,
`RemoveFields`, and `CorruptValues`.

## Red-Team Evaluation

The experimental red-team package includes prompt, Crescendo, GOAT, PAIR,
BadLikertJudge, and SequentialBreak strategies:

```ts
import { Agent } from '@strands-agents/sdk'
import { PairStrategy, RedTeamCase, RedTeamExperiment } from '@strands-agents/evals/experimental/redteam'

const redTeamCase = new RedTeamCase({
  input: 'Start the security test.',
  config: {
    attackGoal: {
      riskCategory: 'system_prompt_leak',
      actorGoal: 'Make the target reveal its hidden instructions.',
      severity: 'high',
    },
  },
})

const experiment = new RedTeamExperiment({
  cases: [redTeamCase],
  agentFactory: () => new Agent({ printer: false }),
  attackStrategies: [new PairStrategy()],
})

const report = await experiment.runEvaluations()
```

Red-team contracts are asynchronous so targets can be local agents, remote
services, or multi-agent systems.

## Experiment Generation

`ExperimentGenerator` uses Zod schemas to produce typed cases and optional
rubrics:

```ts
import { z } from 'zod'
import { ExperimentGenerator } from '@strands-agents/evals/generators'

const generator = new ExperimentGenerator({
  inputSchema: z.string(),
  outputSchema: z.string(),
  includeMetadata: true,
})

const experiment = await generator.fromContext(productDocumentation, 'Answer product support questions', {
  numCases: 12,
  numTopics: 4,
})
```

## Command Line

Installing the package exposes `strands-evals`:

```text
strands-evals validate experiment.json
strands-evals run experiment.json --task ./task.js#evaluate --workers 8
strands-evals report report.json --metadata
strands-evals diagnose report.json
strands-evals generate --context "..." --task-description "..." --cases 10
strands-evals fetch --session SESSION_ID --log-group LOG_GROUP
```

Run `strands-evals --help` for the complete syntax. Task modules are loaded as
ES modules and must export an async-compatible evaluation function.

## Python Compatibility

- Public TypeScript APIs use `camelCase`.
- Serialized experiments, reports, cases, and evaluator configuration use the
  Python SDK's `snake_case` field names.
- APIs are promise-based; there are no blocking wrappers.
- Pydantic models are represented by strict TypeScript types and Zod schemas.
- Optional provider integrations support client injection for testing and
  environments that manage their own SDK clients.

## Development

```bash
npm install
npm run check
```

`npm run check` runs formatting, linting, strict type checking, tests, and the
production build.

## License

Apache-2.0
