/** `strands-evals generate` — synthesize an Experiment via ExperimentGenerator. */

import { z } from 'zod'
import { InteractionsEvaluator, OutputEvaluator, TrajectoryEvaluator, type Evaluator } from '../../evaluators/index.js'
import { Experiment } from '../../experiment.js'
import { ExperimentGenerator } from '../../generators/index.js'
import { EXIT_BAD_INPUT, EXIT_OK, InputError, emitError } from '../common.js'
import { resolveCustomEvaluators } from '../entrypoint.js'
import { writeTextOutput } from '../io.js'
import type { Namespace } from '../main.js'

type EvaluatorConstructor = new (options?: any) => Evaluator

/**
 * `ExperimentGenerator.constructEvaluator` only supports these three. The CLI
 * restricts `--evaluator` to the same set so users get a fast, CLI-flavored
 * error instead of a deep error from the generator.
 */
const GENERATOR_EVALUATORS: Record<string, EvaluatorConstructor> = {
  OutputEvaluator,
  TrajectoryEvaluator,
  InteractionsEvaluator,
}

/** Return an error string if argument combinations are invalid, else null. */
function validateArgs(args: Namespace): string | null {
  if (args.experiment != null) {
    if (args.evaluator != null) {
      return '--evaluator is not supported with --experiment (evaluators are inherited from the source).'
    }
    if (args.num_topics != null) {
      return '--num-topics is not supported with --experiment (topic planning runs only in --context mode).'
    }
  } else {
    if (args.extra_information != null) {
      return '--extra-information requires --experiment.'
    }
    if (args.custom_evaluator != null && (args.custom_evaluator as string[]).length > 0) {
      return '--custom-evaluator requires --experiment.'
    }
  }
  return null
}

function positiveInt(value: unknown, fallback: number): number {
  if (value === undefined) return fallback
  const n = Number(value)
  if (!Number.isInteger(n)) throw new InputError(`expected an integer, got '${String(value)}'`)
  return n
}

export async function run(args: Namespace): Promise<number> {
  const positional = (args._positional as string[]) ?? []
  if (positional.length > 0) {
    throw new InputError('usage: strands-evals generate (--context CONTEXT | --experiment EXPERIMENT_FILE)')
  }
  const contextValue = args.context as string | undefined
  const sourcePath = args.experiment as string | undefined
  // argparse `required=True` mutually-exclusive group: exactly one of --context/--experiment.
  if ((contextValue === undefined) === (sourcePath === undefined)) {
    throw new InputError('exactly one of --context or --experiment is required')
  }

  // argparse `choices` on --evaluator rejects unknown values (exit 2).
  const evaluatorName = args.evaluator as string | undefined
  if (evaluatorName !== undefined && sourcePath === undefined && !GENERATOR_EVALUATORS[evaluatorName]) {
    throw new InputError(
      `argument --evaluator: invalid choice: '${evaluatorName}' (choose from ${Object.keys(GENERATOR_EVALUATORS)
        .sort()
        .map((name) => `'${name}'`)
        .join(', ')})`,
    )
  }

  const error = validateArgs(args)
  if (error !== null) {
    emitError(error)
    return EXIT_BAD_INPUT
  }

  const generator = new ExperimentGenerator({
    inputSchema: z.string(),
    outputSchema: z.string(),
    ...(args.model !== undefined && { model: args.model as string }),
  })

  const numCases = positiveInt(args.num_cases, 5)
  let experiment: Experiment

  if (sourcePath !== undefined) {
    const customEvaluators = await resolveCustomEvaluators((args.custom_evaluator as string[]) ?? [])
    const source = await Experiment.fromFile(sourcePath, customEvaluators)
    experiment = await generator.fromExperiment(source, (args.task_description as string | undefined) ?? '', {
      numCases,
      ...(args.extra_information !== undefined && { extraInformation: args.extra_information as string }),
    })
  } else {
    const evaluatorCls = evaluatorName ? GENERATOR_EVALUATORS[evaluatorName] : undefined
    experiment = await generator.fromContext(contextValue!, (args.task_description as string | undefined) ?? '', {
      numCases,
      ...(args.num_topics !== undefined && { numTopics: positiveInt(args.num_topics, 1) }),
      ...(evaluatorCls && { evaluator: evaluatorCls }),
    })
  }

  const output = (args.output as string | undefined) ?? null
  if (output !== null) {
    // Experiment.toFile enforces a `.json` extension and writes via toJSON().
    await experiment.toFile(output)
  } else {
    await writeTextOutput(`${JSON.stringify(experiment.toJSON(), null, 2)}`, null)
  }

  process.stderr.write(`generated ${experiment.cases.length} case(s), ${experiment.evaluators.length} evaluator(s)\n`)
  return EXIT_OK
}
