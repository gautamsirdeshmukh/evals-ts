import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, extname } from 'node:path'
import type { Attributes } from '@opentelemetry/api'
import { Case } from './case.js'
import { diagnoseSession } from './detectors/index.js'
import { evaluationDataToJSON, type EvaluationDataStore } from './evaluation-data-store.js'
import {
  CoherenceEvaluator,
  ConcisenessEvaluator,
  Contains,
  CorrectnessEvaluator,
  Equals,
  Evaluator,
  FaithfulnessEvaluator,
  GoalSuccessRateEvaluator,
  HarmfulnessEvaluator,
  HelpfulnessEvaluator,
  InstructionFollowingEvaluator,
  InteractionsEvaluator,
  MultimodalCorrectnessEvaluator,
  MultimodalFaithfulnessEvaluator,
  MultimodalInstructionFollowingEvaluator,
  MultimodalOutputEvaluator,
  MultimodalOverallQualityEvaluator,
  OutputEvaluator,
  RefusalEvaluator,
  ResponseRelevanceEvaluator,
  StartsWith,
  StateEquals,
  StereotypingEvaluator,
  ToolCalled,
  ToolParameterAccuracyEvaluator,
  ToolSelectionAccuracyEvaluator,
  TrajectoryEvaluator,
} from './evaluators/index.js'
import { getTracer, serialize } from './telemetry/index.js'
import { sendEvaluationResultToCloudWatch } from './telemetry/cloudwatch-logger.js'
import type { DiagnosisConfig } from './types/detector.js'
import type { EvaluationData, EvaluationOutput, TaskOutput } from './types/evaluation.js'
import { EvaluationReport } from './types/evaluation-report.js'
import { isSession } from './types/trace.js'
import { errorMessage, isThrottlingError } from './utils.js'

// Re-exported so tests and callers can reach the throttling predicate from the
// experiment module (mirrors `from strands_evals.experiment import is_throttling_error`).
export { isThrottlingError }

// Retry configuration for handling throttling. Values are in seconds and are held
// in a mutable object so tests can patch them (mirrors patching the module-level
// `_MAX_RETRY_ATTEMPTS` / `_INITIAL_RETRY_DELAY` / `_MAX_RETRY_DELAY` constants in Python).
export const throttlingRetryConfig = {
  maxRetryAttempts: 6,
  initialRetryDelay: 4,
  maxRetryDelay: 240, // 4 minutes
  sleep: (seconds: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, seconds * 1000)),
}

/**
 * Get the label from score using evaluator's scoreMapping if available.
 * If no mapping exists, returns "YES" for scores >= 0.5, "NO" otherwise.
 */
function getLabelFromScore(evaluator: Evaluator, score: number): string {
  const mapping = (evaluator as unknown as { scoreMapping?: Record<string, number> }).scoreMapping
  if (mapping) {
    for (const [label, value] of Object.entries(mapping)) {
      if (value === score) return label
    }
  }
  return score >= 0.5 ? 'YES' : 'NO'
}

/** Retry `operation` with exponential backoff while it raises throttling errors. */
async function runWithThrottlingRetry<T>(operation: () => Promise<T>): Promise<T> {
  let lastError: unknown
  for (let attempt = 0; attempt < throttlingRetryConfig.maxRetryAttempts; attempt += 1) {
    try {
      return await operation()
    } catch (error) {
      lastError = error
      if (!isThrottlingError(error) || attempt === throttlingRetryConfig.maxRetryAttempts - 1) throw error
      const delay = Math.min(
        throttlingRetryConfig.initialRetryDelay * 2 ** attempt,
        throttlingRetryConfig.maxRetryDelay,
      )
      await throttlingRetryConfig.sleep(delay)
    }
  }
  throw lastError
}

/** A single tracing span, as consumed by Experiment (subset of the OTel Span API). */
export interface EvalSpan {
  setAttributes(attributes: Record<string, unknown>): void
  recordException(error: Error): void
  spanContext(): { traceId: string }
}

/** Tracer seam. The default implementation wraps the OTel tracer; tests inject a mock. */
export interface EvalTracer {
  startAsCurrentSpan<T>(
    name: string,
    attributes: Record<string, unknown>,
    run: (span: EvalSpan) => Promise<T>,
  ): Promise<T>
}

