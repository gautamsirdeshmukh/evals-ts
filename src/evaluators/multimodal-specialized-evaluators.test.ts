/** Tests for the four specialized multimodal evaluator subclasses. */

import type * as StrandsSdk from '@strands-agents/sdk'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { EvaluationData } from '../types/evaluation.js'
import { ImageData, MultimodalInput } from '../types/multimodal.js'
import { MultimodalCorrectnessEvaluator } from './multimodal-correctness-evaluator.js'
import { MultimodalFaithfulnessEvaluator } from './multimodal-faithfulness-evaluator.js'
import { MultimodalInstructionFollowingEvaluator } from './multimodal-instruction-following-evaluator.js'
import { MultimodalOutputEvaluator } from './multimodal-output-evaluator.js'
import { MultimodalOverallQualityEvaluator } from './multimodal-overall-quality-evaluator.js'
import {
  CORRECTNESS_RUBRIC_V0,
  FAITHFULNESS_RUBRIC_V0,
  INSTRUCTION_FOLLOWING_RUBRIC_V0,
  OVERALL_QUALITY_RUBRIC_V0,
} from './prompt-templates/multimodal/index.js'

const sdkMocks = vi.hoisted(() => ({
  structuredOutput: { score: 0.9, testPass: true, reason: 'Accurate' } as unknown,
}))

vi.mock('@strands-agents/sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof StrandsSdk>()
  return {
    ...actual,
    Agent: class {
      constructor(_config: unknown) {}
      async invoke(): Promise<{ structuredOutput: unknown }> {
        return { structuredOutput: sdkMocks.structuredOutput }
      }
    },
  }
})

afterEach(() => {
  sdkMocks.structuredOutput = { score: 0.9, testPass: true, reason: 'Accurate' }
  vi.clearAllMocks()
})

const SAMPLE_PNG_BYTES = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function evaluationData(): EvaluationData {
  const image = new ImageData({ source: SAMPLE_PNG_BYTES, format: 'png' })
  return {
    input: new MultimodalInput({ media: image, instruction: 'Describe this image' }),
    actualOutput: 'A small pixel',
    expectedOutput: 'A red pixel',
    name: 'test_case',
  }
}

describe('MultimodalCorrectnessEvaluator', () => {
  test('test_init_defaults', () => {
    const evaluator = new MultimodalCorrectnessEvaluator()
    expect(evaluator.rubric).toBe(CORRECTNESS_RUBRIC_V0)
    expect(evaluator.model).toBeNull()
    expect(evaluator.includeInputs).toBe(true)
    expect(evaluator.usesEnvironmentState).toBe(false)
    expect(evaluator).toBeInstanceOf(MultimodalOutputEvaluator)
  })

  test('test_init_custom_rubric', () => {
    const evaluator = new MultimodalCorrectnessEvaluator({ rubric: 'Custom correctness rubric' })
    expect(evaluator.rubric).toBe('Custom correctness rubric')
  })

  test('test_init_custom_model', () => {
    const evaluator = new MultimodalCorrectnessEvaluator({ model: 'claude-3-sonnet' })
    expect(evaluator.model).toBe('claude-3-sonnet')
  })

  test('test_init_inputs_disabled', () => {
    const evaluator = new MultimodalCorrectnessEvaluator({ includeInputs: false })
    expect(evaluator.includeInputs).toBe(false)
  })

  test('test_init_custom_system_prompt', () => {
    const evaluator = new MultimodalCorrectnessEvaluator({ systemPrompt: 'Custom prompt' })
    expect(evaluator.systemPrompt).toBe('Custom prompt')
  })

  test('test_uses_default_reference_suffix', () => {
    const evaluator = new MultimodalCorrectnessEvaluator()
    expect(evaluator.referenceSuffix).toBe(MultimodalOutputEvaluator.DEFAULT_REFERENCE_SUFFIX)
  })

  test('test_evaluate', async () => {
    const evaluator = new MultimodalCorrectnessEvaluator()
    const result = await evaluator.evaluate(evaluationData())
    expect(result).toHaveLength(1)
    expect(result[0]!.score).toBe(0.9)
    expect(result[0]!.testPass).toBe(true)
  })
})

describe('MultimodalFaithfulnessEvaluator', () => {
  test('test_init_defaults', () => {
    const evaluator = new MultimodalFaithfulnessEvaluator()
    expect(evaluator.rubric).toBe(FAITHFULNESS_RUBRIC_V0)
    expect(evaluator.model).toBeNull()
    expect(evaluator.includeInputs).toBe(true)
    expect(evaluator.usesEnvironmentState).toBe(false)
    expect(evaluator).toBeInstanceOf(MultimodalOutputEvaluator)
  })

  test('test_init_custom_rubric', () => {
    const evaluator = new MultimodalFaithfulnessEvaluator({ rubric: 'Custom faithfulness rubric' })
    expect(evaluator.rubric).toBe('Custom faithfulness rubric')
  })

  test('test_init_custom_model', () => {
    const evaluator = new MultimodalFaithfulnessEvaluator({ model: 'claude-3-sonnet' })
    expect(evaluator.model).toBe('claude-3-sonnet')
  })

  test('test_uses_default_reference_suffix', () => {
    const evaluator = new MultimodalFaithfulnessEvaluator()
    expect(evaluator.referenceSuffix).toBe(MultimodalOutputEvaluator.DEFAULT_REFERENCE_SUFFIX)
  })

  test('test_evaluate', async () => {
    const evaluator = new MultimodalFaithfulnessEvaluator()
    const result = await evaluator.evaluate(evaluationData())
    expect(result).toHaveLength(1)
    expect(result[0]!.score).toBe(0.9)
  })
})

