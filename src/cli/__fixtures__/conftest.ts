/**
 * Shared fixtures for CLI tests.
 *
 * Builds minimal Session / Experiment / EvaluationReport JSON files in a temp
 * directory by serializing in-memory instances. Keeps fixtures schema-aligned
 * without committing static JSON to the tree.
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Case } from '../../case.js'
import { OutputEvaluator } from '../../evaluators/output-evaluator.js'
import { Experiment } from '../../experiment.js'
import { EvaluationReport } from '../../types/evaluation-report.js'
import {
  AgentInvocationSpan,
  InferenceSpan,
  Role,
  Session,
  SpanInfo,
  TextContent,
  ToolConfig,
  Trace,
  sessionToJSON,
  type UserMessage,
} from '../../types/trace.js'

function spanInfo(spanId: string, sessionId = 'sess_1'): SpanInfo {
  const now = new Date('2026-01-01T00:00:00Z')
  return new SpanInfo({ sessionId, spanId, traceId: 'trace_1', startTime: now, endTime: now })
}

function buildSession(): Session {
  const userMessage: UserMessage = { role: Role.User, content: [new TextContent({ text: 'Hello' })] }
  const spans = [
    new AgentInvocationSpan({
      spanInfo: spanInfo('span_1'),
      userPrompt: 'Hello',
      agentResponse: 'Hi there',
      availableTools: [new ToolConfig({ name: 'search' })],
    }),
    new InferenceSpan({ spanInfo: spanInfo('span_2'), messages: [userMessage] }),
  ]
  return new Session({
    sessionId: 'sess_1',
    traces: [new Trace({ traceId: 'trace_1', sessionId: 'sess_1', spans })],
  })
}

function buildExperiment(): Experiment {
  return new Experiment({
    cases: [new Case<string, string>({ name: 'c1', input: 'What is 2+2?', expectedOutput: '4' })],
    evaluators: [new OutputEvaluator({ rubric: 'The output should be correct.' })],
  })
}

function buildReport(): EvaluationReport {
  return new EvaluationReport({
    overallScore: 0.75,
    scores: [1.0, 0.5],
    cases: [
      { name: 'c1', input: 'q1', actual_output: 'a1', evaluator: 'OutputEvaluator' },
      { name: 'c2', input: 'q2', actual_output: 'a2', evaluator: 'OutputEvaluator' },
    ],
    testPasses: [true, false],
    reasons: ['good', 'wrong answer'],
    detailedResults: [[], []],
    diagnoses: [null, null],
    recommendations: [null, 'use a different prompt'],
  })
}

/** Paths to the built fixture files in a temp directory. */
export interface CliFixtures {
  dir: string
  sessionFile: string
  experimentFile: string
  reportsFile: string
  cleanup(): Promise<void>
}

/** Build session.json, experiment.json, reports.json in a temp directory. */
export async function buildCliFixtures(): Promise<CliFixtures> {
  const dir = await mkdtemp(join(tmpdir(), 'evals-cli-fixtures-'))

  const sessionFile = join(dir, 'session.json')
  await writeFile(sessionFile, JSON.stringify(sessionToJSON(buildSession()), null, 2), 'utf8')

  const experimentFile = join(dir, 'experiment.json')
  await buildExperiment().toFile(experimentFile)

  const reportsFile = join(dir, 'reports.json')
  await writeFile(reportsFile, JSON.stringify(buildReport().toJSON(), null, 2), 'utf8')

  return {
    dir,
    sessionFile,
    experimentFile,
    reportsFile,
    async cleanup() {
      await rm(dir, { recursive: true, force: true })
    },
  }
}
