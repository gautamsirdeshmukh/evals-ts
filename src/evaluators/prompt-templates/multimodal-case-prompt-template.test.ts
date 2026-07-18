/** Tests for multimodal-case-prompt-template.ts. */

import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, test, vi } from 'vitest'
import type { EvaluationData } from '../../types/evaluation.js'
import { ImageData, MultimodalInput } from '../../types/multimodal.js'
import {
  type ContentBlockDict,
  buildMediaContentBlock,
  coerceMultimodalInputValue,
  composeMultimodalTestPrompt,
  resolveMediaData,
} from './multimodal-case-prompt-template.js'

const SAMPLE_PNG_BYTES = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00,
  0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00, 0x0a, 0x49,
  0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00,
  0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
])

function imageData(): ImageData {
  return new ImageData({ source: SAMPLE_PNG_BYTES, format: 'png' })
}

function imageText(result: string | ContentBlockDict[]): string {
  return typeof result === 'string' ? result : ((result.at(-1) as ContentBlockDict).text as string)
}

describe('resolveMediaData', () => {
  test('test_resolve_image_data_passthrough', () => {
    const img = imageData()
    expect(resolveMediaData(img)).toBe(img)
  })

  test('test_resolve_string_creates_image_data', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mm-'))
    const imgPath = join(dir, 'test.png')
    writeFileSync(imgPath, Buffer.from(SAMPLE_PNG_BYTES))
    const result = resolveMediaData(imgPath)
    expect(result).toBeInstanceOf(ImageData)
    expect(await result.toBytes()).toEqual(SAMPLE_PNG_BYTES)
  })

  test('test_resolve_unsupported_type_raises', () => {
    expect(() => resolveMediaData(12345)).toThrow(/Expected ImageData or str/)
  })

  test('test_resolve_list_raises', () => {
    expect(() => resolveMediaData([1, 2, 3])).toThrow(/Expected ImageData or str/)
  })
})

describe('buildMediaContentBlock', () => {
  test('test_image_content_block_format', async () => {
    const block = await buildMediaContentBlock(imageData())
    expect(block).toHaveProperty('image')
    const image = block.image as { format: string; source: { bytes: unknown } }
    expect(image.format).toBe('png')
    expect(image.source).toHaveProperty('bytes')
    expect(image.source.bytes).toBeInstanceOf(Uint8Array)
  })

  test('test_image_defaults_to_png_when_no_format', async () => {
    const image = new ImageData({ source: SAMPLE_PNG_BYTES })
    const block = await buildMediaContentBlock(image)
    expect((block.image as { format: string }).format).toBe('png')
  })

  test('test_image_uses_specified_format', async () => {
    const image = new ImageData({ source: SAMPLE_PNG_BYTES, format: 'jpeg' })
    const block = await buildMediaContentBlock(image)
    expect((block.image as { format: string }).format).toBe('jpeg')
  })
})

describe('coerceMultimodalInputValue', () => {
  test('test_passthrough_non_dict', () => {
    const mi = new MultimodalInput({ media: imageData(), instruction: 'x' })
    expect(coerceMultimodalInputValue(mi)).toBe(mi)
  })

  test('test_passthrough_string', () => {
    expect(coerceMultimodalInputValue('plain text')).toBe('plain text')
  })

  test('test_passthrough_dict_without_instruction', () => {
    const d = { foo: 'bar' }
    expect(coerceMultimodalInputValue(d)).toBe(d)
  })

  test('test_coerces_multimodal_dict', () => {
    const mi = new MultimodalInput({ media: imageData(), instruction: 'Describe' })
    const dumped = mi.toJSON()
    const coerced = coerceMultimodalInputValue(dumped)
    expect(coerced).toBeInstanceOf(MultimodalInput)
    expect((coerced as MultimodalInput).instruction).toBe('Describe')
  })
})

