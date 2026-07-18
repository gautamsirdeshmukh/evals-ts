/** `strands-evals validate` — schema-check a serialized experiment. */

import { Experiment } from '../../experiment.js'
import { EXIT_OK, InputError, resolveFormat, type CommonArgs } from '../common.js'
import { resolveCustomEvaluators } from '../entrypoint.js'
import type { Namespace } from '../main.js'

export async function run(args: Namespace): Promise<number> {
  const positional = (args._positional as string[]) ?? []
  if (positional.length !== 1) {
    throw new InputError('usage: strands-evals validate EXPERIMENT_FILE [--custom-evaluator MODULE:CLASS]')
  }
  const experimentFile = positional[0]!

  const customEvaluators = await resolveCustomEvaluators((args.custom_evaluator as string[]) ?? [])
  const experiment = await Experiment.fromFile(experimentFile, customEvaluators)

  const caseCount = experiment.cases.length
  const evaluatorNames = experiment.evaluators.map((evaluator) => evaluator.getName())

  const fmt = resolveFormat(args as CommonArgs)
  if (fmt === 'json') {
    const payload = {
      experiment_file: experimentFile,
      case_count: caseCount,
      evaluator_count: evaluatorNames.length,
      evaluators: evaluatorNames,
      valid: true,
    }
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`)
  } else {
    const evalList = evaluatorNames.length > 0 ? evaluatorNames.join(', ') : '(none)'
    process.stderr.write(`valid: ${caseCount} case(s), ${evaluatorNames.length} evaluator(s) [${evalList}]\n`)
  }

  return EXIT_OK
}
