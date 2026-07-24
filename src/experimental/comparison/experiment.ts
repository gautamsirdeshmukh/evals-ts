import { randomUUID } from 'node:crypto'
import { JsonValidationError, StructuredOutputError, type InvokeOptions } from '@strands-agents/sdk'
import type { z } from 'zod'
import { Case } from '../../case.js'
import { Experiment } from '../../experiment.js'
import type { Evaluator } from '../../evaluators/index.js'
import type { TaskOutput } from '../../types/evaluation.js'
import { EvaluationReport } from '../../types/evaluation-report.js'
import { errorMessage } from '../../utils.js'
import {
  COMPARISON_METRIC_NAMES,
  ComparisonReport,
  type ComparisonEvaluationResult,
  type ComparisonRun,
  type ComparisonRunFailure,
  type ComparisonRunMetrics,
  type ComparisonToolMetrics,
} from './report.js'
import {
  buildComparisonSession,
  captureToolCalls,
  deriveToolCallsFromTraces,
  summarizeToolTiming,
  type CapturedToolCall,
  type ComparisonAgentTrace,
  type ComparisonTurnTrace,
} from './trace.js'

export type ComparisonInput = string | readonly string[]

export interface ComparisonAgentResult {
  structuredOutput?: unknown
  traces?: readonly ComparisonAgentTrace[]
  metrics?: ComparisonAgentMetrics
  lastMessage?: unknown
  toString?: () => string
}

export interface ComparisonAgentMetrics {
  cycleCount: number
  accumulatedUsage: { totalTokens: number }
  accumulatedMetrics: { latencyMs: number }
  toolMetrics: Record<
    string,
    {
      callCount: number
      successCount: number
      errorCount: number
      totalTime: number
    }
  >
  totalDuration?: number
}

export interface ComparisonAgent {
  invoke(input: string, options?: InvokeOptions): Promise<ComparisonAgentResult>
}

export type ComparisonAgentSource = ComparisonAgent | (() => ComparisonAgent)
export type ComparisonAgentMap = Readonly<Record<string, ComparisonAgentSource>>
type AgentName<Agents extends ComparisonAgentMap> = Extract<keyof Agents, string>

export interface ComparisonExperimentOptions<
  Agents extends ComparisonAgentMap,
  Schema extends z.ZodType,
  Input extends ComparisonInput,
> {
  case: Case<Input, any>
  agents: Agents
  baseline: AgentName<Agents>
  outputSchema: Schema
  evaluators?: readonly Evaluator<Input, z.output<Schema>>[]
  trials?: number
  concurrency?: number
}

export interface ComparisonRunOptions {
  concurrency?: number
  signal?: AbortSignal
}

interface WorkItem<Name extends string> {
  agent: Name
  trial: number
}

/**
 * Evaluate one case against named Strands agents over paired independent trials.
 *
 * Agent factories are required when `trials > 1`; this prevents conversation
 * state and accumulated metrics from leaking between trials.
 */
export class ComparisonExperiment<
  const Agents extends ComparisonAgentMap,
  Schema extends z.ZodType,
  Input extends ComparisonInput = ComparisonInput,
