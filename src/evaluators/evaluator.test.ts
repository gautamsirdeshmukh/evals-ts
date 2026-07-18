import type { Model } from '@strands-agents/sdk'
import { describe, expect, test } from 'vitest'
import type { EvaluationData, EvaluationOutput } from '../types/evaluation.js'
import {
  AssistantMessage,
  type HistoryEntry,
  TextContent,
  ToolCallContent,
  ToolConfig,
  ToolResultContent,
  UserMessage,
} from '../types/trace.js'
import { DEFAULT_BEDROCK_MODEL_ID, Evaluator } from './evaluator.js'
import { OutputEvaluator } from './output-evaluator.js'

/** Simple implementation for testing. */
class SimpleEvaluator extends Evaluator<string, string> {
  override evaluate(evaluationCase: EvaluationData<string, string>): EvaluationOutput[] {
    const score = evaluationCase.actualOutput === evaluationCase.expectedOutput ? 1.0 : 0.0
    return [{ score, testPass: score > 0.5, reason: 'Test evaluation' }]
  }

  // Test accessors for protected base-class helpers (Python leading-underscore methods).
  hasTextContentPublic(message: Exclude<HistoryEntry, unknown[]>): boolean {
    return this.hasTextContent(message)
  }
  extractTextContentPublic(message: Exclude<HistoryEntry, unknown[]>): string {
    return this.extractTextContent(message)
  }
  formatToolsPublic(tools: ToolConfig[]): string {
    return this.formatTools(tools)
  }
  getModelIdPublic(model: Model | string | null | undefined): string {
    return this.getModelId(model)
  }
}

function evaluationData(): EvaluationData<string, string> {
  return { input: 'test input', actualOutput: 'actual', expectedOutput: 'expected', name: 'case' }
}

