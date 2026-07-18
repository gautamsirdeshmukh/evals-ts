/** Tests for `strands-evals validate`. */

import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { main } from '../main.js'
import { buildCliFixtures, type CliFixtures } from '../__fixtures__/conftest.js'

const FIXTURES = new URL('../__fixtures__/', import.meta.url).pathname

let fixtures: CliFixtures
let out: string
let err: string

beforeEach(async () => {
  fixtures = await buildCliFixtures()
  out = ''
  err = ''
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
    out += String(chunk)
    return true
  })
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => {
    err += String(chunk)
    return true
  })
})

afterEach(async () => {
  vi.restoreAllMocks()
  await fixtures.cleanup()
})

describe('validate', () => {
  test('test_validate_valid_experiment_rich', async () => {
    const exitCode = await main(['--rich', 'validate', fixtures.experimentFile])
    expect(exitCode).toBe(0)
    expect(err).toContain('1 case')
    expect(err).toContain('OutputEvaluator')
  })

  test('test_validate_valid_experiment_json', async () => {
    const exitCode = await main(['--json', 'validate', fixtures.experimentFile])
    expect(exitCode).toBe(0)
    const payload = JSON.parse(out)
    expect(payload).toEqual({
      experiment_file: fixtures.experimentFile,
      case_count: 1,
      evaluator_count: 1,
      evaluators: ['OutputEvaluator'],
      valid: true,
    })
  })

  test('test_validate_missing_file_exits_2', async () => {
    const missing = join(fixtures.dir, 'nope.json')
    const exitCode = await main(['validate', missing])
    expect(exitCode).toBe(2)
    expect(err.toLowerCase()).toContain('error')
  })

  test('test_validate_malformed_json_exits_2', async () => {
    const bad = join(fixtures.dir, 'bad.json')
    await writeFile(bad, '{not json', 'utf8')
    const exitCode = await main(['validate', bad])
    expect(exitCode).toBe(2)
    expect(err.toLowerCase()).toContain('error')
  })

  test('test_validate_custom_evaluator', async () => {
    // validate also accepts --custom-evaluator.
    const tweaked = join(fixtures.dir, 'experiment.json')
    await writeFile(
      tweaked,
      JSON.stringify({
        cases: [{ input: 'x', expected_output: 'y' }],
        evaluators: [{ evaluator_type: 'AlwaysPasses' }],
      }),
      'utf8',
    )
    const exitCode = await main([
      '--json',
      'validate',
      tweaked,
      '--custom-evaluator',
      `${FIXTURES}evaluators:AlwaysPasses`,
    ])
    expect(exitCode).toBe(0)
    const payload = JSON.parse(out)
    expect(payload.evaluators).toEqual(['AlwaysPasses'])
  })

  test('test_validate_unknown_evaluator_exits_3', async () => {
    // A serialized experiment referring to an unknown evaluator type raises a plain
    // Error inside Experiment.fromDict; the CLI maps it to exit 3.
    const bad = join(fixtures.dir, 'bad.json')
    await writeFile(
      bad,
      JSON.stringify({
        cases: [{ input: 'x', expected_output: 'y' }],
        evaluators: [{ evaluator_type: 'DoesNotExist' }],
      }),
      'utf8',
    )
    const exitCode = await main(['validate', bad])
    expect(exitCode).toBe(3)
    expect(err).toContain('DoesNotExist')
  })
})
