import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, test } from 'vitest'
import type { EvaluationOutput } from './evaluation.js'
import { EvaluationReport } from './evaluation-report.js'

const temporaryDirectories: string[] = []

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

async function tempDir(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'evals-ts-report-'))
  temporaryDirectories.push(directory)
  return directory
}

describe('TestEvaluationReportFlatten', () => {
  test('test_flatten_empty_list', () => {
    const flattened = EvaluationReport.flatten([])
    expect(flattened.overallScore).toBe(0.0)
    expect(flattened.scores).toEqual([])
    expect(flattened.cases).toEqual([])
    expect(flattened.testPasses).toEqual([])
  })

  test('test_flatten_single_report', () => {
    const report = new EvaluationReport({
      overallScore: 0.8,
      scores: [0.9, 0.7],
      cases: [
        { name: 'case-1', input: 'input1', evaluator: 'Evaluator1' },
        { name: 'case-2', input: 'input2', evaluator: 'Evaluator1' },
      ],
      testPasses: [true, true],
      reasons: ['reason1', 'reason2'],
    })

    const flattened = EvaluationReport.flatten([report])

    expect(flattened.overallScore).toBe(0.8)
    expect(flattened.cases).toHaveLength(2)
    expect(flattened.cases[0]!.evaluator).toBe('Evaluator1')
    expect(flattened.cases[1]!.evaluator).toBe('Evaluator1')
  })

  test('test_flatten_multiple_reports', () => {
    const report1 = new EvaluationReport({
      overallScore: 0.85,
      scores: [0.9, 0.8],
      cases: [
        { name: 'case-1', input: 'input1', evaluator: 'ResponseRelevance' },
        { name: 'case-2', input: 'input2', evaluator: 'ResponseRelevance' },
      ],
      testPasses: [true, true],
      reasons: ['relevant', 'relevant'],
    })

    const report2 = new EvaluationReport({
      overallScore: 0.0,
      scores: [0.0, 0.0],
      cases: [
        { name: 'case-1', input: 'input1', evaluator: 'Equals' },
        { name: 'case-2', input: 'input2', evaluator: 'Equals' },
      ],
      testPasses: [false, false],
      reasons: ['not equal', 'not equal'],
    })

    const flattened = EvaluationReport.flatten([report1, report2])

    expect(flattened.overallScore).toBeCloseTo(0.425)
    expect(flattened.cases).toHaveLength(4)
    expect(flattened.scores).toHaveLength(4)
    expect(flattened.testPasses).toHaveLength(4)
    expect(flattened.reasons).toHaveLength(4)
    expect(flattened.cases.map((c) => c.evaluator)).toEqual([
      'ResponseRelevance',
      'ResponseRelevance',
      'Equals',
      'Equals',
    ])
  })

  test('test_flatten_preserves_case_data', () => {
    const report = new EvaluationReport({
      overallScore: 0.5,
      scores: [0.5],
      cases: [
        {
          name: 'case-1',
          input: 'test input',
          metadata: { key: 'value' },
          evaluator: 'Test',
        },
      ],
      testPasses: [true],
      reasons: ['test reason'],
    })

    const flattened = EvaluationReport.flatten([report])

    expect(flattened.cases[0]!.name).toBe('case-1')
    expect(flattened.cases[0]!.input).toBe('test input')
    expect(flattened.cases[0]!.metadata).toEqual({ key: 'value' })
    expect(flattened.cases[0]!.evaluator).toBe('Test')
  })

  test('test_flatten_averages_scores', () => {
    const report1 = new EvaluationReport({
      overallScore: 1.0,
      scores: [1.0, 1.0],
      cases: [
        { name: 'c1', evaluator: 'Eval1' },
        { name: 'c2', evaluator: 'Eval1' },
      ],
      testPasses: [true, true],
    })
    const report2 = new EvaluationReport({
      overallScore: 0.0,
      scores: [0.0, 0.0],
      cases: [
        { name: 'c1', evaluator: 'Eval2' },
        { name: 'c2', evaluator: 'Eval2' },
      ],
      testPasses: [false, false],
    })

    const flattened = EvaluationReport.flatten([report1, report2])

    // (1.0 + 1.0 + 0.0 + 0.0) / 4 = 0.5
    expect(flattened.overallScore).toBeCloseTo(0.5)
  })

  test('test_flatten_handles_mismatched_lengths', () => {
    const report = new EvaluationReport({
      overallScore: 0.5,
      scores: [0.5], // Only 1 score
      cases: [{ name: 'c1' }, { name: 'c2' }], // 2 cases
      testPasses: [true], // Only 1 pass
      reasons: [], // No reasons
    })

    const flattened = EvaluationReport.flatten([report])

    expect(flattened.cases).toHaveLength(2)
    expect(flattened.scores[0]).toBe(0.5)
    expect(flattened.scores[1]).toBe(0.0) // Default for missing
    expect(flattened.testPasses[0]).toBe(true)
    expect(flattened.testPasses[1]).toBe(false) // Default for missing
    expect(flattened.reasons[0]).toBe('')
    expect(flattened.reasons[1]).toBe('')
  })

  test('test_flatten_preserves_detailed_results', () => {
    const detailed: EvaluationOutput[] = [{ score: 0.5, testPass: true, reason: 'detail' }]
    const report = new EvaluationReport({
      overallScore: 0.5,
      scores: [0.5],
      cases: [{ name: 'case-1', evaluator: 'Test' }],
      testPasses: [true],
      detailedResults: [detailed],
    })

    const flattened = EvaluationReport.flatten([report])

    expect(flattened.detailedResults).toHaveLength(1)
    expect(flattened.detailedResults[0]).toEqual(detailed)
  })

  test('test_flatten_preserves_diagnoses_and_recommendations', () => {
    const report1 = new EvaluationReport({
      overallScore: 0.0,
      scores: [0.0],
      cases: [{ name: 'case-1', evaluator: 'Eval1' }],
      testPasses: [false],
      diagnoses: [{ session_id: 's1', failures: [], root_causes: [] }],
      recommendations: ['Fix the prompt'],
    })
    const report2 = new EvaluationReport({
      overallScore: 1.0,
      scores: [1.0],
      cases: [{ name: 'case-2', evaluator: 'Eval2' }],
      testPasses: [true],
      diagnoses: [null],
      recommendations: [null],
    })

    const flattened = EvaluationReport.flatten([report1, report2])

    expect(flattened.diagnoses).toHaveLength(2)
    expect(flattened.diagnoses[0]).toEqual({ session_id: 's1', failures: [], root_causes: [] })
    expect(flattened.diagnoses[1]).toBeNull()
    expect(flattened.recommendations[0]).toBe('Fix the prompt')
    expect(flattened.recommendations[1]).toBeNull()
  })

  test('test_flatten_does_not_modify_original', () => {
    const originalCase: Record<string, unknown> = { name: 'case-1', input: 'test', evaluator: 'Test' }
    const report = new EvaluationReport({
      overallScore: 0.5,
      scores: [0.5],
      cases: [originalCase],
      testPasses: [true],
    })

    const flattened = EvaluationReport.flatten([report])

    // Mutate flattened row; original should be untouched.
    flattened.cases[0]!.mutated = true
    expect('mutated' in originalCase).toBe(false)
  })
})