describe('Evaluator', () => {
  test('test_evaluator_not_implemented_evaluate', () => {
    const evaluator = new Evaluator<string, string>()
    expect(() => evaluator.evaluate(evaluationData())).toThrow(/must be implemented/)
  })

  test('test_evaluator_evaluate_async_delegates_to_evaluate', async () => {
    const evaluator = new Evaluator<string, string>()
    await expect(evaluator.evaluateAsync(evaluationData())).rejects.toThrow(/must be implemented/)
  })

  test('test_evaluator_evaluate_async_fallback_calls_evaluate', async () => {
    const evaluator = new SimpleEvaluator()
    const result = await evaluator.evaluateAsync(evaluationData())
    expect(result[0]!.score).toBe(0.0)
    expect(result[0]!.testPass).toBe(false)
  })

  test('test_evaluator_custom_implementation', () => {
    const evaluator = new SimpleEvaluator()
    const result = evaluator.evaluate(evaluationData())
    expect(result[0]!.score).toBe(0.0)
    expect(result[0]!.testPass).toBe(false)
    expect(result[0]!.reason).toBe('Test evaluation')
  })

  test('test_evaluator_custom_evaluate_async', async () => {
    const evaluator = new SimpleEvaluator()
    const result = await evaluator.evaluateAsync(evaluationData())
    expect(result[0]!.score).toBe(0.0)
    expect(result[0]!.testPass).toBe(false)
    expect(result[0]!.reason).toBe('Test evaluation')
  })

  test('test_to_dict_evaluator', () => {
    const evaluator = new Evaluator()
    const evaluatorDict = evaluator.toJSON()
    expect(evaluatorDict.evaluator_type).toBe('Evaluator')
    expect(Object.keys(evaluatorDict)).toHaveLength(1)
  })

  test('test_get_model_id_with_string', () => {
    const evaluator = new SimpleEvaluator()
    expect(evaluator.getModelIdPublic('anthropic.claude-3-5-sonnet-20241022-v2:0')).toBe(
      'anthropic.claude-3-5-sonnet-20241022-v2:0',
    )
  })

  test('test_get_model_id_with_none', () => {
    const evaluator = new SimpleEvaluator()
    expect(evaluator.getModelIdPublic(null)).toBe(DEFAULT_BEDROCK_MODEL_ID)
  })

  test('test_get_model_id_with_model_instance', () => {
    const evaluator = new SimpleEvaluator()
    const mockModel = { modelId: 'test-model-id' } as Model
    expect(evaluator.getModelIdPublic(mockModel)).toBe('test-model-id')
  })

  test('test_get_model_id_with_model_instance_no_config', () => {
    const evaluator = new SimpleEvaluator()
    const mockModel = {} as Model
    expect(evaluator.getModelIdPublic(mockModel)).toBe('')
  })

  test('test_to_dict_with_model_instance', () => {
    const mockModel = { modelId: 'test-model-123' } as Model
    const evaluator = new OutputEvaluator({ rubric: 'test rubric', model: mockModel })
    const evaluatorDict = evaluator.toJSON()
    expect(evaluatorDict.evaluator_type).toBe('OutputEvaluator')
    expect(evaluatorDict.rubric).toBe('test rubric')
    expect(evaluatorDict).not.toHaveProperty('model')
    expect(evaluatorDict.model_id).toBe('test-model-123')
  })

  test('test_to_dict_with_string_model', () => {
    const evaluator = new OutputEvaluator({ rubric: 'test rubric', model: 'bedrock-model-id' })
    const evaluatorDict = evaluator.toJSON()
    expect(evaluatorDict.evaluator_type).toBe('OutputEvaluator')
    expect(evaluatorDict.rubric).toBe('test rubric')
    expect(evaluatorDict.model).toBe('bedrock-model-id')
  })

  test('test_to_dict_with_none_model', () => {
    const evaluator = new OutputEvaluator({ rubric: 'test rubric', model: null })
    const evaluatorDict = evaluator.toJSON()
    expect(evaluatorDict.evaluator_type).toBe('OutputEvaluator')
    expect(evaluatorDict.rubric).toBe('test rubric')
    expect(evaluatorDict).not.toHaveProperty('model')
    expect(evaluatorDict.model_id).toBe(DEFAULT_BEDROCK_MODEL_ID)
  })

  test('test_has_text_content_with_single_text_at_start', () => {
    const evaluator = new SimpleEvaluator()
    const msg = new AssistantMessage({ content: [new TextContent({ text: 'Hello' })] })
    expect(evaluator.hasTextContentPublic(msg)).toBe(true)
  })

  test('test_has_text_content_with_text_after_tool_call', () => {
    const evaluator = new SimpleEvaluator()
    const msg = new AssistantMessage({
      content: [
        new ToolCallContent({ name: 'calculator', arguments: { x: 1 }, toolCallId: 't1' }),
        new TextContent({ text: 'Let me calculate that' }),
      ],
    })
    expect(evaluator.hasTextContentPublic(msg)).toBe(true)
  })

  test('test_has_text_content_with_no_text', () => {
    const evaluator = new SimpleEvaluator()
    const msg = new AssistantMessage({
      content: [new ToolCallContent({ name: 'calculator', arguments: { x: 1 }, toolCallId: 't1' })],
    })
    expect(evaluator.hasTextContentPublic(msg)).toBe(false)
  })

  test('test_has_text_content_with_multiple_text_blocks', () => {
    const evaluator = new SimpleEvaluator()
    const msg = new AssistantMessage({
      content: [new TextContent({ text: 'Hello' }), new TextContent({ text: 'World' })],
    })
    expect(evaluator.hasTextContentPublic(msg)).toBe(true)
  })

  test('test_has_text_content_with_empty_content', () => {
    const evaluator = new SimpleEvaluator()
    const msg = new AssistantMessage({ content: [] })
    expect(evaluator.hasTextContentPublic(msg)).toBe(false)
  })

  test('test_extract_text_content_single_block', () => {
    const evaluator = new SimpleEvaluator()
    const msg = new UserMessage({ content: [new TextContent({ text: 'Hello world' })] })
    expect(evaluator.extractTextContentPublic(msg)).toBe('Hello world')
  })

  test('test_extract_text_content_multiple_blocks', () => {
    const evaluator = new SimpleEvaluator()
    const msg = new AssistantMessage({
      content: [new TextContent({ text: 'Hello' }), new TextContent({ text: 'world' })],
    })
    expect(evaluator.extractTextContentPublic(msg)).toBe('Hello world')
  })

  test('test_extract_text_content_text_not_at_start', () => {
    const evaluator = new SimpleEvaluator()
    const msg = new AssistantMessage({
      content: [
        new ToolCallContent({ name: 'calculator', arguments: { x: 1 }, toolCallId: 't1' }),
        new TextContent({ text: 'Let me calculate' }),
      ],
    })
    expect(evaluator.extractTextContentPublic(msg)).toBe('Let me calculate')
  })

  test('test_extract_text_content_mixed_content', () => {
    const evaluator = new SimpleEvaluator()
    const msg = new AssistantMessage({
      content: [
        new TextContent({ text: 'First text' }),
        new ToolCallContent({ name: 'calculator', arguments: { x: 1 }, toolCallId: 't1' }),
        new TextContent({ text: 'Second text' }),
      ],
    })
    expect(evaluator.extractTextContentPublic(msg)).toBe('First text Second text')
  })

  test('test_extract_text_content_no_text', () => {
    const evaluator = new SimpleEvaluator()
    const msg = new AssistantMessage({
      content: [new ToolCallContent({ name: 'calculator', arguments: { x: 1 }, toolCallId: 't1' })],
    })
    expect(evaluator.extractTextContentPublic(msg)).toBe('')
  })

  test('test_extract_text_content_empty_content', () => {
    const evaluator = new SimpleEvaluator()
    const msg = new UserMessage({ content: [] })
    expect(evaluator.extractTextContentPublic(msg)).toBe('')
  })

  test('test_extract_text_content_user_message_with_tool_result', () => {
    const evaluator = new SimpleEvaluator()
    const msg = new UserMessage({
      content: [
        new ToolResultContent({ content: 'Result: 42', toolCallId: 't1' }),
        new TextContent({ text: "Here's the result" }),
      ],
    })
    expect(evaluator.extractTextContentPublic(msg)).toBe("Here's the result")
  })

  test('test_get_name_defaults_to_class_name', () => {
    const evaluator = new SimpleEvaluator()
    expect(evaluator.getName()).toBe('SimpleEvaluator')
    expect(evaluator.getName()).toBe(evaluator.getTypeName())
  })

  test('test_get_name_uses_explicit_name', () => {
    const evaluator = new SimpleEvaluator({ name: 'my_simple_check' })
    expect(evaluator.getName()).toBe('my_simple_check')
    expect(evaluator.getTypeName()).toBe('SimpleEvaluator')
  })
})