> {
  private readonly comparisonCase: Case<Input, z.output<Schema>>
  private readonly agentSources: Agents
  private readonly baselineName: AgentName<Agents>
  private readonly schema: Schema
  private readonly comparisonEvaluators: Evaluator<Input, z.output<Schema>>[]
  private readonly trialCount: number
  private readonly defaultConcurrency: number
  private readonly names: AgentName<Agents>[]

  constructor(options: ComparisonExperimentOptions<Agents, Schema, Input>) {
    if (!options || !(options.case instanceof Case)) {
      throw new TypeError('ComparisonExperiment requires a Case.')
    }
    if (!isRecord(options.agents)) {
      throw new TypeError('ComparisonExperiment agents must be a named object.')
    }
    const names = Object.keys(options.agents) as AgentName<Agents>[]
    if (names.length < 2) throw new Error('ComparisonExperiment requires at least two named agents.')
    if (names.some((name) => name.trim().length === 0)) {
      throw new Error('ComparisonExperiment agent names must be non-empty strings.')
    }
    if (!names.includes(options.baseline)) {
      throw new Error(`Unknown baseline agent ${JSON.stringify(options.baseline)}.`)
    }
    validateInput(options.case.input)
    this.trialCount = positiveInteger('trials', options.trials ?? 1)
    this.defaultConcurrency = positiveInteger('concurrency', options.concurrency ?? 1)
    for (const [name, source] of Object.entries(options.agents)) {
      if (typeof source !== 'function' && !isAgent(source)) {
        throw new TypeError(`Comparison agent ${JSON.stringify(name)} must be an agent or zero-argument factory.`)
      }
      if (this.trialCount > 1 && typeof source !== 'function') {
        throw new Error(`Comparison agent ${JSON.stringify(name)} must be a factory when trials is greater than 1.`)
      }
    }
    const evaluatorNames = (options.evaluators ?? []).map((evaluator) => evaluator.getName())
    const duplicates = evaluatorNames.filter((name, index) => evaluatorNames.indexOf(name) !== index)
    if (duplicates.length > 0) {
      throw new Error(`Comparison evaluator names must be unique. Duplicates: ${[...new Set(duplicates)].join(', ')}.`)
    }

    this.comparisonCase = options.case.clone() as Case<Input, z.output<Schema>>
    this.agentSources = options.agents
    this.baselineName = options.baseline
    this.schema = options.outputSchema
    this.comparisonEvaluators = [...(options.evaluators ?? [])]
    this.names = names
  }

  get case(): Case<Input, z.output<Schema>> {
    return this.comparisonCase.clone()
  }

  get baseline(): AgentName<Agents> {
    return this.baselineName
  }

  get trials(): number {
    return this.trialCount
  }

  /**
   * Execute balanced agent rotations. Concurrency defaults to one so wall-clock
   * latency comparisons do not contend with another agent run.
   */
  async run(options: ComparisonRunOptions = {}): Promise<ComparisonReport<Input, z.output<Schema>, AgentName<Agents>>> {
    const concurrency = positiveInteger('concurrency', options.concurrency ?? this.defaultConcurrency)
    options.signal?.throwIfAborted()
    const items = this.workItems()
    const evaluationReports: EvaluationReport[] = []
    const runs = await runWithConcurrency(items, concurrency, async (item) => {
      const result = await this.runOne(item, options.signal)
      if (result.evaluationReport !== null) evaluationReports.push(result.evaluationReport)
      return result.run
    })
    const order = new Map(this.names.map((name, index) => [name, index]))
    runs.sort((left, right) => left.trial - right.trial || order.get(left.agent)! - order.get(right.agent)!)

    return new ComparisonReport({
      case: this.comparisonCase,
      baseline: this.baselineName,
      trials: this.trialCount,
      concurrency,
      agentNames: this.names,
      evaluatorNames: this.comparisonEvaluators.map((evaluator) => evaluator.getName()),
      runs,
      evaluationReport: EvaluationReport.flatten(evaluationReports),
    })
  }

  private workItems(): WorkItem<AgentName<Agents>>[] {
    const items: WorkItem<AgentName<Agents>>[] = []
    for (let trial = 0; trial < this.trialCount; trial += 1) {
      for (let offset = 0; offset < this.names.length; offset += 1) {
        const name = this.names[(trial + offset) % this.names.length]!
        items.push({ agent: name, trial })
      }
    }
    return items
  }

  private createAgent(name: AgentName<Agents>): ComparisonAgent {
    const source = this.agentSources[name]
    const agent = typeof source === 'function' ? source() : source
    if (!isAgent(agent)) {
      throw new TypeError(`Comparison agent factory ${JSON.stringify(name)} did not return an invokable agent.`)
    }
    return agent
  }

  private async runOne(
    item: WorkItem<AgentName<Agents>>,
    signal: AbortSignal | undefined,
  ): Promise<{
    run: ComparisonRun<z.output<Schema>, AgentName<Agents>>
    evaluationReport: EvaluationReport | null
  }> {
    const sessionId = randomUUID()
    const evaluationCase = this.comparisonCase.clone()
    evaluationCase.sessionId = sessionId
    evaluationCase.metadata = {
      ...(evaluationCase.metadata ?? {}),
      comparison_agent: item.agent,
      comparison_trial: item.trial,
    }

    let agent: ComparisonAgent
    try {
      agent = this.createAgent(item.agent)
    } catch (error) {
      return {
        run: failedRun(item, sessionId, { kind: 'invocation', message: errorMessage(error) }),
        evaluationReport: null,
      }
    }

    const traceCapture = captureToolCalls(agent)
    const turns = inputTurns(evaluationCase.input)
    const turnTraces: ComparisonTurnTrace[] = []
    let finalResult: ComparisonAgentResult | undefined
    let failure: ComparisonRunFailure | null = null
    const wallStarted = performance.now()

    try {
      for (let turn = 0; turn < turns.length; turn += 1) {
        signal?.throwIfAborted()
        traceCapture.setTurn(turn)
        const prompt = turns[turn]!
        const startTime = Date.now()
        try {
          finalResult = await agent.invoke(prompt, {
            ...(turn === turns.length - 1 && { structuredOutputSchema: this.schema }),
            ...(signal !== undefined && { cancelSignal: signal }),
          })
        } catch (error) {
          if (signal?.aborted) throw error
          failure = {
            kind: isSchemaError(error) && turn === turns.length - 1 ? 'schema' : 'invocation',
            message: errorMessage(error),
          }
          break
        }
        const endTime = Date.now()
        turnTraces.push({
          turn,
          prompt,
          response: resultText(finalResult),
          startTime,
          endTime,
          traces: finalResult.traces ?? [],
        })
      }
    } finally {
      traceCapture.dispose()
    }

    let output: z.output<Schema> | null = null
    let schemaSucceeded = false
    if (failure === null) {
      const parsed = this.schema.safeParse(finalResult?.structuredOutput)
      if (parsed.success) {
        output = parsed.data
        schemaSucceeded = true
      } else failure = { kind: 'schema', message: parsed.error.message }
    }

    const totalDurationMs = performance.now() - wallStarted
    const traceCalls = deriveToolCallsFromTraces(turnTraces)
    const capturedIds = new Set(traceCapture.calls.map((call) => call.toolUseId).filter((id) => id !== null))
    const toolCalls = [
      ...traceCapture.calls,
      ...traceCalls.filter((call) => call.toolUseId === null || !capturedIds.has(call.toolUseId)),
    ]
    const flatTraces = turnTraces.flatMap((turn) => turn.traces)
    const session = buildComparisonSession(sessionId, turnTraces, toolCalls, agent)
    const { metrics, toolMetrics, toolTraceCoverage } = collectMetrics(finalResult?.metrics, totalDurationMs, toolCalls)

    if (failure !== null || !schemaSucceeded) {
      return {
        run: {
          agent: item.agent,
          trial: item.trial,
          sessionId,
          status: 'failed',
          output: null,
          textOutput: finalResult === undefined ? null : resultText(finalResult),
          failure: failure ?? { kind: 'schema', message: 'Structured output was not produced.' },
          evaluations: [],
          metrics,
          toolMetrics,
          toolCalls,
          toolTraceCoverage,
          traces: flatTraces,
          session,
        },
        evaluationReport: null,
      }
    }

    const validOutput = output as z.output<Schema>
    const experiment = new Experiment<Input, z.output<Schema>>({
      cases: [evaluationCase],
      evaluators: this.comparisonEvaluators,
    })
    const task = async (): Promise<TaskOutput<z.output<Schema>, Input>> => ({
      output: validOutput,
      trajectory: session,
    })
    const evaluationReport = await experiment.runEvaluationsAsync(task, { maxWorkers: 1 })
    const evaluations = evaluationResults(evaluationReport)
    return {
      run: {
        agent: item.agent,
        trial: item.trial,
        sessionId,
        status: 'completed',
        output: validOutput,
        textOutput: resultText(finalResult!),
        failure: null,
        evaluations,
        metrics,
        toolMetrics,
        toolCalls,
        toolTraceCoverage,
        traces: flatTraces,
        session,
      },
      evaluationReport,
    }
  }
}