describe('TestFormatInputForDisplay', () => {
  test('test_non_multimodal_input_passthrough', () => {
    expect(EvaluationReport.formatInputForDisplay('plain text')).toBe('plain text')
  })

  test('test_non_dict_input', () => {
    expect(EvaluationReport.formatInputForDisplay(42)).toBe('42')
  })

  test('test_multimodal_dict_with_list_media', () => {
    const inputVal = {
      media: [{ source: 'a' }, { source: 'b' }],
      instruction: 'Describe these images',
    }
    const result = EvaluationReport.formatInputForDisplay(inputVal)

    expect(result).toContain('instruction: Describe these images')
    expect(result).toContain('[2 media item(s)]')
  })

  test('test_multimodal_dict_with_dict_media', () => {
    const inputVal = {
      media: { source: 'abc123', format: 'png' },
      instruction: 'Describe this image',
    }
    const result = EvaluationReport.formatInputForDisplay(inputVal)

    expect(result).toContain('instruction: Describe this image')
    expect(result).toContain('[1 media item]')
  })

  test('test_multimodal_dict_with_long_string_media', () => {
    const longBase64 = 'a'.repeat(300)
    const inputVal = {
      media: longBase64,
      instruction: 'Describe',
    }
    const result = EvaluationReport.formatInputForDisplay(inputVal)

    expect(result).toContain(`[media: ${'a'.repeat(50)}...]`)
  })

  test('test_multimodal_dict_with_short_string_media', () => {
    const inputVal = {
      media: 'image.png',
      instruction: 'Describe',
    }
    const result = EvaluationReport.formatInputForDisplay(inputVal)

    expect(result).toContain('[media: image.png]')
  })

  test('test_multimodal_dict_with_context', () => {
    const inputVal = {
      media: { source: 'abc' },
      instruction: 'Analyze',
      context: 'You are a botanist',
    }
    const result = EvaluationReport.formatInputForDisplay(inputVal)

    expect(result).toContain('instruction: Analyze')
    expect(result).toContain('context: You are a botanist')
    expect(result).toContain('[1 media item]')
  })

  test('test_multimodal_dict_without_context', () => {
    const inputVal = {
      media: { source: 'abc' },
      instruction: 'Describe',
    }
    const result = EvaluationReport.formatInputForDisplay(inputVal)

    expect(result).not.toContain('context')
  })

  test('test_multimodal_dict_parts_joined_with_pipe', () => {
    const inputVal = {
      media: { source: 'abc' },
      instruction: 'Describe',
      context: 'Context here',
    }
    const result = EvaluationReport.formatInputForDisplay(inputVal)

    const parts = result.split(' | ')
    expect(parts).toHaveLength(3)
    expect(parts[0]).toBe('instruction: Describe')
    expect(parts[1]).toBe('context: Context here')
    expect(parts[2]).toBe('[1 media item]')
  })
})