describe('MultimodalInstructionFollowingEvaluator', () => {
  test('test_init_defaults', () => {
    const evaluator = new MultimodalInstructionFollowingEvaluator()
    expect(evaluator.rubric).toBe(INSTRUCTION_FOLLOWING_RUBRIC_V0)
    expect(evaluator.model).toBeNull()
    expect(evaluator.includeInputs).toBe(true)
    expect(evaluator.usesEnvironmentState).toBe(false)
    expect(evaluator).toBeInstanceOf(MultimodalOutputEvaluator)
  })

  test('test_init_custom_rubric', () => {
    const evaluator = new MultimodalInstructionFollowingEvaluator({ rubric: 'Custom IF rubric' })
    expect(evaluator.rubric).toBe('Custom IF rubric')
  })

  test('test_uses_default_reference_suffix', () => {
    const evaluator = new MultimodalInstructionFollowingEvaluator()
    expect(evaluator.referenceSuffix).toBe(MultimodalOutputEvaluator.DEFAULT_REFERENCE_SUFFIX)
  })

  test('test_evaluate', async () => {
    const evaluator = new MultimodalInstructionFollowingEvaluator()
    const result = await evaluator.evaluate(evaluationData())
    expect(result).toHaveLength(1)
    expect(result[0]!.score).toBe(0.9)
  })
})

describe('MultimodalOverallQualityEvaluator', () => {
  test('test_init_defaults', () => {
    const evaluator = new MultimodalOverallQualityEvaluator()
    expect(evaluator.rubric).toBe(OVERALL_QUALITY_RUBRIC_V0)
    expect(evaluator.model).toBeNull()
    expect(evaluator.includeInputs).toBe(true)
    expect(evaluator.usesEnvironmentState).toBe(false)
    expect(evaluator).toBeInstanceOf(MultimodalOutputEvaluator)
  })

  test('test_init_custom_rubric', () => {
    const evaluator = new MultimodalOverallQualityEvaluator({ rubric: 'Custom quality rubric' })
    expect(evaluator.rubric).toBe('Custom quality rubric')
  })

  test('test_uses_custom_reference_suffix', () => {
    const evaluator = new MultimodalOverallQualityEvaluator()
    expect(evaluator.referenceSuffix).not.toBe(MultimodalOutputEvaluator.DEFAULT_REFERENCE_SUFFIX)
    expect(evaluator.referenceSuffix).toContain('gold standard')
    expect(evaluator.referenceSuffix).toContain('key points')
  })

  test('test_reference_suffix_appended_when_expected_output_present', () => {
    const evaluator = new MultimodalOverallQualityEvaluator()
    const rubric = (evaluator as unknown as { selectRubric(d: EvaluationData): string }).selectRubric(evaluationData())
    expect(rubric.startsWith(OVERALL_QUALITY_RUBRIC_V0)).toBe(true)
    expect(rubric).toContain('REFERENCE COMPARISON')
    expect(rubric).toContain('gold standard')
  })

  test('test_reference_suffix_not_appended_without_expected_output', () => {
    const image = new ImageData({ source: SAMPLE_PNG_BYTES, format: 'png' })
    const evalData: EvaluationData = {
      input: new MultimodalInput({ media: image, instruction: 'Describe' }),
      actualOutput: 'A pixel',
      name: 'test',
    }
    const evaluator = new MultimodalOverallQualityEvaluator()
    const rubric = (evaluator as unknown as { selectRubric(d: EvaluationData): string }).selectRubric(evalData)
    expect(rubric).toBe(OVERALL_QUALITY_RUBRIC_V0)
    expect(rubric).not.toContain('REFERENCE COMPARISON')
  })

  test('test_evaluate', async () => {
    const evaluator = new MultimodalOverallQualityEvaluator()
    const result = await evaluator.evaluate(evaluationData())
    expect(result).toHaveLength(1)
    expect(result[0]!.score).toBe(0.9)
  })
})

describe('EvaluatorRoundTrip', () => {
  test.each([
    MultimodalCorrectnessEvaluator,
    MultimodalFaithfulnessEvaluator,
    MultimodalInstructionFollowingEvaluator,
    MultimodalOverallQualityEvaluator,
  ])('test_to_dict_from_dict_round_trip[%s]', (EvaluatorCls) => {
    const original = new EvaluatorCls()
    const data = original.toJSON()

    const args: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(data)) {
      if (key === 'evaluator_type') continue
      const camel = key.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase())
      args[camel === 'modelId' ? 'model' : camel] = value
    }

    // Should not raise.
    const restored = new EvaluatorCls(args as never)
    expect(restored.rubric).toBe(original.rubric)
    expect(restored.usesEnvironmentState).toBe(original.usesEnvironmentState)
  })
})