function collectMetrics(
  sdkMetrics: ComparisonAgentMetrics | undefined,
  totalDurationMs: number,
  calls: readonly CapturedToolCall[],
): {
  metrics: ComparisonRunMetrics
  toolMetrics: Record<string, ComparisonToolMetrics>
  toolTraceCoverage: number
} {
  const sdkTools = sdkMetrics?.toolMetrics ?? {}
  const toolNames = [...new Set([...Object.keys(sdkTools), ...calls.map((call) => call.toolName)])].sort()
  const toolMetrics = Object.fromEntries(
    toolNames.map((toolName) => {
      const toolCalls = calls.filter((call) => call.toolName === toolName)
      const timing = summarizeToolTiming(toolCalls)
      const sdk = sdkTools[toolName]
      const callCount = sdk?.callCount ?? toolCalls.length
      const successCount = sdk?.successCount ?? toolCalls.filter((call) => call.success === true).length
      const errorCount = sdk?.errorCount ?? toolCalls.filter((call) => call.success === false).length
      return [
        toolName,
        {
          callCount,
          successCount,
          errorCount,
          totalDurationMs: sdk?.totalTime ?? toolCalls.reduce((sum, call) => sum + (call.durationMs ?? 0), 0),
          wallClockMs: timing.wallClockMs,
          overlapMs: timing.overlapMs,
          maxConcurrency: timing.maxConcurrency,
        },
      ]
    }),
  )
  const totals = Object.values(toolMetrics)
  const allTiming = summarizeToolTiming(calls)
  const totalCalls = totals.reduce((sum, value) => sum + value.callCount, 0)
  const metrics: ComparisonRunMetrics = {
    totalDurationMs,
    modelDurationMs: sdkMetrics?.accumulatedMetrics.latencyMs ?? null,
    totalTokens: sdkMetrics?.accumulatedUsage.totalTokens ?? null,
    cycleCount: sdkMetrics?.cycleCount ?? null,
    toolCallCount: totalCalls,
    toolSuccessCount: totals.reduce((sum, value) => sum + value.successCount, 0),
    toolErrorCount: totals.reduce((sum, value) => sum + value.errorCount, 0),
    totalToolDurationMs: totals.reduce((sum, value) => sum + value.totalDurationMs, 0),
    toolWallClockMs: allTiming.wallClockMs,
    toolOverlapMs: allTiming.overlapMs,
    maxToolConcurrency: allTiming.maxConcurrency,
  }
  return {
    metrics,
    toolMetrics,
    toolTraceCoverage: totalCalls === 0 ? 1 : Math.min(1, allTiming.tracedCallCount / totalCalls),
  }
}

