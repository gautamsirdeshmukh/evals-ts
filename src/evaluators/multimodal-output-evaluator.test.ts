/** Tests for MultimodalOutputEvaluator. */

import type * as StrandsSdk from '@strands-agents/sdk'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { EvaluationData } from '../types/evaluation.js'
import { ImageData, MultimodalInput } from '../types/multimodal.js'
import { MultimodalOutputEvaluator } from './multimodal-output-evaluator.js'

const sdkMocks = vi.hoisted(() => ({
  structuredOutput: { score: 0.85, testPass: true, reason: 'Good description' } as unknown,
  prompts: [] as unknown[],
}))

vi.mock('@strands-agents/sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof StrandsSdk>()
  return {
    ...actual,
    Agent: class {
      constructor(_config: unknown) {}
      async invoke(prompt: unknown): Promise<{ structuredOutput: unknown }> {
        sdkMocks.prompts.push(prompt)
        return { structuredOutput: sdkMocks.structuredOutput }
      }
    },
  }
})

afterEach(() => {
  sdkMocks.structuredOutput = { score: 0.85, testPass: true, reason: 'Good description' }
  sdkMocks.prompts.length = 0
  vi.clearAllMocks()
})

const SAMPLE_PNG_BYTES = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function imageData(): ImageData {
  return new ImageData({ source: SAMPLE_PNG_BYTES, format: 'png' })
}

function multimodalInput(): MultimodalInput {
  return new MultimodalInput({ media: imageData(), instruction: 'Describe this image' })
}

function evaluationDataWithReference(): EvaluationData {
  return {
    input: multimodalInput(),
    actualOutput: 'A small blue square',
    expectedOutput: 'A blue square',
    name: 'test_case',
  }
}

function evaluationDataWithoutReference(): EvaluationData {
  return { input: multimodalInput(), actualOutput: 'A small blue square', name: 'test_case' }
}

class Harness extends MultimodalOutputEvaluator {
  selectRubricPublic(data: EvaluationData): string {
    return this.selectRubric(data)
  }
  buildPromptPublic(data: EvaluationData): ReturnType<MultimodalOutputEvaluator['buildPrompt']> {
    return this.buildPrompt(data)
  }
}

describe('MultimodalOutputEvaluatorInit', () => {
  test('test_init_with_defaults', () => {
    const evaluator = new MultimodalOutputEvaluator({ rubric: 'Test rubric' })
    expect(evaluator.rubric).toBe('Test rubric')
    expect(evaluator.model).toBeNull()
    expect(evaluator.includeInputs).toBe(true)
    expect(evaluator.systemPrompt).not.toBeNull()
    expect(evaluator.referenceSuffix).toBe(MultimodalOutputEvaluator.DEFAULT_REFERENCE_SUFFIX)
    expect(evaluator.usesEnvironmentState).toBe(false)
  })

  test('test_init_with_custom_values', () => {
    const customPrompt = 'Custom system prompt'
    const customSuffix = '\nCustom reference suffix'
    const evaluator = new MultimodalOutputEvaluator({
      rubric: 'Custom rubric',
      model: 'claude-3-sonnet',
      includeInputs: false,
      systemPrompt: customPrompt,
      referenceSuffix: customSuffix,
    })
    expect(evaluator.rubric).toBe('Custom rubric')
    expect(evaluator.model).toBe('claude-3-sonnet')
    expect(evaluator.includeInputs).toBe(false)
    expect(evaluator.systemPrompt).toBe(customPrompt)
    expect(evaluator.referenceSuffix).toBe(customSuffix)
  })
})

describe('SelectRubric', () => {
  test('test_select_rubric_with_reference', () => {
    const evaluator = new Harness({ rubric: 'Base rubric' })
    const result = evaluator.selectRubricPublic(evaluationDataWithReference())
    expect(result).toBe('Base rubric' + evaluator.referenceSuffix)
    expect(result).toContain('REFERENCE COMPARISON')
  })

  test('test_select_rubric_without_reference', () => {
    const evaluator = new Harness({ rubric: 'Base rubric' })
    const result = evaluator.selectRubricPublic(evaluationDataWithoutReference())
    expect(result).toBe('Base rubric')
    expect(result).not.toContain('REFERENCE COMPARISON')
  })

  test('test_select_rubric_custom_suffix', () => {
    const customSuffix = '\nCustom comparison instructions'
    const evaluator = new Harness({ rubric: 'Base rubric', referenceSuffix: customSuffix })
    const result = evaluator.selectRubricPublic(evaluationDataWithReference())
    expect(result).toBe('Base rubric' + customSuffix)
  })
})

