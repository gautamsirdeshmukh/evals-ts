#!/usr/bin/env node
/**
 * Executable entry point for the `strands-evals` console script.
 *
 * Mirrors Python's `strands_evals.cli.__main__`, which delegates to `main`.
 */

import { EXIT_RUNTIME_ERROR } from './common.js'
import { main } from './main.js'

main().then(
  (code) => {
    process.exitCode = code
  },
  (error: unknown) => {
    process.stderr.write(`strands-evals: error: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = EXIT_RUNTIME_ERROR
  },
)
