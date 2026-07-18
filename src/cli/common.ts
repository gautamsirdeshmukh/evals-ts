/** Shared CLI helpers: exit codes, format/verbosity handling, error mapping. */

import { EntryPointError } from './entrypoint.js'

export const EXIT_OK = 0
export const EXIT_FAILURES = 1
export const EXIT_BAD_INPUT = 2
export const EXIT_RUNTIME_ERROR = 3

/** Parsed global/command arguments shared by every subcommand. */
export interface CommonArgs {
  format?: 'json' | 'rich'
  verbose?: number
  debug?: boolean
}

/**
 * Resolve the effective output format.
 *
 * Explicit `--json`/`--rich` always win. Otherwise default to `rich`
 * when stdout is a TTY and `json` when it isn't.
 */
export function resolveFormat(args: CommonArgs): 'json' | 'rich' {
  if (args.format != null) {
    return args.format
  }
  return process.stdout.isTTY ? 'rich' : 'json'
}

/** Print an error to stderr; include a stack when `debug` is set. */
export function emitError(message: string, options: { debug?: boolean; error?: unknown } = {}): void {
  process.stderr.write(`strands-evals: error: ${message}\n`)
  if (options.debug && options.error instanceof Error && options.error.stack) {
    process.stderr.write(`${options.error.stack}\n`)
  }
}

/** An error type mapped to `EXIT_BAD_INPUT` (bad user input rather than a runtime failure). */
export class InputError extends Error {}

/**
 * Return true when `error` should map to `EXIT_BAD_INPUT` (2) rather than
 * `EXIT_RUNTIME_ERROR` (3). Mirrors Python's `(FileNotFoundError,
 * json.JSONDecodeError, ValidationError, EntryPointError)` tuple.
 */
export function isBadInputError(error: unknown): boolean {
  return (
    error instanceof InputError ||
    error instanceof EntryPointError ||
    error instanceof SyntaxError ||
    (error instanceof Error && (error as NodeJS.ErrnoException).code === 'ENOENT')
  )
}
