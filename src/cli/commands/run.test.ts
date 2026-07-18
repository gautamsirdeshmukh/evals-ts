/** Tests for `strands-evals run`. */

import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import type * as StrandsSdk from '@strands-agents/sdk'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { main } from '../main.js'
import { buildCliFixtures, type CliFixtures } from '../__fixtures__/conftest.js'
import * as runModule from './run.js'

// The experiment fixture's OutputEvaluator would call a real model. Mock the SDK Agent so its
// `invoke` fails fast; Experiment's per-evaluator error isolation records a failed result, matching
// the Python smoke tests which rely on the same isolation (no live model in the test environment).
// The subclassable `Agent` is preserved so `classifyAgent`'s `instanceof` checks still work; the CLI
// fixtures use their own non-SDK CallableAgent shape and are unaffected.
vi.mock('@strands-agents/sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof StrandsSdk>()
  class MockAgent extends (actual.Agent as unknown as new (...args: unknown[]) => object) {
    async invoke(): Promise<never> {
      throw new Error('model unavailable in test environment')
    }
  }
  return { ...actual, Agent: MockAgent }
})

const FIXTURES = new URL('../__fixtures__/', import.meta.url).pathname
// Module:attr specs pointing at the co-located TS fixtures.
const TASK_ANSWER = `${FIXTURES}tasks:answer`
const TASK_ANSWER_STRING = `${FIXTURES}tasks:answerString`
const AGENT_BUILD = `${FIXTURES}agents:buildAgent`
const EVAL_ALWAYS_PASSES = `${FIXTURES}evaluators:AlwaysPasses`

let fixtures: CliFixtures
let err: string

beforeEach(async () => {
  fixtures = await buildCliFixtures()
  err = ''
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => {
    err += String(chunk)
    return true
  })
})

afterEach(async () => {
  vi.restoreAllMocks()
  await fixtures.cleanup()
})

/** A fake display renderer capturing the items dict + static flag, like Python's monkeypatch. */
function fakeDisplay(captured: Record<string, unknown>): typeof runModule.deps.CollapsibleTableReportDisplay {
  return class {
    constructor(items: Record<string, unknown>, overallScore: number) {
      captured.items = items
      captured.overallScore = overallScore
    }
    run(staticMode = true): void {
      captured.static = staticMode
    }
  } as unknown as typeof runModule.deps.CollapsibleTableReportDisplay
}