function evaluationResults(report: EvaluationReport): ComparisonEvaluationResult[] {
  return report.cases.map((evaluationCase, index) => {
    const reason = report.reasons[index] ?? ''
    const failed = reason.startsWith('Evaluator error:')
    return {
      evaluator: String(evaluationCase.evaluator ?? 'evaluator'),
      status: failed ? 'failed' : 'completed',
      score: failed ? null : (report.scores[index] ?? 0),
      testPass: failed ? false : (report.testPasses[index] ?? false),
      reason,
      outputs: report.detailedResults[index] ?? [],
    }
  })
}

function failedRun<Name extends string>(
  item: WorkItem<Name>,
  sessionId: string,
  failure: ComparisonRunFailure,
): ComparisonRun<never, Name> {
  return {
    agent: item.agent,
    trial: item.trial,
    sessionId,
    status: 'failed',
    output: null,
    textOutput: null,
    failure,
    evaluations: [],
    metrics: Object.fromEntries(COMPARISON_METRIC_NAMES.map((name) => [name, null])) as ComparisonRunMetrics,
    toolMetrics: {},
    toolCalls: [],
    toolTraceCoverage: 0,
    traces: [],
    session: null,
  }
}

function resultText(result: ComparisonAgentResult): string {
  if (typeof result.toString === 'function') {
    const value = result.toString()
    if (value !== '[object Object]') return value
  }
  if (result.structuredOutput !== undefined) return JSON.stringify(result.structuredOutput)
  return messageText(result.lastMessage)
}

function messageText(message: unknown): string {
  if (typeof message !== 'object' || message === null) return ''
  const content = (message as { content?: { type?: string; text?: string }[] }).content ?? []
  return content
    .filter((block) => block.type === 'textBlock' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')
}

function isSchemaError(error: unknown): boolean {
  return (
    error instanceof StructuredOutputError ||
    error instanceof JsonValidationError ||
    (error instanceof Error && /structured output|schema|validation/i.test(`${error.name} ${error.message}`))
  )
}

function validateInput(value: ComparisonInput): void {
  if (typeof value === 'string') return
  if (!Array.isArray(value) || value.length === 0 || value.some((turn) => typeof turn !== 'string')) {
    throw new TypeError('Comparison case input must be a string or a non-empty array of strings.')
  }
}

function inputTurns(value: ComparisonInput): readonly string[] {
  return typeof value === 'string' ? [value] : value
}

function positiveInteger(name: string, value: number): number {
  if (!Number.isInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a positive integer, got ${value}.`)
  }
  return value
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isAgent(value: unknown): value is ComparisonAgent {
  return isRecord(value) && typeof value.invoke === 'function'
}

async function runWithConcurrency<Item, Result>(
  items: readonly Item[],
  concurrency: number,
  run: (item: Item) => Promise<Result>,
): Promise<Result[]> {
  const results: (Result | undefined)[] = Array.from({ length: items.length })
  let nextIndex = 0
  const worker = async (): Promise<void> => {
    while (true) {
      const index = nextIndex
      nextIndex += 1
      if (index >= items.length) return
      results[index] = await run(items[index]!)
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()))
  return results.map((result) => result!)
}