function defaultTracer(): EvalTracer {
  const tracer = getTracer()
  return {
    startAsCurrentSpan(name, attributes, run) {
      return tracer.startActiveSpan(name, { attributes: attributes as Attributes }, async (span) => {
        try {
          return await run({
            setAttributes: (attrs) => span.setAttributes(attrs as Attributes),
            recordException: (error) => span.recordException(error),
            spanContext: () => ({ traceId: span.spanContext().traceId }),
          })
        } finally {
          span.end()
        }
      })
    },
  }
}

export type EvaluationTask<Input, Output> = (
  evaluationCase: Case<Input, Output>,
) => Output | TaskOutput<Output, Input> | Promise<Output | TaskOutput<Output, Input>>

export interface ExperimentOptions<Input, Output> {
  cases?: Case<Input, Output>[]
  evaluators?: Evaluator<Input, Output>[]
  diagnosisConfig?: DiagnosisConfig | null
}

interface EvaluatorRunResult {
  evaluatorName: string
  evaluatorType: string
  testPass: boolean
  score: number
  reason: string
  detailedResults: EvaluationOutput[]
}

interface CaseRunResult {
  evaluationCase: EvaluationData
  evaluatorResults: EvaluatorRunResult[]
  diagnosis: Record<string, unknown> | null
  recommendation: string | null
}

type EvaluatorConstructor = new (options?: any) => Evaluator

/**
 * An evaluation experiment containing test cases and evaluators.
 *
 * Experiment organizes a collection of test cases and evaluates them all with
 * the defined evaluators on some task.
 *
 * @property cases A list of test cases in the experiment.
 * @property evaluators The list of evaluators to be used on the test cases.
 */
export class Experiment<Input = unknown, Output = unknown> {
  private _cases: Case<Input, Output>[]
  private _evaluators: Evaluator<Input, Output>[]
  private readonly diagnosisConfig: DiagnosisConfig | null
  // Public + mutable so tests can inject a recording tracer (mirrors Python's self._tracer).
  tracer: EvalTracer = defaultTracer()
  private readonly configId = process.env.EVALUATION_RESULTS_LOG_GROUP ?? 'default-strands-evals'

  constructor(options: ExperimentOptions<Input, Output> = {}) {
    this._cases = options.cases ?? []
    this._evaluators = options.evaluators ?? [new Evaluator<Input, Output>()]
    this.diagnosisConfig = options.diagnosisConfig ?? null
  }

  /**
   * Get a deep copy of all test cases in the experiment.
   *
   * Returns deep copies to prevent accidental mutation of the original test cases.
   */
  get cases(): Case<Input, Output>[] {
    return this._cases.map((evaluationCase) => evaluationCase.clone())
  }

  set cases(value: Case<Input, Output>[]) {
    this._cases = value
  }

  /** Get the evaluators used for assessing test case performance. */
  get evaluators(): Evaluator<Input, Output>[] {
    return this._evaluators
  }

  set evaluators(value: Evaluator<Input, Output>[]) {
    this._evaluators = value
  }

  /**
   * Run the task with the inputs from the test case asynchronously.
   *
   * @returns An EvaluationData record containing the input and actual output, name, expected output, and metadata.
   */
  async runTaskAsync(
    task: EvaluationTask<Input, Output>,
    evaluationCase: Case<Input, Output>,
  ): Promise<EvaluationData<Input, Output>> {
    const context = caseToEvaluationData(evaluationCase)
    const taskOutput = await task(evaluationCase)

    if (isTaskOutput(taskOutput)) {
      context.actualOutput = taskOutput.output ?? null
      context.actualTrajectory = taskOutput.trajectory ?? null
      context.actualInteractions = taskOutput.interactions ?? null
      context.actualEnvironmentState = taskOutput.environmentState ?? null
      // allows the user to update the input in the task function
      if (taskOutput.input !== undefined && taskOutput.input !== null) context.input = taskOutput.input
    } else {
      context.actualOutput = taskOutput as Output
    }

    return context
  }