describe('BuildPrompt', () => {
  test('test_build_prompt_with_media_returns_list', async () => {
    const evaluator = new Harness({ rubric: 'Test rubric' })
    const result = (await evaluator.buildPromptPublic(evaluationDataWithReference())) as Record<string, unknown>[]
    expect(Array.isArray(result)).toBe(true)
    expect(result.length).toBeGreaterThanOrEqual(2)
    expect(result.at(-1)).toHaveProperty('text')
    expect(result[0]).toHaveProperty('image')
  })

  test('test_build_prompt_plain_text_input_returns_string', async () => {
    const evaluator = new Harness({ rubric: 'Test rubric' })
    const result = await evaluator.buildPromptPublic({
      input: 'Plain text instruction',
      actualOutput: 'Plain text output',
      expectedOutput: 'Expected text',
    })
    expect(typeof result).toBe('string')
    expect(result as string).toContain('<Output>')
    expect(result as string).toContain('<ExpectedOutput>')
    expect(result as string).toContain('<Rubric>')
  })

  test('test_build_prompt_includes_input_when_enabled', async () => {
    const evaluator = new Harness({ rubric: 'Test rubric', includeInputs: true })
    const result = (await evaluator.buildPromptPublic(evaluationDataWithReference())) as Record<string, unknown>[]
    const textBlock = result.at(-1)!.text as string
    expect(textBlock).toContain('<Input>')
    expect(textBlock).toContain('Describe this image')
  })

  test('test_build_prompt_excludes_input_when_disabled', async () => {
    const evaluator = new Harness({ rubric: 'Test rubric', includeInputs: false })
    const result = (await evaluator.buildPromptPublic(evaluationDataWithReference())) as Record<string, unknown>[]
    const textBlock = result.at(-1)!.text as string
    expect(textBlock).not.toContain('<Input>')
  })

  test('test_build_prompt_includes_reference_suffix_when_expected_output_present', async () => {
    const evaluator = new Harness({ rubric: 'Test rubric' })
    const result = (await evaluator.buildPromptPublic(evaluationDataWithReference())) as Record<string, unknown>[]
    const textBlock = result.at(-1)!.text as string
    expect(textBlock).toContain('REFERENCE COMPARISON')
  })

  test('test_build_prompt_excludes_reference_suffix_when_no_expected_output', async () => {
    const evaluator = new Harness({ rubric: 'Test rubric' })
    const result = (await evaluator.buildPromptPublic(evaluationDataWithoutReference())) as Record<string, unknown>[]
    const textBlock = result.at(-1)!.text as string
    expect(textBlock).not.toContain('REFERENCE COMPARISON')
  })

  test('test_build_prompt_warns_when_multimodal_input_has_empty_media', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const evaluator = new Harness({ rubric: 'Test rubric' })
    const result = await evaluator.buildPromptPublic({
      input: new MultimodalInput({ media: [], instruction: 'Test' }),
      actualOutput: 'Test output',
    })
    expect(warn.mock.calls.some((call) => String(call[0]).toLowerCase().includes('empty media'))).toBe(true)
    expect(typeof result).toBe('string')
    warn.mockRestore()
  })
})

describe('Evaluate', () => {
  test('test_evaluate_with_multimodal_input', async () => {
    const evaluator = new MultimodalOutputEvaluator({ rubric: 'Test rubric' })
    const result = await evaluator.evaluate(evaluationDataWithReference())
    expect(sdkMocks.prompts).toHaveLength(1)
    expect(result).toHaveLength(1)
    expect(result[0]!.score).toBe(0.85)
    expect(result[0]!.testPass).toBe(true)
  })

  test('test_evaluate_with_media_passes_content_blocks', async () => {
    const evaluator = new MultimodalOutputEvaluator({ rubric: 'Test rubric' })
    await evaluator.evaluate(evaluationDataWithReference())
    expect(Array.isArray(sdkMocks.prompts[0])).toBe(true)
  })

  test('test_evaluate_plain_text_input_passes_string', async () => {
    const evaluator = new MultimodalOutputEvaluator({ rubric: 'Test rubric' })
    await evaluator.evaluate({
      input: 'Plain text instruction',
      actualOutput: 'Plain text output',
      expectedOutput: 'Expected',
    })
    expect(typeof sdkMocks.prompts[0]).toBe('string')
  })
})

describe('EvaluateAsync', () => {
  test('test_evaluate_async_with_multimodal_input', async () => {
    const evaluator = new MultimodalOutputEvaluator({ rubric: 'Test rubric' })
    const result = await evaluator.evaluateAsync(evaluationDataWithReference())
    expect(result).toHaveLength(1)
    expect(result[0]!.score).toBe(0.85)
    expect(result[0]!.testPass).toBe(true)
  })
})

describe('ErrorHandling', () => {
  test('test_evaluate_missing_actual_output_raises', async () => {
    const evaluator = new MultimodalOutputEvaluator({ rubric: 'Test rubric' })
    await expect(evaluator.evaluate({ input: multimodalInput(), expectedOutput: 'Expected' })).rejects.toThrow(
      /Please make sure the task function return the output/,
    )
  })
})
