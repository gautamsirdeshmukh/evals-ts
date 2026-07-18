/** Tests for `strands-evals report`. */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { EvaluationReport } from '../../types/evaluation-report.js'
import { main } from '../main.js'
import { buildCliFixtures, type CliFixtures } from '../__fixtures__/conftest.js'

let fixtures: CliFixtures
let out: string

beforeEach(async () => {
  fixtures = await buildCliFixtures()
  out = ''
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
    out += String(chunk)
    return true
  })
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
})

afterEach(async () => {
  vi.restoreAllMocks()
  await fixtures.cleanup()
})

describe('report', () => {
  test('test_report_json_to_stdout', async () => {
    const exitCode = await main(['--json', 'report', fixtures.reportsFile])
    expect(exitCode).toBe(0)
    const payload = JSON.parse(out)
    expect(payload.overall_score).toBe(0.75)
    expect(payload.scores).toEqual([1.0, 0.5])
    expect(payload.cases[0].evaluator).toBe('OutputEvaluator')
  })

  test('test_report_output_file_always_json', async () => {
    const outPath = join(fixtures.dir, 'out.json')
    const exitCode = await main(['--rich', 'report', fixtures.reportsFile, '-o', outPath])
    expect(exitCode).toBe(0)
    const payload = JSON.parse(await readFile(outPath, 'utf8'))
    expect(payload.overall_score).toBe(0.75)
  })

  test('test_report_rich_calls_display', async () => {
    const display = vi.spyOn(EvaluationReport.prototype, 'display').mockImplementation(() => {})
    const exitCode = await main(['--rich', 'report', fixtures.reportsFile])
    expect(exitCode).toBe(0)
    expect(display).toHaveBeenCalledExactlyOnceWith({ includeRecommendations: false })
  })

  test('test_report_recommendations_flag_threads_through', async () => {
    const display = vi.spyOn(EvaluationReport.prototype, 'display').mockImplementation(() => {})
    const exitCode = await main(['--rich', 'report', fixtures.reportsFile, '--recommendations'])
    expect(exitCode).toBe(0)
    expect(display).toHaveBeenCalledExactlyOnceWith({ includeRecommendations: true })
  })

  test('test_report_interactive_calls_run_display', async () => {
    const runDisplay = vi.spyOn(EvaluationReport.prototype, 'runDisplay').mockImplementation(() => {})
    const exitCode = await main(['report', fixtures.reportsFile, '--interactive'])
    expect(exitCode).toBe(0)
    expect(runDisplay).toHaveBeenCalledExactlyOnceWith({ includeRecommendations: false })
  })

  test('test_report_interactive_short_flag_with_recommendations', async () => {
    const runDisplay = vi.spyOn(EvaluationReport.prototype, 'runDisplay').mockImplementation(() => {})
    const exitCode = await main(['report', fixtures.reportsFile, '-i', '--recommendations'])
    expect(exitCode).toBe(0)
    expect(runDisplay).toHaveBeenCalledExactlyOnceWith({ includeRecommendations: true })
  })

  test('test_report_interactive_overrides_json', async () => {
    const runDisplay = vi.spyOn(EvaluationReport.prototype, 'runDisplay').mockImplementation(() => {})
    const exitCode = await main(['--json', 'report', fixtures.reportsFile, '--interactive'])
    expect(exitCode).toBe(0)
    expect(runDisplay).toHaveBeenCalledExactlyOnceWith({ includeRecommendations: false })
  })

  test('test_report_output_file_skips_interactive', async () => {
    const outPath = join(fixtures.dir, 'out.json')
    const runDisplay = vi.spyOn(EvaluationReport.prototype, 'runDisplay').mockImplementation(() => {})
    const exitCode = await main(['report', fixtures.reportsFile, '-i', '-o', outPath])
    expect(exitCode).toBe(0)
    expect(runDisplay).not.toHaveBeenCalled()
    const payload = JSON.parse(await readFile(outPath, 'utf8'))
    expect(payload.overall_score).toBe(0.75)
  })

  test('test_report_stdin', async () => {
    const raw = await readFile(fixtures.reportsFile, 'utf8')
    const stdinSpy = vi.spyOn(process, 'stdin', 'get').mockReturnValue(Readable.from([raw]) as never)
    try {
      const exitCode = await main(['--json', 'report', '-'])
      expect(exitCode).toBe(0)
      const payload = JSON.parse(out)
      expect(payload.overall_score).toBe(0.75)
    } finally {
      stdinSpy.mockRestore()
    }
  })
})