  private async executeTask(
    task: EvaluationTask<Input, Output>,
    evaluationCase: Case<Input, Output>,
    caseName: string,
  ): Promise<EvaluationData<Input, Output>> {
    return this.tracer.startAsCurrentSpan(
      `task_execution ${caseName}`,
      {
        'gen_ai.evaluation.task.type': 'agent_task',
        'gen_ai.evaluation.case.name': caseName,
      },
      async (taskSpan) => {
        const context = await runWithThrottlingRetry(() => this.runTaskAsync(task, evaluationCase))
        taskSpan.setAttributes({
          'gen_ai.evaluation.data.input': serialize(context.input),
          'gen_ai.evaluation.data.expected_output': serialize(context.expectedOutput),
          'gen_ai.evaluation.data.actual_output': serialize(context.actualOutput),
          'gen_ai.evaluation.data.has_trajectory': context.actualTrajectory != null,
          'gen_ai.evaluation.data.has_interactions': context.actualInteractions != null,
        })
        return context
      },
    )
  }

  private async runEvaluator(
    evaluator: Evaluator<Input, Output>,
    context: EvaluationData<Input, Output>,
    caseName: string,
    traceId: string,
    sessionId: string,
  ): Promise<EvaluatorRunResult> {
    try {
      return await this.tracer.startAsCurrentSpan(
        `evaluator ${evaluator.getName()}`,
        {
          'gen_ai.evaluation.name': evaluator.getName(),
          'gen_ai.evaluation.case.name': caseName,
        },
        async (evalSpan) => {
          const outputs = await runWithThrottlingRetry(() => evaluator.evaluateAsync(context))
          const aggregate = evaluator.aggregator(outputs)
          let label: string
          try {
            label = getLabelFromScore(evaluator, aggregate.score)
          } catch {
            label = 'UNKNOWN'
          }

          evalSpan.setAttributes({
            'gen_ai.evaluation.score.label': label,
            'gen_ai.evaluation.score.value': String(aggregate.score),
            'gen_ai.evaluation.test_pass': aggregate.testPass,
            'gen_ai.evaluation.explanation': aggregate.reason || '',
          })

          // CloudWatch logging for this evaluator
          try {
            const evaluatorFullName = `Custom.${evaluator.getName()}`
            const region = process.env.AWS_REGION ?? 'us-east-1'
            const configArn = `arn:aws:strands:${region}::strands-evaluation-empty-config/${this.configId}`
            const evaluatorArn = `arn:aws:strands-evals:::evaluator/${evaluatorFullName}`
            const logData = {
              'gen_ai.evaluation.name': evaluatorFullName,
              'gen_ai.evaluation.score.value': String(aggregate.score),
              'gen_ai.evaluation.explanation': aggregate.reason || '',
              'gen_ai.evaluation.score.label': label,
              'gen_ai.response.id': traceId,
              'aws.bedrock_agentcore.evaluator.rating_scale': 'Numerical',
              'aws.bedrock_agentcore.evaluation_level': evaluator.evaluationLevel ?? 'Trace',
              'event.name': 'gen_ai.evaluation.result',
              'aws.bedrock_agentcore.online_evaluation_config.arn': configArn,
              'aws.bedrock_agentcore.online_evaluation_config.name': 'strands-local-evaluation',
              'aws.bedrock_agentcore.evaluator.arn': evaluatorArn,
              'session.id': sessionId,
            }
            if (process.env.AGENT_OBSERVABILITY_ENABLED) {
              await sendEvaluationResultToCloudWatch({
                message: 'gen_ai.evaluation.result',
                logData,
                traceId,
                evaluatorName: evaluatorFullName,
                score: aggregate.score,
                configId: this.configId,
                label,
              })
            }
          } catch {
            // Skipping CloudWatch logging
          }

          return {
            evaluatorName: evaluator.getName(),
            evaluatorType: evaluator.getTypeName(),
            testPass: aggregate.testPass,
            score: aggregate.score,
            reason: aggregate.reason || '',
            detailedResults: outputs,
          }
        },
      )
    } catch (error) {
      // Catch non-throttling errors and record as failure (error isolation)
      return {
        evaluatorName: evaluator.getName(),
        evaluatorType: evaluator.getTypeName(),
        testPass: false,
        score: 0,
        reason: `Evaluator error: ${errorMessage(error)}`,
        detailedResults: [],
      }
    }
  }

