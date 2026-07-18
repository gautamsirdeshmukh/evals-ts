/** `strands-evals run` — execute an experiment against an agent or task callable. */

import { Case } from '../../case.js'
import { CollapsibleTableReportDisplay } from '../../display/display-console.js'
import { Contains, Equals, type Evaluator } from '../../evaluators/index.js'
import { OutputEvaluator } from '../../evaluators/output-evaluator.js'
import { Experiment, type EvaluationTask } from '../../experiment.js'
import { LocalFileTaskResultStore } from '../../local-file-task-result-store.js'
import { ConfidenceLevel, DiagnosisConfig, DiagnosisTrigger } from '../../types/detector.js'
import type { EvaluationReport } from '../../types/evaluation-report.js'
import { EvaluationReport as EvaluationReportClass } from '../../types/evaluation-report.js'
import { EvaluationLevel } from '../../types/trace.js'
import { synthesizeTaskFunction } from '../agent-task.js'
import {
  EXIT_BAD_INPUT,
  EXIT_FAILURES,
  EXIT_OK,
  emitError,
  InputError,
  resolveFormat,
  type CommonArgs,
} from '../common.js'
import {
  EntryPointError,
  resolveAgent,
  resolveCustomEvaluators,
  resolveEvaluatorSpec,
  resolveTask,
} from '../entrypoint.js'
import { readTextInput, writeTextOutput } from '../io.js'
import type { Namespace } from '../main.js'

/**
 * Mutable dependency holder so tests can substitute the display renderer, mirroring Python's
 * `monkeypatch.setattr(run_module, "CollapsibleTableReportDisplay", ...)`.
 */
export const deps = { CollapsibleTableReportDisplay }

const TRACE_DEPENDENT_LEVELS = new Set([EvaluationLevel.Session, EvaluationLevel.Trace, EvaluationLevel.ToolCall])

/** Parse a `KEY=VALUE` pair from a `--trace-attributes` argument. */
function parseTraceAttribute(raw: string): [string, string] {
  if (!raw.includes('=')) {
    throw new InputError(`--trace-attributes value must be KEY=VALUE, got '${raw}'`)
  }
  const separator = raw.indexOf('=')
  const key = raw.slice(0, separator)
  const value = raw.slice(separator + 1)
  if (!key) {
    throw new InputError(`--trace-attributes KEY may not be empty (got '${raw}')`)
  }
  return [key, value]
}

/** Parse `--fail-on={any|none|threshold:0.X}` into `[mode, threshold]`. */
function parseFailOn(raw: string): [string, number | null] {
  if (raw === 'any' || raw === 'none') {
    return [raw, null]
  }
  if (raw.startsWith('threshold:')) {
    const threshold = Number(raw.slice('threshold:'.length))
    if (Number.isNaN(threshold)) {
      throw new InputError(`invalid threshold in '${raw}'`)
    }
    if (!(threshold >= 0.0 && threshold <= 1.0)) {
      throw new InputError(`threshold in '${raw}' must be between 0.0 and 1.0`)
    }
    return ['threshold', threshold]
  }
  throw new InputError(`--fail-on must be 'any', 'none', or 'threshold:0.X' (got '${raw}')`)
}

function buildDiagnosisConfig(args: Namespace): DiagnosisConfig | null {
  if (args.diagnose == null) {
    return null
  }
  if (args.diagnose !== DiagnosisTrigger.OnFailure && args.diagnose !== DiagnosisTrigger.Always) {
    throw new InputError('--diagnose must be on_failure or always')
  }
  return new DiagnosisConfig({
    trigger: args.diagnose as DiagnosisTrigger,
    confidenceThreshold: parseConfidence((args.confidence as string | undefined) ?? ConfidenceLevel.Medium),
  })
}

function parseConfidence(value: string): ConfidenceLevel {
  if (!Object.values(ConfidenceLevel).includes(value as ConfidenceLevel)) {
    throw new InputError('--confidence must be low, medium, or high')
  }
  return value as ConfidenceLevel
}

/** Return the names of ad-hoc flags the user actually provided. */
function adHocFlagsSet(args: Namespace): string[] {
  const set: string[] = []
  if (args.input != null) set.push('--input')
  if (args.input_file != null) set.push('--input-file')
  if (args.name != null) set.push('--name')
  if (args.expected_output != null) set.push('--expected-output')
  if (args.rubric != null) set.push('--rubric')
  if (args.evaluator != null && (args.evaluator as string[]).length > 0) set.push('--evaluator')
  return set
}

/** Resolve the case input text from `--input` or `--input-file`. */
async function readInput(args: Namespace): Promise<string> {
  if (args.input != null) {
    return args.input as string
  }
  return readTextInput(args.input_file as string)
}

/** Resolve `--evaluator` specs and apply auto-wiring rules. */
async function buildAdHocEvaluators(args: Namespace): Promise<Evaluator[]> {
  const specs = (args.evaluator as string[] | undefined) ?? []
  const evaluators: Evaluator[] = []
  for (const spec of specs) {
    evaluators.push(await resolveEvaluatorSpec(spec))
  }
  if (evaluators.length === 0) {
    if (args.expected_output != null) {
      evaluators.push(new Contains({ value: args.expected_output as string }))
    }
    if (args.rubric != null) {
      evaluators.push(new OutputEvaluator({ rubric: args.rubric as string }))
    }
  }
  return evaluators
}

