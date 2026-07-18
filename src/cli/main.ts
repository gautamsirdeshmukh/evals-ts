/** Top-level argument parsing and dispatch for `strands-evals`. */

import { EXIT_BAD_INPUT, EXIT_OK, EXIT_RUNTIME_ERROR, emitError, InputError, isBadInputError } from './common.js'
import * as diagnoseCmd from './commands/diagnose.js'
import * as fetchCmd from './commands/fetch.js'
import * as generateCmd from './commands/generate.js'
import * as reportCmd from './commands/report.js'
import * as runCmd from './commands/run.js'
import * as validateCmd from './commands/validate.js'

/** A parsed argument namespace: positional args plus flag values keyed by dest name. */
export interface Namespace {
  [key: string]: unknown
}

const COMMANDS: Record<string, { run(args: Namespace): Promise<number> | number }> = {
  validate: validateCmd,
  report: reportCmd,
  diagnose: diagnoseCmd,
  run: runCmd,
  generate: generateCmd,
  fetch: fetchCmd,
}

/**
 * Entry point for the `strands-evals` console script.
 *
 * Returns the process exit code.
 */
export async function main(argv: string[] | null = null): Promise<number> {
  const args = argv ?? process.argv.slice(2)
  const debug = args.includes('--debug')
  try {
    const { command, rest, globals } = splitCommand(args)
    if (command === null) {
      process.stderr.write(`${USAGE}\n`)
      return EXIT_BAD_INPUT
    }
    const handler = COMMANDS[command]
    if (!handler) {
      throw new InputError(`unknown command '${command}'\n\n${USAGE}`)
    }
    const namespace = { ...globals, ...parseCommand(command, rest) }
    if (namespace.help) {
      process.stderr.write(`${COMMAND_USAGE[command] ?? USAGE}\n`)
      return EXIT_OK
    }
    return await handler.run(namespace)
  } catch (error) {
    emitError(error instanceof Error ? error.message : String(error), { debug, error })
    return isBadInputError(error) ? EXIT_BAD_INPUT : EXIT_RUNTIME_ERROR
  }
}

const USAGE = `usage: strands-evals [--json|--rich] [-v] [--debug] COMMAND ...

Evaluate, diagnose, and inspect Strands Agents experiments.

commands:
  validate   schema-check a serialized experiment file
  report     render an existing EvaluationReport
  diagnose   detect failures and/or analyze root causes for a session
  run        run an experiment against an agent or task callable
  generate   generate a starter Experiment via ExperimentGenerator
  fetch      fetch traces from a provider and emit a Session JSON`

const COMMAND_USAGE: Record<string, string> = {
  validate: 'usage: strands-evals validate EXPERIMENT_FILE [--custom-evaluator MODULE:CLASS]',
  report: 'usage: strands-evals report REPORTS_FILE [--recommendations] [-i] [-o PATH]',
  diagnose:
    'usage: strands-evals diagnose SESSION_FILE [--confidence low|medium|high] [--model ID] [--detect-only|--rca-only] [-o PATH]',
  run: 'usage: strands-evals run [EXPERIMENT_FILE] (--agent MODULE:ATTR | --task MODULE:ATTR) [options]',
  generate: 'usage: strands-evals generate (--context CONTEXT | --experiment EXPERIMENT_FILE) [options]',
  fetch: 'usage: strands-evals fetch (cloudwatch | langfuse | opensearch) --session-id ID [options]',
}

/** Global flags accepted before (or interspersed with) the command token. */
function parseGlobals(tokens: string[]): { globals: Namespace; consumed: Set<number> } {
  const globals: Namespace = {}
  const consumed = new Set<number>()
  tokens.forEach((token, index) => {
    if (token === '--json') {
      globals.format = 'json'
      consumed.add(index)
    } else if (token === '--rich') {
      globals.format = 'rich'
      consumed.add(index)
    } else if (token === '--debug') {
      globals.debug = true
      consumed.add(index)
    } else if (token === '-v' || /^-v+$/.test(token)) {
      globals.verbose = ((globals.verbose as number) ?? 0) + (token.length - 1)
      consumed.add(index)
    } else if (token === '--verbose') {
      globals.verbose = ((globals.verbose as number) ?? 0) + 1
      consumed.add(index)
    } else if (token === '-h' || token === '--help') {
      globals.help = true
      consumed.add(index)
    }
  })
  return { globals, consumed }
}

/** Locate the command token, returning it plus the surrounding globals and remaining args. */
function splitCommand(argv: string[]): { command: string | null; rest: string[]; globals: Namespace } {
  const { globals, consumed } = parseGlobals(argv)
  for (let index = 0; index < argv.length; index += 1) {
    if (consumed.has(index)) continue
    const token = argv[index]!
    if (token.startsWith('-')) {
      throw new InputError(`unknown global option '${token}'`)
    }
    const rest = argv.slice(index + 1).filter((_, i) => !consumed.has(index + 1 + i))
    return { command: token, rest, globals }
  }
  if (globals.help) return { command: null, rest: [], globals }
  return { command: null, rest: [], globals }
}

/** Flag specifications per command, matching the Python argparse definitions. */
interface FlagSpec {
  /** dest name (snake_case, matching Python attribute). */
  dest: string
  /** long option, e.g. "--custom-evaluator". */
  long: string
  /** optional short alias, e.g. "-o". */
  short?: string
  /** true if the flag is a boolean store_true. */
  boolean?: boolean
  /** true if the flag is repeatable (append). */
  append?: boolean
}

