/** Tests for `strands-evals generate`. */

import { readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Case } from '../../case.js'
import { OutputEvaluator } from '../../evaluators/output-evaluator.js'
import { Experiment } from '../../experiment.js'
import { ExperimentGenerator } from '../../generators/index.js'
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

function experimentWith(numCases = 2, evaluator = false): Experiment {
  const cases = Array.from(
    { length: numCases },
    (_, i) => new Case<string, string>({ name: `c${i}`, input: `q${i}`, expectedOutput: `a${i}` }),
  )
  const evaluators = evaluator ? [new OutputEvaluator({ rubric: 'generated rubric' })] : []
  return new Experiment({ cases, evaluators })
}

describe('generate', () => {
  test('test_generate_writes_to_stdout', async () => {
    const fromContext = vi.spyOn(ExperimentGenerator.prototype, 'fromContext').mockResolvedValue(experimentWith(3))
    const exitCode = await main(['generate', '--context', 'ctx', '--num-cases', '3'])

    expect(exitCode).toBe(0)
    const payload = JSON.parse(out)
    expect(payload.cases).toHaveLength(3)
    expect(err).toContain('generated 3 case(s)')
    expect(fromContext).toHaveBeenCalledOnce()
  })

  test('test_generate_writes_to_file_via_to_file', async () => {
    const outPath = join(fixtures.dir, 'experiment_gen.json')
    vi.spyOn(ExperimentGenerator.prototype, 'fromContext').mockResolvedValue(experimentWith(1, true))
    const exitCode = await main([
      'generate',
      '--context',
      'ctx',
      '--num-cases',
      '1',
      '--evaluator',
      'OutputEvaluator',
      '-o',
      outPath,
    ])

    expect(exitCode).toBe(0)
    const payload = JSON.parse(await readFile(outPath, 'utf8'))
    expect(payload.cases).toHaveLength(1)
    expect(payload.evaluators[0].evaluator_type).toBe('OutputEvaluator')
    expect(err).toContain('1 case(s), 1 evaluator(s)')
    // Stdout is empty when -o is set.
    expect(out).toBe('')
  })

  test('test_generate_to_file_appends_json_extension', async () => {
    const outPath = join(fixtures.dir, 'experiment_noext') // no extension
    vi.spyOn(ExperimentGenerator.prototype, 'fromContext').mockResolvedValue(experimentWith(1))
    const exitCode = await main(['generate', '--context', 'ctx', '-o', outPath])

    expect(exitCode).toBe(0)
    // Experiment.toFile appends .json automatically.
    expect(existsSync(`${outPath}.json`)).toBe(true)
  })

  test('test_generate_passes_through_args', async () => {
    const fromContext = vi
      .spyOn(ExperimentGenerator.prototype, 'fromContext')
      .mockResolvedValue(experimentWith(2, true))
    const exitCode = await main([
      'generate',
      '--context',
      'ctx',
      '--num-cases',
      '2',
      '--task-description',
      'answer factual qs',
      '--num-topics',
      '3',
      '--evaluator',
      'TrajectoryEvaluator',
      '--model',
      'anthropic.claude-test',
    ])

    expect(exitCode).toBe(0)
    const [context, taskDescription, options] = fromContext.mock.calls[0]!
    expect(context).toBe('ctx')
    expect(taskDescription).toBe('answer factual qs')
    expect(options!.numCases).toBe(2)
    expect(options!.numTopics).toBe(3)
    expect((options!.evaluator as { name: string }).name).toBe('TrajectoryEvaluator')
  })

  test('test_generate_unknown_evaluator_choice_exits_2', async () => {
    // argparse rejects --evaluator values outside the supported set.
    const exitCode = await main(['generate', '--context', 'ctx', '--evaluator', 'Helpfulness'])
    expect(exitCode).toBe(2)
  })

  test('test_generate_missing_source_exits_2', async () => {
    // argparse requires exactly one of --context / --experiment.
    const exitCode = await main(['generate'])
    expect(exitCode).toBe(2)
  })

  test('test_generate_context_and_experiment_mutually_exclusive', async () => {
    const src = join(fixtures.dir, 'src.json')
    await (await import('node:fs/promises')).writeFile(src, '{}', 'utf8')
    const exitCode = await main(['generate', '--context', 'ctx', '--experiment', src])
    expect(exitCode).toBe(2)
  })

  test('test_generate_from_experiment_calls_from_experiment_async', async () => {
    const fromExperiment = vi
      .spyOn(ExperimentGenerator.prototype, 'fromExperiment')
      .mockResolvedValue(experimentWith(4, true))
    const exitCode = await main([
      'generate',
      '--experiment',
      fixtures.experimentFile,
      '--num-cases',
      '4',
      '--task-description',
      'rephrased task',
    ])

    expect(exitCode).toBe(0)
    expect(fromExperiment).toHaveBeenCalledOnce()
    const [sourceExperiment, taskDescription, options] = fromExperiment.mock.calls[0]!
    expect(sourceExperiment).toBeInstanceOf(Experiment)
    expect(taskDescription).toBe('rephrased task')
    expect(options!.numCases).toBe(4)
    expect(options!.extraInformation).toBeUndefined()
    const payload = JSON.parse(out)
    expect(payload.cases).toHaveLength(4)
  })

  test('test_generate_extra_information_passed_through', async () => {
    const fromExperiment = vi
      .spyOn(ExperimentGenerator.prototype, 'fromExperiment')
      .mockResolvedValue(experimentWith(1))
    const exitCode = await main([
      'generate',
      '--experiment',
      fixtures.experimentFile,
      '--extra-information',
      'Use a friendly tone.',
    ])

    expect(exitCode).toBe(0)
    expect(fromExperiment.mock.calls[0]![2]!.extraInformation).toBe('Use a friendly tone.')
  })

  test('test_generate_experiment_rejects_evaluator', async () => {
    // --evaluator only applies to --context; rejected with --experiment.
    const exitCode = await main(['generate', '--experiment', fixtures.experimentFile, '--evaluator', 'OutputEvaluator'])
    expect(exitCode).toBe(2)
    expect(err).toContain('--evaluator')
  })

  test('test_generate_experiment_rejects_num_topics', async () => {
    const exitCode = await main(['generate', '--experiment', fixtures.experimentFile, '--num-topics', '3'])
    expect(exitCode).toBe(2)
    expect(err).toContain('--num-topics')
  })

  test('test_generate_extra_information_requires_experiment', async () => {
    const exitCode = await main(['generate', '--context', 'ctx', '--extra-information', 'more'])
    expect(exitCode).toBe(2)
    expect(err).toContain('--extra-information')
  })

  test('test_generate_custom_evaluator_requires_experiment', async () => {
    // --custom-evaluator only applies to --experiment; rejected with --context.
    const exitCode = await main([
      'generate',
      '--context',
      'ctx',
      '--custom-evaluator',
      `${FIXTURES}evaluators:AlwaysPasses`,
    ])
    expect(exitCode).toBe(2)
    expect(err).toContain('--custom-evaluator')
  })

  test('test_generate_experiment_missing_source_exits_2', async () => {
    const exitCode = await main(['generate', '--experiment', join(fixtures.dir, 'missing.json')])
    expect(exitCode).toBe(2)
    expect(err.toLowerCase()).toContain('error')
  })
})