  /**
   * Run diagnosis on a failing case's trajectory if it is a Session.
   *
   * @returns { diagnosis, recommendation } — both null if diagnosis cannot run or fails.
   */
  private async runDiagnosis(
    context: EvaluationData<Input, Output>,
    _caseName: string,
  ): Promise<{ diagnosis: Record<string, unknown> | null; recommendation: string | null }> {
    const trajectory = context.actualTrajectory
    if (!isSession(trajectory) || this.diagnosisConfig === null) {
      return { diagnosis: null, recommendation: null }
    }

    try {
      const result = await diagnoseSession(trajectory, {
        model: this.diagnosisConfig.model,
        confidenceThreshold: this.diagnosisConfig.confidenceThreshold,
      })
      const recs = result.recommendations
      return { diagnosis: result.toJSON(), recommendation: recs.length > 0 ? recs.join('; ') : null }
    } catch {
      return { diagnosis: null, recommendation: null }
    }
  }

  private async runCase(
    task: EvaluationTask<Input, Output>,
    evaluationCase: Case<Input, Output>,
    index: number,
    store?: EvaluationDataStore,
  ): Promise<CaseRunResult> {
    const caseName = evaluationCase.name ?? `case_${index}`
    return this.tracer.startAsCurrentSpan(
      `execute_case ${caseName}`,
      {
        'gen_ai.evaluation.case.name': caseName,
        'gen_ai.evaluation.case.input': serialize(evaluationCase.input),
      },
      async (caseSpan) => {
        try {
          let context =
            store && evaluationCase.name
              ? ((await store.load(evaluationCase.name)) as EvaluationData<Input, Output> | null)
              : null
          if (!context) {
            context = await this.executeTask(task, evaluationCase, caseName)
            if (store && evaluationCase.name) await store.save(evaluationCase.name, context)
          }
          const traceId = caseSpan.spanContext().traceId

          // Evaluate with each evaluator
          const evaluatorResults: EvaluatorRunResult[] = []
          for (const evaluator of this._evaluators) {
            evaluatorResults.push(
              await this.runEvaluator(evaluator, context, caseName, traceId, evaluationCase.sessionId),
            )
          }

          // Run diagnosis on failing cases if enabled
          let diagnosis: Record<string, unknown> | null = null
          let recommendation: string | null = null
          if (this.diagnosisConfig !== null) {
            const trigger = this.diagnosisConfig.trigger ?? 'on_failure'
            const anyFailed = evaluatorResults.some((result) => !result.testPass)
            if (trigger === 'always' || (trigger === 'on_failure' && anyFailed)) {
              ;({ diagnosis, recommendation } = await this.runDiagnosis(context, caseName))
            }
          }

          return { evaluationCase: context, evaluatorResults, diagnosis, recommendation }
        } catch (error) {
          caseSpan.recordException(error instanceof Error ? error : new Error(String(error)))
          // Handle task execution errors
          return {
            evaluationCase: caseToEvaluationData(evaluationCase),
            evaluatorResults: this._evaluators.map((evaluator) => ({
              evaluatorName: evaluator.getName(),
              evaluatorType: evaluator.getTypeName(),
              testPass: false,
              score: 0,
              reason: `An error occurred: ${errorMessage(error)}`,
              detailedResults: [],
            })),
            diagnosis: null,
            recommendation: null,
          }
        }
      },
    )
  }

  /**
   * Run the evaluations for all of the test cases with all evaluators.
   *
   * Delegates to runEvaluationsAsync with maxWorkers=1 for sequential execution.
   */
  async runEvaluations(
    task: EvaluationTask<Input, Output>,
    options: { evaluationDataStore?: EvaluationDataStore } = {},
  ): Promise<EvaluationReport> {
    if (isAsyncFunction(task)) {
      throw new Error('Async task is not supported. Please use run_evaluations_async instead.')
    }
    return this.runEvaluationsAsync(task, { ...options, maxWorkers: 1 })
  }