describe('composeMultimodalTestPrompt', () => {
  test('test_with_media_returns_list', async () => {
    const evalCase: EvaluationData = {
      input: new MultimodalInput({ media: imageData(), instruction: 'Describe this' }),
      actualOutput: 'A pixel',
      name: 'test',
    }
    const result = await composeMultimodalTestPrompt(evalCase, 'Test rubric')
    expect(Array.isArray(result)).toBe(true)
    const list = result as ContentBlockDict[]
    expect(list).toHaveLength(2)
    expect(list[0]).toHaveProperty('image')
    expect(list.at(-1)).toHaveProperty('text')
    expect(list.at(-1)!.text as string).toContain('<Output>A pixel</Output>')
    expect(list.at(-1)!.text as string).toContain('<Rubric>Test rubric</Rubric>')
  })

  test('test_multiple_media_items', async () => {
    const evalCase: EvaluationData = {
      input: new MultimodalInput({ media: [imageData(), imageData()], instruction: 'Compare these' }),
      actualOutput: 'They are the same',
      name: 'test',
    }
    const result = (await composeMultimodalTestPrompt(evalCase, 'Test rubric')) as ContentBlockDict[]
    expect(Array.isArray(result)).toBe(true)
    expect(result).toHaveLength(3)
    expect(result[0]).toHaveProperty('image')
    expect(result[1]).toHaveProperty('image')
    expect(result[2]).toHaveProperty('text')
  })

  test('test_includes_instruction_when_enabled', async () => {
    const evalCase: EvaluationData = {
      input: new MultimodalInput({ media: imageData(), instruction: 'Tell me about this' }),
      actualOutput: 'A pixel',
      name: 'test',
    }
    const result = await composeMultimodalTestPrompt(evalCase, 'Rubric', true)
    expect(imageText(result)).toContain('<Input>Tell me about this</Input>')
  })

  test('test_excludes_instruction_when_disabled', async () => {
    const evalCase: EvaluationData = {
      input: new MultimodalInput({ media: imageData(), instruction: 'Tell me about this' }),
      actualOutput: 'A pixel',
      name: 'test',
    }
    const result = await composeMultimodalTestPrompt(evalCase, 'Rubric', false)
    expect(imageText(result)).not.toContain('<Input>')
  })

  test('test_includes_context_in_input', async () => {
    const evalCase: EvaluationData = {
      input: new MultimodalInput({ media: imageData(), instruction: 'Analyze this', context: 'You are a doctor' }),
      actualOutput: 'Medical image',
      name: 'test',
    }
    const result = await composeMultimodalTestPrompt(evalCase, 'Rubric', true)
    const text = imageText(result)
    expect(text).toContain('Context: You are a doctor')
    expect(text).toContain('Instruction: Analyze this')
  })

  test('test_includes_expected_output', async () => {
    const evalCase: EvaluationData = {
      input: new MultimodalInput({ media: imageData(), instruction: 'Describe' }),
      actualOutput: 'A pixel',
      expectedOutput: 'A red pixel',
      name: 'test',
    }
    const result = await composeMultimodalTestPrompt(evalCase, 'Rubric')
    expect(imageText(result)).toContain('<ExpectedOutput>A red pixel</ExpectedOutput>')
  })

  test('test_excludes_expected_output_when_none', async () => {
    const evalCase: EvaluationData = {
      input: new MultimodalInput({ media: imageData(), instruction: 'Describe' }),
      actualOutput: 'A pixel',
      name: 'test',
    }
    const result = await composeMultimodalTestPrompt(evalCase, 'Rubric')
    expect(imageText(result)).not.toContain('<ExpectedOutput>')
  })

  test('test_raises_when_actual_output_missing', async () => {
    const evalCase: EvaluationData = {
      input: new MultimodalInput({ media: imageData(), instruction: 'Describe' }),
      name: 'test',
    }
    await expect(composeMultimodalTestPrompt(evalCase, 'Rubric')).rejects.toThrow(/task function return the output/)
  })

  test('test_plain_text_input_returns_string', async () => {
    const evalCase: EvaluationData = { input: 'plain text input', actualOutput: 'Some output', name: 'test' }
    const result = await composeMultimodalTestPrompt(evalCase, 'Rubric', true)
    expect(typeof result).toBe('string')
    expect(result as string).toContain('<Input>plain text input</Input>')
  })

  test('test_empty_media_warns_and_falls_back', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const evalCase: EvaluationData = {
      input: new MultimodalInput({ media: [], instruction: 'Describe' }),
      actualOutput: 'Some output',
      name: 'test',
    }
    const result = await composeMultimodalTestPrompt(evalCase, 'Rubric')
    expect(warn.mock.calls.some((call) => String(call[0]).toLowerCase().includes('empty media'))).toBe(true)
    expect(typeof result).toBe('string')
    warn.mockRestore()
  })

  test('test_plain_text_input_does_not_warn', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const evalCase: EvaluationData = { input: 'plain text', actualOutput: 'Some output', name: 'test' }
    await composeMultimodalTestPrompt(evalCase, 'Rubric')
    expect(warn.mock.calls.some((call) => String(call[0]).toLowerCase().includes('media'))).toBe(false)
    warn.mockRestore()
  })

  test('test_string_media_resolved_to_image_data', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mm-'))
    const imgPath = join(dir, 'test.png')
    writeFileSync(imgPath, Buffer.from(SAMPLE_PNG_BYTES))
    const evalCase: EvaluationData = {
      input: new MultimodalInput({ media: imgPath, instruction: 'Describe' }),
      actualOutput: 'A pixel',
      name: 'test',
    }
    const result = (await composeMultimodalTestPrompt(evalCase, 'Rubric')) as ContentBlockDict[]
    expect(Array.isArray(result)).toBe(true)
    expect(result[0]).toHaveProperty('image')
  })

  test('test_score_instruction_in_text', async () => {
    const evalCase: EvaluationData = {
      input: new MultimodalInput({ media: imageData(), instruction: 'Describe' }),
      actualOutput: 'A pixel',
      name: 'test',
    }
    const result = await composeMultimodalTestPrompt(evalCase, 'Rubric')
    expect(imageText(result)).toContain('DECIMAL BETWEEN 0.0 AND 1.0')
  })

  test('test_round_tripped_dict_input_produces_content_blocks', async () => {
    const multimodalInput = new MultimodalInput({ media: imageData(), instruction: 'Describe' })
    const dumpedInput = multimodalInput.toJSON()
    const evalCase: EvaluationData = { input: dumpedInput, actualOutput: 'A pixel', name: 'test' }
    const result = (await composeMultimodalTestPrompt(evalCase, 'Rubric')) as ContentBlockDict[]
    expect(Array.isArray(result)).toBe(true)
    expect(result[0]).toHaveProperty('image')
    expect(result.at(-1)).toHaveProperty('text')
  })
})