/** Reject ad-hoc evaluator/flag combinations that would always misfire. */
function checkAdHocEvaluatorCompat(args: Namespace, evaluators: Evaluator[]): string | null {
  if (args.task != null) {
    const offenders = [
      ...new Set(
        evaluators
          .filter((e) => e.evaluationLevel !== undefined && TRACE_DEPENDENT_LEVELS.has(e.evaluationLevel))
          .map((e) => e.getTypeName()),
      ),
    ].sort()
    if (offenders.length > 0) {
      return (
        `--evaluator ${offenders.join(', ')} requires a Session trajectory; ` +
        `use --agent instead of --task in ad-hoc mode.`
      )
    }
  }

  if (args.expected_output == null) {
    const equalsOffenders = evaluators.filter((e) => e instanceof Equals && e.value === undefined)
    if (equalsOffenders.length > 0) {
      return (
        '--evaluator equals requires --expected-output in ad-hoc mode ' + '(otherwise the comparison is against None).'
      )
    }
  }

  return null
}

/** Return an error string if argument combinations are invalid, else null. */
function validateArgs(args: Namespace): string | null {
  const adHoc = adHocFlagsSet(args)
  const positional = (args._positional as string[]) ?? []
  const experimentFile = positional[0]
  if (experimentFile != null && adHoc.length > 0) {
    const joined = adHoc.join(', ')
    return (
      `EXPERIMENT_FILE and ad-hoc flags (${joined}) are mutually exclusive; ` +
      `either pass an experiment file or use --input + --evaluator/--expected-output.`
    )
  }
  if (experimentFile == null) {
    if (args.input == null && args.input_file == null) {
      return 'EXPERIMENT_FILE or --input/--input-file is required.'
    }
    if (
      (args.evaluator == null || (args.evaluator as string[]).length === 0) &&
      args.expected_output == null &&
      args.rubric == null
    ) {
      return (
        'ad-hoc mode requires --evaluator, --expected-output (auto-wires Contains), ' +
        'or --rubric (auto-wires OutputEvaluator).'
      )
    }
  }
  return null
}

/** Map `--fail-on` to an exit code based on the flattened report. */
function decideExitCode(report: EvaluationReport, failOn: [string, number | null]): number {
  const [mode, threshold] = failOn
  if (mode === 'none') {
    return EXIT_OK
  }
  if (mode === 'any') {
    return report.testPasses.some((passed) => !passed) ? EXIT_FAILURES : EXIT_OK
  }
  // mode === "threshold"
  if (threshold === null) {
    throw new Error('--fail-on=threshold:X requires a numeric threshold')
  }
  return report.overallScore < threshold ? EXIT_FAILURES : EXIT_OK
}

/** Emit the stable per-evaluator summary line on stderr. */
function printSummary(report: EvaluationReport): void {
  const byEval = new Map<string, number[]>()
  const byEvalScores = new Map<string, number[]>()
  report.cases.forEach((evaluationCase, i) => {
    const name = String((evaluationCase as Record<string, unknown>).evaluator ?? 'unknown')
    if (!byEval.has(name)) byEval.set(name, [])
    if (!byEvalScores.has(name)) byEvalScores.set(name, [])
    byEval.get(name)!.push(report.testPasses[i] ? 1 : 0)
    byEvalScores.get(name)!.push(report.scores[i] ?? 0)
  })

  const parts: string[] = ['strands-evals run']
  for (const [name, passes] of byEval) {
    const passed = passes.reduce((a, b) => a + b, 0)
    const total = passes.length
    const scores = byEvalScores.get(name)!
    const avg = scores.length > 0 ? scores.reduce((a, b) => a + b, 0) / scores.length : 0.0
    parts.push(`${name}: ${passed}/${total} passed (${avg.toFixed(2)})`)
  }
  parts.push(`overall: ${report.overallScore.toFixed(2)}`)
  process.stderr.write(`${parts.join(' | ')}\n`)
}

function traceAttrsDict(pairs: [string, string][] | null): Record<string, unknown> {
  if (!pairs || pairs.length === 0) {
    return {}
  }
  const merged: Record<string, unknown> = {}
  for (const [key, value] of pairs) {
    merged[key] = value
  }
  return merged
}