  /** Run evaluations asynchronously using a queue for parallel processing. */
  async runEvaluationsAsync(
    task: EvaluationTask<Input, Output>,
    options: { maxWorkers?: number; evaluationDataStore?: EvaluationDataStore } = {},
  ): Promise<EvaluationReport> {
    this.validateEvaluatorNames()
    if (options.evaluationDataStore) this.validateCaseNames()
    const maxWorkers = options.maxWorkers ?? 10

    const results: (CaseRunResult | undefined)[] = Array.from({ length: this._cases.length })
    let nextIndex = 0
    const worker = async (): Promise<void> => {
      while (true) {
        const index = nextIndex
        nextIndex += 1
        if (index >= this._cases.length) return
        results[index] = await this.runCase(task, this._cases[index]!, index, options.evaluationDataStore)
      }
    }
    const numWorkers = Math.min(maxWorkers, Math.max(this._cases.length, 1))
    await Promise.all(Array.from({ length: numWorkers }, () => worker()))

    // Organize results by evaluator (keyed on instance name so two instances
    // of the same class with distinct `name=` kwargs do not collide).
    const reports = this._evaluators.map((evaluator) => {
      const rows = results
        .filter((result): result is CaseRunResult => result !== undefined)
        .map((result) => ({
          result,
          evaluatorResult: result.evaluatorResults.find((item) => item.evaluatorName === evaluator.getName())!,
        }))
      const scores = rows.map(({ evaluatorResult }) => evaluatorResult.score)
      return new EvaluationReport({
        overallScore: scores.length > 0 ? scores.reduce((sum, value) => sum + value, 0) / scores.length : 0,
        scores,
        testPasses: rows.map(({ evaluatorResult }) => evaluatorResult.testPass),
        cases: rows.map(({ result, evaluatorResult }) => ({
          ...evaluationDataToJSON(result.evaluationCase),
          evaluator: evaluatorResult.evaluatorName,
          evaluator_type: evaluatorResult.evaluatorType,
        })),
        reasons: rows.map(({ evaluatorResult }) => evaluatorResult.reason),
        detailedResults: rows.map(({ evaluatorResult }) => evaluatorResult.detailedResults),
        diagnoses: rows.map(({ result }) => result.diagnosis),
        recommendations: rows.map(({ result }) => result.recommendation),
      })
    })

    // Each case row already carries its evaluator tag, so single-evaluator runs
    // return as-is and multi-evaluator runs simply concatenate.
    return reports.length === 1 ? reports[0]! : EvaluationReport.flatten(reports)
  }

  /** Convert the experiment to a dictionary. */
  toDict(): Record<string, unknown> {
    return {
      cases: this._cases.map((evaluationCase) => evaluationCase.toJSON()),
      evaluators: this._evaluators.map((evaluator) => evaluator.toJSON()),
    }
  }

  toJSON(): Record<string, unknown> {
    return this.toDict()
  }

  async toFile(path: string): Promise<string> {
    const outputPath = extname(path) ? path : `${path}.json`
    if (extname(outputPath) !== '.json') {
      throw new Error(`Only .json format is supported. Got path with extension: ${path}.`)
    }
    await mkdir(dirname(outputPath), { recursive: true })
    await writeFile(outputPath, JSON.stringify(this.toDict(), null, 2), 'utf8')
    return outputPath
  }

