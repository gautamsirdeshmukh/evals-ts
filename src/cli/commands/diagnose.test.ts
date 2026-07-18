/** Tests for `strands-evals diagnose`. */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import {
  ConfidenceLevel,
  DiagnosisResult,
  FailureItem,
  FailureOutput,
  RCAItem,
  RCAOutput,
} from '../../types/detector.js'
import { main } from '../main.js'
import { buildCliFixtures, type CliFixtures } from '../__fixtures__/conftest.js'

// Mock the detectors module so the command's detector calls can be stubbed and asserted.
const detectorMocks = vi.hoisted(() => ({
  detectFailures: vi.fn(),
  analyzeRootCause: vi.fn(),
  diagnoseSession: vi.fn(),
}))

vi.mock('../../detectors/index.js', () => detectorMocks)

let fixtures: CliFixtures
let out: string

beforeEach(async () => {
  fixtures = await buildCliFixtures()
  out = ''
  detectorMocks.detectFailures.mockReset()
  detectorMocks.analyzeRootCause.mockReset()
  detectorMocks.diagnoseSession.mockReset()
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

function emptyDiagnosis(): DiagnosisResult {
  return new DiagnosisResult({ sessionId: 'sess_1', failures: [], rootCauses: [] })
}

function populatedDiagnosis(): DiagnosisResult {
  const failure = new FailureItem({
    spanId: 'span_1',
    category: ['hallucination'],
    confidence: [0.9],
    evidence: ['agent invented a tool'],
  })
  const rca = new RCAItem({
    failureSpanId: 'span_1',
    location: 'span_1',
    causality: 'PRIMARY_FAILURE',
    propagationImpact: ['TASK_TERMINATION'],
    failureDetectionTiming: 'IMMEDIATELY_AT_OCCURRENCE',
    completionStatus: 'COMPLETE_FAILURE',
    rootCauseExplanation: 'Tool hallucinated',
    fixType: 'SYSTEM_PROMPT_FIX',
    fixRecommendation: 'Tighten the system prompt',
  })
  return new DiagnosisResult({ sessionId: 'sess_1', failures: [failure], rootCauses: [rca] })
}

describe('diagnose', () => {
  test('test_diagnose_default_calls_diagnose_session', async () => {
    detectorMocks.diagnoseSession.mockResolvedValue(populatedDiagnosis())
    const exitCode = await main(['--json', 'diagnose', fixtures.sessionFile])

    expect(exitCode).toBe(0)
    expect(detectorMocks.diagnoseSession).toHaveBeenCalledOnce()
    const options = detectorMocks.diagnoseSession.mock.calls[0]![1]
    expect(options).toEqual({ model: null, confidenceThreshold: ConfidenceLevel.Low })

    const payload = JSON.parse(out)
    expect(payload.session_id).toBe('sess_1')
    expect(payload.failures).toHaveLength(1)
    expect(payload.root_causes).toHaveLength(1)
  })

  test('test_diagnose_detect_only', async () => {
    const failure = new FailureItem({ spanId: 'span_1', category: ['bad'], confidence: [0.7], evidence: ['e'] })
    const output = new FailureOutput({ sessionId: 'sess_1', failures: [failure] })
    detectorMocks.detectFailures.mockResolvedValue(output)

    const exitCode = await main(['--json', 'diagnose', fixtures.sessionFile, '--detect-only', '--confidence', 'medium'])

    expect(exitCode).toBe(0)
    expect(detectorMocks.detectFailures).toHaveBeenCalledOnce()
    const options = detectorMocks.detectFailures.mock.calls[0]![1]
    expect(options.confidenceThreshold).toBe(ConfidenceLevel.Medium)
    expect(options.model).toBeNull()

    const payload = JSON.parse(out)
    expect(payload.session_id).toBe('sess_1')
    expect('failures' in payload).toBe(true)
  })

  test('test_diagnose_rca_only', async () => {
    const rca = new RCAItem({
      failureSpanId: 'span_1',
      location: 'span_1',
      causality: 'PRIMARY_FAILURE',
      propagationImpact: [],
      failureDetectionTiming: 'ONLY_AT_TASK_END',
      completionStatus: 'PARTIAL_SUCCESS',
      rootCauseExplanation: 'x',
      fixType: 'OTHERS',
      fixRecommendation: 'y',
    })
    const output = new RCAOutput({ rootCauses: [rca] })
    detectorMocks.analyzeRootCause.mockResolvedValue(output)

    const exitCode = await main(['--json', 'diagnose', fixtures.sessionFile, '--rca-only'])

    expect(exitCode).toBe(0)
    expect(detectorMocks.analyzeRootCause).toHaveBeenCalledOnce()
    const payload = JSON.parse(out)
    expect(payload.root_causes).toHaveLength(1)
  })

  test('test_diagnose_model_override', async () => {
    detectorMocks.diagnoseSession.mockResolvedValue(emptyDiagnosis())
    const exitCode = await main(['--json', 'diagnose', fixtures.sessionFile, '--model', 'anthropic.claude-sonnet'])

    expect(exitCode).toBe(0)
    const options = detectorMocks.diagnoseSession.mock.calls[0]![1]
    expect(options.model).toBe('anthropic.claude-sonnet')
  })

  test('test_diagnose_output_file', async () => {
    detectorMocks.diagnoseSession.mockResolvedValue(populatedDiagnosis())
    const outPath = join(fixtures.dir, 'diag.json')
    const exitCode = await main(['diagnose', fixtures.sessionFile, '-o', outPath])

    expect(exitCode).toBe(0)
    const payload = JSON.parse(await readFile(outPath, 'utf8'))
    expect(payload.session_id).toBe('sess_1')
  })

  test('test_diagnose_stdin', async () => {
    detectorMocks.diagnoseSession.mockResolvedValue(emptyDiagnosis())
    const raw = await readFile(fixtures.sessionFile, 'utf8')
    const stdinSpy = vi.spyOn(process, 'stdin', 'get').mockReturnValue(Readable.from([raw]) as never)
    try {
      const exitCode = await main(['--json', 'diagnose', '-'])
      expect(exitCode).toBe(0)
      expect(detectorMocks.diagnoseSession).toHaveBeenCalledOnce()
      const payload = JSON.parse(out)
      expect(payload).toEqual({ session_id: 'sess_1', failures: [], root_causes: [] })
    } finally {
      stdinSpy.mockRestore()
    }
  })

  test('test_diagnose_detect_and_rca_mutually_exclusive', async () => {
    // argparse rejects --detect-only and --rca-only together (exit 2).
    const exitCode = await main(['diagnose', fixtures.sessionFile, '--detect-only', '--rca-only'])
    expect(exitCode).toBe(2)
  })
})