describe('run', () => {
  test('test_run_with_task_smoke', async () => {
    const outPath = join(fixtures.dir, 'reports.json')
    const exitCode = await main([
      '--json',
      'run',
      fixtures.experimentFile,
      '--task',
      TASK_ANSWER,
      '--fail-on',
      'none',
      '-o',
      outPath,
    ])

    expect(exitCode).toBe(0)
    const payload = JSON.parse(await readFile(outPath, 'utf8'))
    expect(payload.cases).toHaveLength(1)
    expect(payload.cases[0].evaluator).toBeTruthy()
    expect(err).toContain('strands-evals run')
    expect(err).toContain('overall:')
  })

  test('test_run_display_flag_renders_with_rows_expanded', async () => {
    const captured: Record<string, unknown> = {}
    const original = runModule.deps.CollapsibleTableReportDisplay
    runModule.deps.CollapsibleTableReportDisplay = fakeDisplay(captured)
    try {
      const exitCode = await main([
        'run',
        fixtures.experimentFile,
        '--task',
        TASK_ANSWER,
        '--fail-on',
        'none',
        '--display',
      ])
      expect(exitCode).toBe(0)
      expect(captured.static).toBe(true)
      const items = captured.items as Record<string, { expanded: boolean; details: Record<string, unknown> }>
      expect(Object.keys(items).length).toBeGreaterThan(0)
      for (const row of Object.values(items)) {
        expect(row.expanded).toBe(true)
        expect('input' in row.details).toBe(true)
        expect('actual_output' in row.details).toBe(true)
        expect('expected_output' in row.details).toBe(true)
      }
    } finally {
      runModule.deps.CollapsibleTableReportDisplay = original
    }
  })

  test('test_run_interactive_renders_collapsed', async () => {
    const captured: Record<string, unknown> = {}
    const original = runModule.deps.CollapsibleTableReportDisplay
    runModule.deps.CollapsibleTableReportDisplay = fakeDisplay(captured)
    try {
      const exitCode = await main([
        'run',
        fixtures.experimentFile,
        '--task',
        TASK_ANSWER,
        '--fail-on',
        'none',
        '--interactive',
      ])
      expect(exitCode).toBe(0)
      expect(captured.static).toBe(false)
      const items = captured.items as Record<string, { expanded: boolean }>
      expect(Object.keys(items).length).toBeGreaterThan(0)
      for (const row of Object.values(items)) {
        expect(row.expanded).toBe(false)
      }
    } finally {
      runModule.deps.CollapsibleTableReportDisplay = original
    }
  })

  test('test_run_display_and_interactive_combined', async () => {
    const captured: Record<string, unknown> = {}
    const original = runModule.deps.CollapsibleTableReportDisplay
    runModule.deps.CollapsibleTableReportDisplay = fakeDisplay(captured)
    try {
      const exitCode = await main([
        'run',
        fixtures.experimentFile,
        '--task',
        TASK_ANSWER,
        '--fail-on',
        'none',
        '--display',
        '-i',
      ])
      expect(exitCode).toBe(0)
      expect(captured.static).toBe(false)
      const items = captured.items as Record<string, { expanded: boolean }>
      for (const row of Object.values(items)) {
        expect(row.expanded).toBe(false)
      }
    } finally {
      runModule.deps.CollapsibleTableReportDisplay = original
    }
  })

  test('test_run_without_display_does_not_render', async () => {
    const calls: unknown[] = []
    const original = runModule.deps.CollapsibleTableReportDisplay
    runModule.deps.CollapsibleTableReportDisplay = class {
      constructor(...args: unknown[]) {
        calls.push(args)
      }
      run(): void {}
    } as unknown as typeof runModule.deps.CollapsibleTableReportDisplay
    try {
      const exitCode = await main([
        '--json',
        'run',
        fixtures.experimentFile,
        '--task',
        TASK_ANSWER,
        '--fail-on',
        'none',
        '-o',
        join(fixtures.dir, 'reports.json'),
      ])
      expect(exitCode).toBe(0)
      expect(calls).toEqual([])
    } finally {
      runModule.deps.CollapsibleTableReportDisplay = original
    }
  })

  test('test_run_with_agent_callable_smoke', async () => {
    const outPath = join(fixtures.dir, 'reports.json')
    const exitCode = await main([
      '--json',
      'run',
      fixtures.experimentFile,
      '--agent',
      AGENT_BUILD,
      '--fail-on',
      'none',
      '-o',
      outPath,
    ])

    expect(exitCode).toBe(0)
    const payload = JSON.parse(await readFile(outPath, 'utf8'))
    expect(payload.cases[0].actual_output).toBe('hello from build_agent')
  })

  test('test_run_requires_agent_or_task', async () => {
    const exitCode = await main(['run', fixtures.experimentFile])
    expect(exitCode).toBe(2)
  })

  test('test_run_agent_and_task_mutually_exclusive', async () => {
    const exitCode = await main(['run', fixtures.experimentFile, '--agent', 'x:y', '--task', 'x:y'])
    expect(exitCode).toBe(2)
  })

  test('test_run_invalid_entry_point_exits_bad_input', async () => {
    const exitCode = await main(['run', fixtures.experimentFile, '--task', 'nonexistent_module_xyz:foo'])
    expect(exitCode).toBe(2)
    expect(err).toContain('cannot import module')
  })

  test('test_run_fail_on_threshold_invalid', async () => {
    const exitCode = await main(['run', fixtures.experimentFile, '--task', TASK_ANSWER, '--fail-on', 'threshold:9.9'])
    expect(exitCode).toBe(2)
  })

  test('test_run_trace_attributes_parsed', async () => {
    const outPath = join(fixtures.dir, 'reports.json')
    const exitCode = await main([
      '--json',
      'run',
      fixtures.experimentFile,
      '--agent',
      AGENT_BUILD,
      '--trace-attributes',
      'foo=bar',
      '--trace-attributes',
      'baz=qux',
      '--fail-on',
      'none',
      '-o',
      outPath,
    ])
    expect(exitCode).toBe(0)
  })

  test('test_run_trace_attributes_malformed', async () => {
    const exitCode = await main([
      'run',
      fixtures.experimentFile,
      '--task',
      TASK_ANSWER,
      '--trace-attributes',
      'no_equals_sign',
    ])
    expect(exitCode).toBe(2)
  })

  test('test_run_data_store_creates_directory', async () => {
    const storeDir = join(fixtures.dir, 'cache')
    const outPath = join(fixtures.dir, 'reports.json')
    const exitCode = await main([
      '--json',
      'run',
      fixtures.experimentFile,
      '--task',
      TASK_ANSWER,
      '--data-store',
      storeDir,
      '--fail-on',
      'none',
      '-o',
      outPath,
    ])
    expect(exitCode).toBe(0)
    expect(existsSync(storeDir)).toBe(true)
    // One file per case (case 'c1' in the fixture).
    expect(existsSync(join(storeDir, 'c1.json'))).toBe(true)
  })

  test('test_run_exit_zero_overrides_fail_on', async () => {
    const outPath = join(fixtures.dir, 'reports.json')
    const exitCode = await main([
      '--json',
      'run',
      fixtures.experimentFile,
      '--task',
      TASK_ANSWER,
      '--fail-on',
      'any',
      '--exit-zero',
      '-o',
      outPath,
    ])
    expect(exitCode).toBe(0)
  })

  test('test_run_ad_hoc_with_expected_output_passes', async () => {
    const outPath = join(fixtures.dir, 'reports.json')
    const exitCode = await main([
      '--json',
      'run',
      '--task',
      TASK_ANSWER_STRING,
      '--input',
      'hi',
      '--expected-output',
      'answered: hi',
      '-o',
      outPath,
    ])

    expect(exitCode).toBe(0)
    const payload = JSON.parse(await readFile(outPath, 'utf8'))
    expect(payload.cases).toHaveLength(1)
    expect(payload.cases[0].name).toBe('ad_hoc')
    expect(payload.cases[0].input).toBe('hi')
    expect(payload.cases[0].evaluator).toBe('Contains')
    expect(payload.test_passes).toEqual([true])
  })

  test('test_run_ad_hoc_explicit_evaluator_shortname', async () => {
    const outPath = join(fixtures.dir, 'reports.json')
    const exitCode = await main([
      '--json',
      'run',
      '--task',
      TASK_ANSWER_STRING,
      '--input',
      'hi',
      '--expected-output',
      'answered: hi',
      '--evaluator',
      'equals',
      '-o',
      outPath,
    ])
    expect(exitCode).toBe(0)
    const payload = JSON.parse(await readFile(outPath, 'utf8'))
    expect(payload.cases[0].evaluator).toBe('Equals')
    expect(payload.test_passes).toEqual([true])
  })

  test('test_run_ad_hoc_custom_evaluator_via_module_class', async () => {
    const outPath = join(fixtures.dir, 'reports.json')
    const exitCode = await main([
      '--json',
      'run',
      '--task',
      TASK_ANSWER_STRING,
      '--input',
      'hi',
      '--evaluator',
      EVAL_ALWAYS_PASSES,
      '-o',
      outPath,
    ])
    expect(exitCode).toBe(0)
    const payload = JSON.parse(await readFile(outPath, 'utf8'))
    expect(payload.cases[0].evaluator).toBe('AlwaysPasses')
    expect(payload.test_passes).toEqual([true])
  })

  test('test_run_ad_hoc_input_file_from_stdin', async () => {
    const stdinSpy = vi.spyOn(process, 'stdin', 'get').mockReturnValue(Readable.from(['hi']) as never)
    try {
      const outPath = join(fixtures.dir, 'reports.json')
      const exitCode = await main([
        '--json',
        'run',
        '--task',
        TASK_ANSWER_STRING,
        '--input-file',
        '-',
        '--expected-output',
        'answered: hi',
        '-o',
        outPath,
      ])
      expect(exitCode).toBe(0)
      const payload = JSON.parse(await readFile(outPath, 'utf8'))
      expect(payload.cases[0].input).toBe('hi')
    } finally {
      stdinSpy.mockRestore()
    }
  })

  test('test_run_ad_hoc_name_override', async () => {
    const outPath = join(fixtures.dir, 'reports.json')
    const exitCode = await main([
      '--json',
      'run',
      '--task',
      TASK_ANSWER_STRING,
      '--input',
      'hi',
      '--expected-output',
      'answered: hi',
      '--name',
      'smoke',
      '-o',
      outPath,
    ])
    expect(exitCode).toBe(0)
    const payload = JSON.parse(await readFile(outPath, 'utf8'))
    expect(payload.cases[0].name).toBe('smoke')
  })

  test('test_run_experiment_file_and_ad_hoc_flags_conflict', async () => {
    const exitCode = await main(['run', fixtures.experimentFile, '--task', TASK_ANSWER_STRING, '--input', 'hi'])
    expect(exitCode).toBe(2)
    expect(err).toContain('mutually exclusive')
    expect(err).toContain('--input')
  })

  test('test_run_no_experiment_file_and_no_input_errors', async () => {
    const exitCode = await main(['run', '--task', TASK_ANSWER_STRING])
    expect(exitCode).toBe(2)
    expect(err).toContain('EXPERIMENT_FILE or --input')
  })

  test('test_run_ad_hoc_input_without_evaluator_errors', async () => {
    const exitCode = await main(['run', '--task', TASK_ANSWER_STRING, '--input', 'hi'])
    expect(exitCode).toBe(2)
    expect(err).toContain('--evaluator')
    expect(err).toContain('--expected-output')
    expect(err).toContain('--rubric')
  })

  test('test_run_ad_hoc_rubric_auto_wires_output_evaluator', async () => {
    const { OutputEvaluator } = await import('../../evaluators/output-evaluator.js')
    const captured: Record<string, unknown> = {}
    vi.spyOn(OutputEvaluator.prototype, 'evaluateAsync').mockImplementation(async function (this: { rubric: string }) {
      captured.rubric = this.rubric
      return [{ score: 1.0, testPass: true, reason: 'ok' }]
    })

    const outPath = join(fixtures.dir, 'reports.json')
    const exitCode = await main([
      '--json',
      'run',
      '--task',
      TASK_ANSWER_STRING,
      '--input',
      'hi',
      '--rubric',
      'Output should be cheerful.',
      '-o',
      outPath,
    ])
    expect(exitCode).toBe(0)
    expect(captured.rubric).toBe('Output should be cheerful.')
    const payload = JSON.parse(await readFile(outPath, 'utf8'))
    expect(payload.cases[0].evaluator).toBe('OutputEvaluator')
    expect(payload.test_passes).toEqual([true])
  })

  test('test_run_ad_hoc_rubric_and_expected_output_compose', async () => {
    const { OutputEvaluator } = await import('../../evaluators/output-evaluator.js')
    vi.spyOn(OutputEvaluator.prototype, 'evaluateAsync').mockResolvedValue([
      { score: 1.0, testPass: true, reason: 'ok' },
    ])

    const outPath = join(fixtures.dir, 'reports.json')
    const exitCode = await main([
      '--json',
      'run',
      '--task',
      TASK_ANSWER_STRING,
      '--input',
      'hi',
      '--expected-output',
      'answered: hi',
      '--rubric',
      'Output should mirror the input.',
      '-o',
      outPath,
    ])
    expect(exitCode).toBe(0)
    const payload = JSON.parse(await readFile(outPath, 'utf8'))
    const evaluators = payload.cases.map((c: { evaluator: string }) => c.evaluator).sort()
    expect(evaluators).toEqual(['Contains', 'OutputEvaluator'])
  })

  test('test_run_ad_hoc_explicit_evaluator_suppresses_rubric_auto_wire', async () => {
    const outPath = join(fixtures.dir, 'reports.json')
    const exitCode = await main([
      '--json',
      'run',
      '--task',
      TASK_ANSWER_STRING,
      '--input',
      'hi',
      '--rubric',
      'ignored',
      '--evaluator',
      EVAL_ALWAYS_PASSES,
      '-o',
      outPath,
    ])
    expect(exitCode).toBe(0)
    const payload = JSON.parse(await readFile(outPath, 'utf8'))
    const evaluators = payload.cases.map((c: { evaluator: string }) => c.evaluator)
    expect(evaluators).toEqual(['AlwaysPasses'])
  })

  test('test_run_ad_hoc_unknown_evaluator_shortname_exits_bad_input', async () => {
    const exitCode = await main([
      'run',
      '--task',
      TASK_ANSWER_STRING,
      '--input',
      'hi',
      '--evaluator',
      'not-a-real-evaluator',
    ])
    expect(exitCode).toBe(2)
    expect(err).toContain('not a known built-in shortname')
  })

  test('test_run_input_and_input_file_mutually_exclusive', async () => {
    const exitCode = await main([
      'run',
      '--task',
      TASK_ANSWER_STRING,
      '--input',
      'hi',
      '--input-file',
      '-',
      '--expected-output',
      'x',
    ])
    expect(exitCode).toBe(2)
  })

  test('test_run_ad_hoc_trace_level_evaluator_with_task_errors', async () => {
    const exitCode = await main(['run', '--task', TASK_ANSWER_STRING, '--input', 'hi', '--evaluator', 'faithfulness'])
    expect(exitCode).toBe(2)
    expect(err).toContain('FaithfulnessEvaluator')
    expect(err).toContain('--agent')
  })

  test('test_run_ad_hoc_tool_level_evaluator_with_task_errors', async () => {
    const exitCode = await main([
      'run',
      '--task',
      TASK_ANSWER_STRING,
      '--input',
      'hi',
      '--evaluator',
      'tool-selection-accuracy',
    ])
    expect(exitCode).toBe(2)
    expect(err).toContain('ToolSelectionAccuracyEvaluator')
  })

  test('test_run_ad_hoc_equals_without_expected_output_errors', async () => {
    const exitCode = await main([
      'run',
      '--task',
      TASK_ANSWER_STRING,
      '--input',
      'hi',
      '--evaluator',
      'equals',
      '--rubric',
      'anything',
    ])
    expect(exitCode).toBe(2)
    expect(err).toContain('--expected-output')
  })

  test('test_run_ad_hoc_equals_with_expected_output_passes', async () => {
    const outPath = join(fixtures.dir, 'reports.json')
    const exitCode = await main([
      '--json',
      'run',
      '--task',
      TASK_ANSWER_STRING,
      '--input',
      'hi',
      '--evaluator',
      'equals',
      '--expected-output',
      'answered: hi',
      '-o',
      outPath,
    ])
    expect(exitCode).toBe(0)
    const payload = JSON.parse(await readFile(outPath, 'utf8'))
    expect(payload.test_passes).toEqual([true])
  })

  test('test_run_custom_evaluator_threading', async () => {
    // --custom-evaluator lets fromFile resolve user-defined evaluator types.
    const tweaked = join(fixtures.dir, 'experiment.json')
    const data = JSON.parse(await readFile(fixtures.experimentFile, 'utf8'))
    data.evaluators = [{ evaluator_type: 'AlwaysPasses', label: 'stub' }]
    await writeFile(tweaked, JSON.stringify(data), 'utf8')

    const outPath = join(fixtures.dir, 'reports_custom.json')
    const exitCode = await main([
      '--json',
      'run',
      tweaked,
      '--task',
      TASK_ANSWER,
      '--custom-evaluator',
      EVAL_ALWAYS_PASSES,
      '-o',
      outPath,
    ])
    expect(exitCode).toBe(0)
    const payload = JSON.parse(await readFile(outPath, 'utf8'))
    expect(payload.cases[0].evaluator).toBe('AlwaysPasses')
    expect(payload.test_passes).toEqual([true])
  })
})
