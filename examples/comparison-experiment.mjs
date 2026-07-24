import { resolve } from 'node:path'
import { Agent } from '@strands-agents/sdk'
import { Case, ComparisonExperiment } from '@strands-agents/evals'
import { z } from 'zod'

const Output = z.object({
  answer: z.string(),
  confidence: z.number().min(0).max(1),
})

const trials = Number.parseInt(process.env.COMPARISON_TRIALS ?? '3', 10)
const model = process.env.STRANDS_MODEL_ID
const reportPath = resolve(process.env.COMPARISON_REPORT ?? 'comparison-report.json')

function createAgent(name, systemPrompt) {
  return new Agent({
    name,
    systemPrompt,
    printer: false,
    ...(model && { model }),
  })
}

const comparison = new ComparisonExperiment({
  case: new Case({
    name: 'explanation-style',
    input: 'Explain why the sky is blue.',
  }),
  agents: {
    concise: () =>
      createAgent(
        'concise-explainer',
        'Answer accurately in two or three sentences. Return the requested structured output.',
      ),
    detailed: () =>
      createAgent(
        'detailed-explainer',
        'Answer accurately with scientific detail and a clear explanation. Return the requested structured output.',
      ),
  },
  baseline: 'concise',
  trials,
  outputSchema: Output,
})

console.log(`Running ${trials} paired comparison trial${trials === 1 ? '' : 's'}...`)
const report = await comparison.run()

report.display()

for (const agentName of report.agentNames) {
  const summary = report.agents[agentName]
  console.log(`\n${agentName} first output:`)
  console.dir(summary.runs[0]?.output, { depth: null })
}

console.log('\nDetailed minus concise:')
console.dir(report.deltas.detailed?.metrics, { depth: null })

await report.toFile(reportPath)
console.log(`\nReport written to ${reportPath}`)
