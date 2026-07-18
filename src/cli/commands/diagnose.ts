/** `strands-evals diagnose` — failure detection and/or root cause analysis. */

import * as detectors from '../../detectors/index.js'
import type { RCAOutput } from '../../types/detector.js'
import { ConfidenceLevel, DiagnosisResult, FailureOutput } from '../../types/detector.js'
import { sessionFromJSON } from '../../types/trace.js'
import { EXIT_OK, InputError, resolveFormat, type CommonArgs } from '../common.js'
import { readTextInput, writeTextOutput } from '../io.js'
import type { Namespace } from '../main.js'

function parseConfidence(value: string): ConfidenceLevel {
  if (!Object.values(ConfidenceLevel).includes(value as ConfidenceLevel)) {
    throw new InputError('--confidence must be low, medium, or high')
  }
  return value as ConfidenceLevel
}

export async function run(args: Namespace): Promise<number> {
  const positional = (args._positional as string[]) ?? []
  if (positional.length !== 1) {
    throw new InputError('usage: strands-evals diagnose SESSION_FILE [--detect-only|--rca-only]')
  }
  if (args.detect_only && args.rca_only) {
    // argparse rejects --detect-only and --rca-only together; map to bad input.
    throw new InputError('argument --rca-only: not allowed with argument --detect-only')
  }

  const raw = await readTextInput(positional[0]!)
  const session = sessionFromJSON(JSON.parse(raw))

  const confidence = parseConfidence((args.confidence as string | undefined) ?? ConfidenceLevel.Low)
  const model = (args.model as string | undefined) ?? null

  let result: DiagnosisResult | FailureOutput | RCAOutput
  if (args.detect_only) {
    result = await detectors.detectFailures(session, { confidenceThreshold: confidence, model })
  } else if (args.rca_only) {
    result = await detectors.analyzeRootCause(session, { model })
  } else {
    result = await detectors.diagnoseSession(session, { model, confidenceThreshold: confidence })
  }

  const output = (args.output as string | undefined) ?? null
  const fmt = resolveFormat(args as CommonArgs)
  if (fmt === 'json' || output !== null) {
    await writeTextOutput(`${JSON.stringify(result.toJSON(), null, 2)}`, output)
  } else {
    renderResult(result)
    // Always also emit a one-line summary on stderr for scripting.
    if (result instanceof DiagnosisResult) {
      process.stderr.write(
        `diagnosis: ${result.failures.length} failure(s), ${result.rootCauses.length} root cause(s)\n`,
      )
    } else if (result instanceof FailureOutput) {
      process.stderr.write(`failures: ${result.failures.length}\n`)
    } else {
      process.stderr.write(`root_causes: ${result.rootCauses.length}\n`)
    }
  }

  return EXIT_OK
}

/** Render a diagnosis result to the console via a simple table. */
function renderResult(result: DiagnosisResult | FailureOutput | RCAOutput): void {
  if (result instanceof DiagnosisResult) {
    process.stdout.write(`Diagnosis for session ${result.sessionId}\n`)
    if (result.failures.length === 0) {
      process.stdout.write('No failures detected.\n')
      return
    }
    console.table(result.failures.map((failure) => failure.toJSON()))
    if (result.rootCauses.length > 0) {
      console.table(result.rootCauses.map((rca) => rca.toJSON()))
    }
  } else if (result instanceof FailureOutput) {
    process.stdout.write(`Failures for session ${result.sessionId}\n`)
    if (result.failures.length === 0) {
      process.stdout.write('No failures detected.\n')
      return
    }
    console.table(result.failures.map((failure) => failure.toJSON()))
  } else {
    if (result.rootCauses.length === 0) {
      process.stdout.write('No root causes produced.\n')
      return
    }
    console.table(result.rootCauses.map((rca) => rca.toJSON()))
  }
}