/** Render the flattened report as a table (via the CollapsibleTableReportDisplay). */
function displayExpanded(
  report: EvaluationReport,
  options: { includeRecommendations: boolean; interactive?: boolean },
): void {
  const interactive = options.interactive ?? false
  const items: Record<string, CollapsibleTableReportDisplay['items'][string]> = {}
  for (let i = 0; i < report.scores.length; i += 1) {
    const evaluationCase = (i < report.cases.length ? report.cases[i] : {}) as Record<string, unknown>
    const details: Record<string, unknown> = { name: evaluationCase.name ?? `Test ${i + 1}` }
    if ('evaluator' in evaluationCase) {
      details.evaluator = evaluationCase.evaluator
    }
    details.score = (report.scores[i] ?? 0).toFixed(2)
    details.test_pass = i < report.testPasses.length ? report.testPasses[i] : false
    details.reason = i < report.reasons.length ? report.reasons[i] : ''
    details.input = EvaluationReportClass.formatInputForDisplay(evaluationCase.input)
    details.actual_output = String(evaluationCase.actual_output)
    details.expected_output = String(evaluationCase.expected_output)
    if (options.includeRecommendations) {
      const rec = i < report.recommendations.length ? report.recommendations[i] : null
      if (rec != null) {
        details.recommendation = rec
      }
    }

    items[String(i)] = {
      details,
      detailedResults: (i < report.detailedResults.length ? report.detailedResults[i] : []) ?? [],
      expanded: !interactive,
    }
  }

  new deps.CollapsibleTableReportDisplay(items, report.overallScore).run(!interactive)
}

export async function run(args: Namespace): Promise<number> {
  const positional = (args._positional as string[]) ?? []
  const experimentFile = positional[0] ?? null

  // argparse: exactly one of --agent/--task (required mutually-exclusive group).
  const agentSpec = args.agent as string | undefined
  const taskSpec = args.task as string | undefined
  if ((agentSpec === undefined) === (taskSpec === undefined)) {
    throw new InputError('exactly one of the arguments --agent --task is required')
  }
  // argparse: --input vs --input-file mutual exclusion.
  if (args.input != null && args.input_file != null) {
    throw new InputError('argument --input-file: not allowed with argument --input')
  }

  const failOn = parseFailOn((args.fail_on as string | undefined) ?? 'any')
  // Validate --trace-attributes up front (argparse type= raises during parsing).
  const tracePairs = ((args.trace_attributes as string[] | undefined) ?? []).map(parseTraceAttribute)

  const error = validateArgs(args)
  if (error !== null) {
    emitError(error)
    return EXIT_BAD_INPUT
  }

  const diagnosisConfig = buildDiagnosisConfig(args)

  let experiment: Experiment
  if (experimentFile !== null) {
    const customEvaluators = await resolveCustomEvaluators((args.custom_evaluator as string[]) ?? [])
    const loaded = await Experiment.fromFile(experimentFile, customEvaluators)
    experiment = new Experiment({
      cases: loaded.cases,
      evaluators: loaded.evaluators,
      ...(diagnosisConfig && { diagnosisConfig }),
    })
  } else {
    let evaluators: Evaluator[]
    try {
      evaluators = await buildAdHocEvaluators(args)
    } catch (e) {
      if (e instanceof EntryPointError) {
        emitError(e.message)
        return EXIT_BAD_INPUT
      }
      throw e
    }
    const compatError = checkAdHocEvaluatorCompat(args, evaluators)
    if (compatError !== null) {
      emitError(compatError)
      return EXIT_BAD_INPUT
    }
    const evaluationCase = new Case<string, string>({
      name: (args.name as string | undefined) ?? 'ad_hoc',
      input: await readInput(args),
      expectedOutput: (args.expected_output as string | undefined) ?? null,
    })
    experiment = new Experiment({
      cases: [evaluationCase],
      evaluators,
      ...(diagnosisConfig && { diagnosisConfig }),
    })
  }

  let taskFunction: EvaluationTask<unknown, unknown>
  if (agentSpec !== undefined) {
    const entry = await resolveAgent(agentSpec)
    taskFunction = synthesizeTaskFunction(entry, traceAttrsDict(tracePairs)) as EvaluationTask<unknown, unknown>
  } else {
    const entry = await resolveTask(taskSpec!)
    taskFunction = entry.obj as EvaluationTask<unknown, unknown>
  }

  const dataStore = args.data_store ? new LocalFileTaskResultStore(args.data_store as string) : undefined

  const report = await experiment.runEvaluationsAsync(taskFunction, {
    maxWorkers: positiveInt(args.max_workers, 1),
    ...(dataStore && { evaluationDataStore: dataStore }),
  })

  const output = (args.output as string | undefined) ?? null
  if (output !== null) {
    await writeTextOutput(`${JSON.stringify(report.toJSON(), null, 2)}`, output)
  }

  if (args.display || args.interactive) {
    displayExpanded(report, {
      includeRecommendations: args.diagnose != null,
      interactive: Boolean(args.interactive),
    })
  } else if (output === null) {
    const fmt = resolveFormat(args as CommonArgs)
    if (fmt === 'json') {
      process.stdout.write(`${JSON.stringify(report.toJSON(), null, 2)}\n`)
    }
  }

  printSummary(report)

  if (args.exit_zero) {
    return EXIT_OK
  }
  return decideExitCode(report, failOn)
}

function positiveInt(value: unknown, fallback: number): number {
  if (value === undefined) return fallback
  const n = Number(value)
  if (!Number.isInteger(n) || n < 1) throw new InputError('--max-workers must be a positive integer')
  return n
}