describe('TestFormatTools', () => {
  const evaluator = new SimpleEvaluator()

  test('test_format_tools_no_parameters', () => {
    const tools = [new ToolConfig({ name: 'get_time', description: 'Returns the current time' })]
    expect(evaluator.formatToolsPublic(tools)).toBe('- get_time: Returns the current time')
  })

  test('test_format_tools_no_description', () => {
    const tools = [new ToolConfig({ name: 'noop', description: null })]
    expect(evaluator.formatToolsPublic(tools)).toBe('- noop: No description')
  })

  test('test_format_tools_with_parameters_required_and_optional', () => {
    const tools = [
      new ToolConfig({
        name: 'search',
        description: 'Search the web',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'Search query' },
            limit: { type: 'integer', description: 'Max results' },
          },
          required: ['query'],
        },
      }),
    ]
    const expected =
      '- search: Search the web\n' +
      '  Parameters:\n' +
      '    - query (string (required)): Search query\n' +
      '    - limit (integer): Max results'
    expect(evaluator.formatToolsPublic(tools)).toBe(expected)
  })

  test('test_format_tools_parameter_missing_description', () => {
    const tools = [
      new ToolConfig({
        name: 'ping',
        description: 'Ping a host',
        parameters: { type: 'object', properties: { host: { type: 'string' } }, required: ['host'] },
      }),
    ]
    const expected = '- ping: Ping a host\n  Parameters:\n    - host (string (required)): '
    expect(evaluator.formatToolsPublic(tools)).toBe(expected)
  })

  test('test_format_tools_empty_properties', () => {
    const tools = [
      new ToolConfig({
        name: 'health_check',
        description: 'Check system health',
        parameters: { type: 'object', properties: {} },
      }),
    ]
    const result = evaluator.formatToolsPublic(tools)
    expect(result).toBe('- health_check: Check system health')
    expect(result).not.toContain('Parameters:')
  })

  test('test_format_tools_parameters_without_properties_key', () => {
    const tools = [
      new ToolConfig({
        name: 'reset',
        description: 'Reset state',
        parameters: { type: 'object', required: ['confirm'] },
      }),
    ]
    const result = evaluator.formatToolsPublic(tools)
    expect(result).toBe('- reset: Reset state')
    expect(result).not.toContain('Parameters:')
  })

  test('test_format_tools_multiple_tools', () => {
    const tools = [
      new ToolConfig({ name: 'tool_a', description: 'First tool' }),
      new ToolConfig({
        name: 'tool_b',
        description: 'Second tool',
        parameters: { type: 'object', properties: { x: { type: 'number', description: 'A number' } }, required: ['x'] },
      }),
    ]
    const expected = '- tool_a: First tool\n- tool_b: Second tool\n  Parameters:\n    - x (number (required)): A number'
    expect(evaluator.formatToolsPublic(tools)).toBe(expected)
  })
})