describe('TestEvaluationReportFileOperations', () => {
  test('test_flattened_report_roundtrip', async () => {
    const report1 = new EvaluationReport({
      overallScore: 1.0,
      scores: [1.0],
      cases: [{ name: 'case-1', evaluator: 'Eval1' }],
      testPasses: [true],
      reasons: ['pass'],
    })
    const report2 = new EvaluationReport({
      overallScore: 0.0,
      scores: [0.0],
      cases: [{ name: 'case-1', evaluator: 'Eval2' }],
      testPasses: [false],
      reasons: ['fail'],
    })

    const flattened = EvaluationReport.flatten([report1, report2])

    const directory = await tempDir()
    const path = join(directory, 'flattened.json')
    await flattened.toFile(path)
    const loaded = await EvaluationReport.fromFile(path)

    expect(loaded.overallScore).toBeCloseTo(0.5)
    expect(loaded.cases).toHaveLength(2)
    expect(loaded.cases[0]!.evaluator).toBe('Eval1')
    expect(loaded.cases[1]!.evaluator).toBe('Eval2')
  })

  test('test_legacy_evaluator_name_field_ignored', async () => {
    // Older saved reports may have evaluator_name; loading must not raise.
    const data = {
      evaluator_name: 'LegacyEval',
      overall_score: 0.5,
      scores: [0.5],
      cases: [{ name: 'test', evaluator: 'LegacyEval' }],
      test_passes: [true],
    }

    const directory = await tempDir()
    const path = join(directory, 'report.json')
    await writeFile(path, JSON.stringify(data))

    const report = await EvaluationReport.fromFile(path)

    expect(report.overallScore).toBe(0.5)
    expect(report.cases[0]!.evaluator).toBe('LegacyEval')
  })

  test('to_file appends .json and rejects non-json extensions', async () => {
    const directory = await tempDir()
    const report = new EvaluationReport({ overallScore: 1, scores: [1], cases: [{ name: 'c' }], testPasses: [true] })
    const written = await report.toFile(join(directory, 'noext'))
    expect(written.endsWith('.json')).toBe(true)
    const contents = JSON.parse(await readFile(written, 'utf8'))
    expect(contents.overall_score).toBe(1)
    await expect(report.toFile(join(directory, 'bad.txt'))).rejects.toThrow(/Only .json format is supported/)
  })
})