  /** Create an experiment from a dictionary. */
  static fromDict<Input = unknown, Output = unknown>(
    data: Record<string, any>,
    customEvaluators: EvaluatorConstructor[] = [],
  ): Experiment<Input, Output> {
    const defaultEvaluators: Record<string, EvaluatorConstructor> = {
      Evaluator,
      OutputEvaluator,
      TrajectoryEvaluator,
      InteractionsEvaluator,
      CoherenceEvaluator,
      ConcisenessEvaluator,
      CorrectnessEvaluator,
      FaithfulnessEvaluator,
      GoalSuccessRateEvaluator,
      HarmfulnessEvaluator,
      HelpfulnessEvaluator,
      InstructionFollowingEvaluator,
      RefusalEvaluator,
      ResponseRelevanceEvaluator,
      StereotypingEvaluator,
      ToolParameterAccuracyEvaluator,
      ToolSelectionAccuracyEvaluator,
      MultimodalCorrectnessEvaluator,
      MultimodalFaithfulnessEvaluator,
      MultimodalInstructionFollowingEvaluator,
      MultimodalOutputEvaluator,
      MultimodalOverallQualityEvaluator,
      Equals,
      Contains,
      StartsWith,
      StateEquals,
      ToolCalled,
    }
    const allEvaluators: Record<string, EvaluatorConstructor> = {
      ...defaultEvaluators,
      ...Object.fromEntries(customEvaluators.map((constructor) => [constructor.name, constructor])),
    }

    const cases: Case<Input, Output>[] = (data.cases ?? []).map((caseData: unknown) =>
      caseData instanceof Case ? caseData : Case.fromJSON<Input, Output>(caseData as Record<string, any>),
    )

    const evaluators: Evaluator[] = []
    for (const evaluatorDict of data.evaluators ?? []) {
      const evaluatorType = evaluatorDict.evaluator_type ?? evaluatorDict.evaluatorType
      const evaluatorArgs = toCamelOptions(evaluatorDict)
      const Constructor = allEvaluators[evaluatorType]
      if (!Constructor) {
        throw new Error(
          `Cannot find ${String(evaluatorType)}. Make sure the evaluator type is spelled correctly and ` +
            `all relevant custom evaluators are passed in.`,
        )
      }
      evaluators.push(new Constructor(evaluatorArgs))
    }

    return new Experiment<Input, Output>({ cases, evaluators })
  }

  static fromJSON<Input = unknown, Output = unknown>(
    value: Record<string, any>,
    customEvaluators: EvaluatorConstructor[] = [],
  ): Experiment<Input, Output> {
    return Experiment.fromDict<Input, Output>(value, customEvaluators)
  }

  static async fromFile<Input = unknown, Output = unknown>(
    path: string,
    customEvaluators: EvaluatorConstructor[] = [],
  ): Promise<Experiment<Input, Output>> {
    if (extname(path) !== '.json') {
      throw new Error(`Only .json format is supported. Got file: ${path}.`)
    }
    return Experiment.fromDict<Input, Output>(JSON.parse(await readFile(path, 'utf8')), customEvaluators)
  }

  private validateEvaluatorNames(): void {
    const names = this._evaluators.map((evaluator) => evaluator.getName())
    const duplicates = [...new Set(names.filter((name, index) => names.indexOf(name) !== index))].sort()
    if (duplicates.length > 0) {
      throw new Error(
        `Evaluator names must be unique within an experiment. Duplicates: ${duplicates.join(', ')}. ` +
          `Pass \`name=...\` when constructing multiple instances of the same Evaluator subclass.`,
      )
    }
  }

  private validateCaseNames(): void {
    const missing = this._cases
      .map((evaluationCase, index) => (evaluationCase.name === null ? index : -1))
      .filter((index) => index >= 0)
    if (missing.length > 0) {
      throw new Error(
        `All cases must have a name when using an evaluation_data_store. ` +
          `Cases at indices ${missing.join(', ')} are missing names.`,
      )
    }
    const names = this._cases.map((evaluationCase) => evaluationCase.name)
    if (new Set(names).size !== names.length) {
      throw new Error('All case names must be unique when using an evaluation_data_store.')
    }
  }
}

function caseToEvaluationData<Input, Output>(evaluationCase: Case<Input, Output>): EvaluationData<Input, Output> {
  return {
    name: evaluationCase.name,
    input: evaluationCase.input,
    expectedOutput: evaluationCase.expectedOutput,
    expectedAssertion: evaluationCase.expectedAssertion,
    expectedTrajectory: evaluationCase.expectedTrajectory,
    expectedInteractions: evaluationCase.expectedInteractions,
    expectedEnvironmentState: evaluationCase.expectedEnvironmentState,
    metadata: evaluationCase.metadata,
  }
}

function isTaskOutput<Input, Output>(value: unknown): value is TaskOutput<Output, Input> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isAsyncFunction(fn: unknown): boolean {
  return typeof fn === 'function' && fn.constructor?.name === 'AsyncFunction'
}

function toCamelOptions(value: Record<string, any>): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value)) {
    if (key === 'evaluator_type' || key === 'evaluatorType') continue
    const camel = key.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase())
    // model_id maps to the `model` constructor parameter
    result[camel === 'modelId' ? 'model' : camel] = item
  }
  return result
}
