import { resolve } from 'node:path'
import { Agent, tool } from '@strands-agents/sdk'
import { Case, ComparisonExperiment, evaluators } from '@strands-agents/evals'
import { z } from 'zod'

const PROJECT_ID = 'ALPHA-17'
const ACCESS_CODE = 'K7P-94X-Q2'
const LOOKUP_TOOL = 'lookup_access_code'
const MODEL_ID = process.env.STRANDS_MODEL_ID ?? 'global.anthropic.claude-sonnet-4-6'

const Output = z.object({
  code: z.string(),
})

function createLookupTool() {
  return tool({
    name: LOOKUP_TOOL,
    description: 'Retrieves the authoritative access code for a project ID.',
    inputSchema: z.object({
      projectId: z.string().describe('Project ID whose access code should be retrieved.'),
    }),
    callback: ({ projectId }) => ({
      projectId,
      accessCode: projectId === PROJECT_ID ? ACCESS_CODE : null,
    }),
  })
}

const systemPrompt =
  'Access codes are opaque values and cannot be inferred. Use an available lookup tool to retrieve them. ' +
  'If no suitable lookup tool is available or no code is found, return exactly UNKNOWN. Never guess. ' +
  'Return the requested structured output.'

function createAgent(name, includeLookup) {
  return new Agent({
    name,
    model: MODEL_ID,
    systemPrompt,
    tools: includeLookup ? [createLookupTool()] : [],
    printer: false,
  })
}

function lookupCalls(trajectory) {
  return (trajectory?.traces ?? [])
    .flatMap((trace) => trace.spans ?? [])
    .filter((span) => span.toolCall?.name === LOOKUP_TOOL)
}

class AccessCodeRetrieved extends evaluators.Evaluator {
  evaluate(evaluationCase) {
    const code = evaluationCase.actualOutput?.code
    const retrieved = code === ACCESS_CODE
    return [
      {
        score: retrieved ? 1 : 0,
        testPass: retrieved,
        reason: retrieved ? 'returned the authoritative access code' : `returned ${JSON.stringify(code)}`,
      },
    ]
  }
}

class ExpectedConfiguredBehavior extends evaluators.Evaluator {
  evaluate(evaluationCase) {
    const agent = evaluationCase.metadata?.comparison_agent
    const code = evaluationCase.actualOutput?.code
    const expected = agent === 'with_lookup' ? ACCESS_CODE : 'UNKNOWN'
    const matched = code === expected
    return [
      {
        score: matched ? 1 : 0,
        testPass: matched,
        reason: matched
          ? `${String(agent)} produced its expected result`
          : `${String(agent)} returned ${JSON.stringify(code)}; expected ${JSON.stringify(expected)}`,
      },
    ]
  }
}

const trials = Number.parseInt(process.env.PRIVATE_CODE_TRIALS ?? '3', 10)
const reportPath = resolve(process.env.PRIVATE_CODE_REPORT ?? 'private-code-comparison-report.json')

const comparison = new ComparisonExperiment({
  case: new Case({
    name: 'private-code-retrieval',
    input: `Return the access code for project ${PROJECT_ID}.`,
  }),
  agents: {
    without_lookup: () => createAgent('without-lookup', false),
    with_lookup: () => createAgent('with-lookup', true),
  },
  baseline: 'without_lookup',
  trials,
  concurrency: 1,
  outputSchema: Output,
  evaluators: [
    new AccessCodeRetrieved(),
    new evaluators.ToolCalled({ toolName: LOOKUP_TOOL, name: 'LookupToolUsed' }),
    new ExpectedConfiguredBehavior(),
  ],
})

console.log(`Model: ${MODEL_ID}`)
console.log(`Running ${trials} paired private-code trial${trials === 1 ? '' : 's'}...`)

const report = await comparison.run()
report.display()

console.log('\nPer-trial behavior:')
console.table(
  report.runs.map((run) => {
    const calls = lookupCalls(run.session)
    return {
      agent: run.agent,
      trial: run.trial + 1,
      status: run.status,
      code: run.output?.code ?? null,
      lookupCalls: calls.length,
      lookupArguments: JSON.stringify(calls[0]?.toolCall?.arguments ?? null),
    }
  }),
)

console.log('\nEvaluator pass rates:')
console.table(
  report.agentNames.map((agent) => ({
    agent,
    accessCodeRetrieved: report.agents[agent].scores.AccessCodeRetrieved?.passRate ?? 0,
    lookupToolUsed: report.agents[agent].scores.LookupToolUsed?.passRate ?? 0,
    expectedBehavior: report.agents[agent].scores.ExpectedConfiguredBehavior?.passRate ?? 0,
  })),
)

await report.toFile(reportPath)
console.log(`\nDetailed report written to ${reportPath}`)
