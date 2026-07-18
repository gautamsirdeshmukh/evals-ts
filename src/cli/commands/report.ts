/** `strands-evals report` — render or dump an existing EvaluationReport. */

import { EvaluationReport } from '../../types/evaluation-report.js'
import { EXIT_OK, InputError, resolveFormat, type CommonArgs } from '../common.js'
import { readTextInput, writeTextOutput } from '../io.js'
import type { Namespace } from '../main.js'

export async function run(args: Namespace): Promise<number> {
  const positional = (args._positional as string[]) ?? []
  if (positional.length !== 1) {
    throw new InputError('usage: strands-evals report REPORTS_FILE [--recommendations] [-i] [-o PATH]')
  }
  const reportsFile = positional[0]!

  const raw = await readTextInput(reportsFile)
  const report = EvaluationReport.fromJSON(JSON.parse(raw))

  const output = (args.output as string | undefined) ?? null
  const recommendations = Boolean(args.recommendations)

  // `-o PATH` always writes JSON to disk regardless of --interactive/--rich.
  if (output !== null) {
    await writeTextOutput(`${JSON.stringify(report.toJSON(), null, 2)}`, output)
    return EXIT_OK
  }

  // --interactive forces the interactive rich path (runDisplay), overriding an explicit --json.
  if (args.interactive) {
    report.runDisplay({ includeRecommendations: recommendations })
    return EXIT_OK
  }

  const fmt = resolveFormat(args as CommonArgs)
  if (fmt === 'json') {
    await writeTextOutput(`${JSON.stringify(report.toJSON(), null, 2)}`, null)
  } else {
    report.display({ includeRecommendations: recommendations })
  }

  return EXIT_OK
}