const COMMAND_FLAGS: Record<string, FlagSpec[]> = {
  validate: [{ dest: 'custom_evaluator', long: '--custom-evaluator', append: true }],
  report: [
    { dest: 'recommendations', long: '--recommendations', boolean: true },
    { dest: 'interactive', long: '--interactive', short: '-i', boolean: true },
    { dest: 'output', long: '--output', short: '-o' },
  ],
  diagnose: [
    { dest: 'confidence', long: '--confidence' },
    { dest: 'model', long: '--model' },
    { dest: 'detect_only', long: '--detect-only', boolean: true },
    { dest: 'rca_only', long: '--rca-only', boolean: true },
    { dest: 'output', long: '--output', short: '-o' },
  ],
  run: [
    { dest: 'input', long: '--input' },
    { dest: 'input_file', long: '--input-file' },
    { dest: 'name', long: '--name' },
    { dest: 'expected_output', long: '--expected-output' },
    { dest: 'rubric', long: '--rubric' },
    { dest: 'evaluator', long: '--evaluator', append: true },
    { dest: 'agent', long: '--agent' },
    { dest: 'task', long: '--task' },
    { dest: 'trace_attributes', long: '--trace-attributes', append: true },
    { dest: 'max_workers', long: '--max-workers' },
    { dest: 'data_store', long: '--data-store' },
    { dest: 'diagnose', long: '--diagnose' },
    { dest: 'confidence', long: '--confidence' },
    { dest: 'custom_evaluator', long: '--custom-evaluator', append: true },
    { dest: 'fail_on', long: '--fail-on' },
    { dest: 'exit_zero', long: '--exit-zero', boolean: true },
    { dest: 'output', long: '--output', short: '-o' },
    { dest: 'display', long: '--display', boolean: true },
    { dest: 'interactive', long: '--interactive', short: '-i', boolean: true },
  ],
  generate: [
    { dest: 'context', long: '--context' },
    { dest: 'experiment', long: '--experiment' },
    { dest: 'num_cases', long: '--num-cases' },
    { dest: 'task_description', long: '--task-description' },
    { dest: 'num_topics', long: '--num-topics' },
    { dest: 'evaluator', long: '--evaluator' },
    { dest: 'extra_information', long: '--extra-information' },
    { dest: 'custom_evaluator', long: '--custom-evaluator', append: true },
    { dest: 'model', long: '--model' },
    { dest: 'output', long: '--output', short: '-o' },
  ],
  // fetch flags are provider-specific and parsed within the fetch command.
  fetch: [
    { dest: 'session_id', long: '--session-id' },
    { dest: 'region', long: '--region' },
    { dest: 'log_group', long: '--log-group' },
    { dest: 'agent_name', long: '--agent-name' },
    { dest: 'lookback_days', long: '--lookback-days' },
    { dest: 'host', long: '--host' },
    { dest: 'timeout', long: '--timeout' },
    { dest: 'index', long: '--index' },
    { dest: 'username', long: '--username' },
    { dest: 'password', long: '--password' },
    { dest: 'verify_certs', long: '--verify-certs', boolean: true },
    { dest: 'no_verify_certs', long: '--no-verify-certs', boolean: true },
    { dest: 'output', long: '--output', short: '-o' },
  ],
}

/** Parse a command's tokens into a namespace using its flag spec. */
function parseCommand(command: string, tokens: string[]): Namespace {
  const specs = COMMAND_FLAGS[command] ?? []
  const byLong = new Map(specs.map((spec) => [spec.long, spec]))
  const byShort = new Map(specs.filter((spec) => spec.short).map((spec) => [spec.short!, spec]))
  const namespace: Namespace = {}
  const positional: string[] = []

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!
    // Re-consume global flags that appear after the command token.
    if (token === '--json') {
      namespace.format = 'json'
      continue
    }
    if (token === '--rich') {
      namespace.format = 'rich'
      continue
    }
    if (token === '--debug') {
      namespace.debug = true
      continue
    }
    if (token === '--verbose' || token === '-v' || /^-v+$/.test(token)) {
      namespace.verbose = ((namespace.verbose as number) ?? 0) + (token.startsWith('--') ? 1 : token.length - 1)
      continue
    }
    if (token === '-h' || token === '--help') {
      namespace.help = true
      continue
    }

    if (token.startsWith('--')) {
      const eq = token.indexOf('=')
      const name = eq < 0 ? token : token.slice(0, eq)
      const spec = byLong.get(name)
      if (!spec) throw new InputError(`unknown option '${name}'`)
      if (spec.boolean) {
        if (eq >= 0) throw new InputError(`${name} does not take a value`)
        namespace[spec.dest] = true
        continue
      }
      const value = eq >= 0 ? token.slice(eq + 1) : tokens[++index]
      if (value === undefined) throw new InputError(`argument ${name}: expected one argument`)
      applyFlag(namespace, spec, value)
      continue
    }
    if (token.startsWith('-') && token !== '-') {
      const spec = byShort.get(token)
      if (!spec) throw new InputError(`unknown option '${token}'`)
      if (spec.boolean) {
        namespace[spec.dest] = true
        continue
      }
      const value = tokens[++index]
      if (value === undefined) throw new InputError(`argument ${token}: expected one argument`)
      applyFlag(namespace, spec, value)
      continue
    }
    positional.push(token)
  }

  namespace._positional = positional
  return namespace
}

function applyFlag(namespace: Namespace, spec: FlagSpec, value: string): void {
  if (spec.append) {
    const current = (namespace[spec.dest] as string[] | undefined) ?? []
    current.push(value)
    namespace[spec.dest] = current
    return
  }
  namespace[spec.dest] = value
}
