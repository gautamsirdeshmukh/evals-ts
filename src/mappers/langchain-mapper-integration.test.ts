/**
 * Integration tests for LangChain mappers with the evaluation pipeline.
 *
 * These tests verify that the LangChain mappers (both Traceloop/OpenLLMetry and OpenInference)
 * correctly integrate with the strands-evals evaluation framework.
 */

import { describe, expect, it } from 'vitest'
import { Case } from '../case.js'
import { Experiment } from '../experiment.js'
import { Evaluator } from '../evaluators/index.js'
import { LangChainOtelSessionMapper, OpenInferenceSessionMapper, detectOtelMapper } from './index.js'
import { AgentInvocationSpan, ToolExecutionSpan, isSession } from '../types/trace.js'
import type { EvaluationData, EvaluationOutput, TaskOutput } from '../types/evaluation.js'

const TRACELOOP_SCOPE = 'opentelemetry.instrumentation.langchain'
const OPENINFERENCE_SCOPE = 'openinference.instrumentation.langchain'

/** Build a span dict for Traceloop/OpenLLMetry LangChain traces. */
function makeTraceloopSpan(
  options: {
    traceId?: string
    spanId?: string
    parentSpanId?: string | null
    name?: string
    attributes?: Record<string, any> | null
    startTime?: number
    endTime?: number
  } = {},
): Record<string, any> {
  const {
    traceId = 'trace-1',
    spanId = 'span-1',
    parentSpanId = null,
    name = 'test-span',
    attributes = null,
    startTime = 1700000000000000000,
    endTime = 1700000001000000000,
  } = options
  return {
    trace_id: traceId,
    span_id: spanId,
    parent_span_id: parentSpanId,
    name,
    start_time: startTime,
    end_time: endTime,
    attributes: attributes ?? {},
    scope: { name: TRACELOOP_SCOPE, version: '0.1.0' },
    status: { code: 'OK' },
    span_events: [],
  }
}

/** Build a span dict for OpenInference LangChain traces. */
function makeOpeninferenceSpan(
  options: {
    traceId?: string
    spanId?: string
    parentSpanId?: string | null
    name?: string
    attributes?: Record<string, any> | null
    startTime?: number
    endTime?: number
  } = {},
): Record<string, any> {
  const {
    traceId = 'trace-1',
    spanId = 'span-1',
    parentSpanId = null,
    name = 'test-span',
    attributes = null,
    startTime = 1700000000000000000,
    endTime = 1700000001000000000,
  } = options
  return {
    trace_id: traceId,
    span_id: spanId,
    parent_span_id: parentSpanId,
    name,
    start_time: startTime,
    end_time: endTime,
    attributes: attributes ?? {},
    scope: { name: OPENINFERENCE_SCOPE, version: '0.1.0' },
    status: { code: 'OK' },
    span_events: [],
  }
}

/** Create a complete Traceloop agent trace with inference, tool use, and agent invocation spans. */
function createTraceloopAgentTrace(
  userQuery: string,
  agentResponse: string,
  toolName: string,
  toolResult: string,
): Record<string, any>[] {
  const traceId = 'trace-weather-1'

  // LLM inference span with tool call
  const inferenceSpan = makeTraceloopSpan({
    traceId,
    spanId: 'span-llm-1',
    attributes: {
      'llm.request.type': 'chat',
      'gen_ai.prompt.0.role': 'user',
      'gen_ai.prompt.0.content': userQuery,
      'gen_ai.completion.0.role': 'assistant',
      'gen_ai.completion.0.content': 'Let me check that for you.',
      'gen_ai.completion.0.tool_calls.0.name': toolName,
      'gen_ai.completion.0.tool_calls.0.arguments': JSON.stringify({ city: 'Seattle' }),
      'gen_ai.completion.0.tool_calls.0.id': 'tc-1',
      'llm.request.functions.0.name': toolName,
      'llm.request.functions.0.description': 'Get current weather for a city',
    },
  })

  // Tool execution span
  const toolSpan = makeTraceloopSpan({
    traceId,
    spanId: 'span-tool-1',
    attributes: {
      'traceloop.span.kind': 'tool',
      'traceloop.entity.name': toolName,
      'traceloop.entity.input': JSON.stringify({ inputs: { city: 'Seattle' } }),
      'traceloop.entity.output': JSON.stringify({
        output: { kwargs: { content: toolResult, tool_call_id: 'tc-1', status: 'success' } },
      }),
    },
  })

  // Final LLM inference span after tool result
  const inferenceSpan2 = makeTraceloopSpan({
    traceId,
    spanId: 'span-llm-2',
    attributes: {
      'llm.request.type': 'chat',
      'gen_ai.prompt.0.role': 'user',
      'gen_ai.prompt.0.content': `Tool result: ${toolResult}`,
      'gen_ai.completion.0.role': 'assistant',
      'gen_ai.completion.0.content': agentResponse,
    },
  })

  // Workflow/agent invocation span
  const workflowSpan = makeTraceloopSpan({
    traceId,
    spanId: 'span-workflow-1',
    attributes: {
      'traceloop.span.kind': 'workflow',
      'traceloop.entity.input': JSON.stringify({
        inputs: { messages: [{ kwargs: { content: userQuery, type: 'human' } }] },
      }),
      'traceloop.entity.output': JSON.stringify({
        outputs: { messages: [{ kwargs: { content: agentResponse, type: 'ai' } }] },
      }),
    },
  })

  return [inferenceSpan, toolSpan, inferenceSpan2, workflowSpan]
}

/** Create a complete OpenInference agent trace with LLM, tool, and chain spans. */
function createOpeninferenceAgentTrace(
  userQuery: string,
  agentResponse: string,
  toolName: string,
  toolResult: string,
): Record<string, any>[] {
  const traceId = 'trace-weather-2'

  // LLM span with tool call
  const llmSpan = makeOpeninferenceSpan({
    traceId,
    spanId: 'span-llm-1',
    attributes: {
      'openinference.span.kind': 'LLM',
      'llm.input_messages.0.message.role': 'user',
      'llm.input_messages.0.message.content': userQuery,
      'llm.output_messages.0.message.role': 'assistant',
      'llm.output_messages.0.message.content': 'Let me check that for you.',
      'llm.output_messages.0.message.tool_calls.0.tool_call.function.name': toolName,
      'llm.output_messages.0.message.tool_calls.0.tool_call.function.arguments': JSON.stringify({ city: 'Seattle' }),
      'llm.output_messages.0.message.tool_calls.0.tool_call.id': 'tc-1',
      'llm.tools.0.tool.json_schema': JSON.stringify({
        name: toolName,
        description: 'Get current weather for a city',
        input_schema: { type: 'object' },
      }),
    },
  })

  // Tool span
  const toolSpan = makeOpeninferenceSpan({
    traceId,
    spanId: 'span-tool-1',
    name: toolName,
    attributes: {
      'openinference.span.kind': 'TOOL',
      'tool.name': toolName,
      'input.value': JSON.stringify({ city: 'Seattle' }),
      'output.value': JSON.stringify({ content: toolResult, tool_call_id: 'tc-1', status: 'success' }),
    },
  })

  // Final LLM span
  const llmSpan2 = makeOpeninferenceSpan({
    traceId,
    spanId: 'span-llm-2',
    attributes: {
      'openinference.span.kind': 'LLM',
      'llm.input_messages.0.message.role': 'user',
      'llm.input_messages.0.message.content': `Tool result: ${toolResult}`,
      'llm.output_messages.0.message.role': 'assistant',
      'llm.output_messages.0.message.content': agentResponse,
    },
  })

  // Chain/LangGraph span (agent invocation)
  const chainSpan = makeOpeninferenceSpan({
    traceId,
    spanId: 'span-chain-1',
    name: 'LangGraph',
    attributes: {
      'openinference.span.kind': 'CHAIN',
      'input.value': JSON.stringify({ messages: [{ kwargs: { content: userQuery, type: 'human' } }] }),
      'output.value': JSON.stringify({ messages: [{ kwargs: { content: agentResponse, type: 'ai' } }] }),
    },
  })

  return [llmSpan, toolSpan, llmSpan2, chainSpan]
}

/** Evaluator that checks trajectory has expected tool usage. */
class TrajectoryCheckEvaluator extends Evaluator<string, string> {
  private checkTrajectory(evaluationCase: EvaluationData<string, string>): EvaluationOutput[] {
    const trajectory = evaluationCase.actualTrajectory
    const expectedTool = String((evaluationCase.metadata ?? {}).expected_tool)

    if (!trajectory || !isSession(trajectory)) {
      return [{ score: 0.0, testPass: false, reason: 'No trajectory found' }]
    }

    // Find tool execution spans
    let toolFound = false
    for (const trace of trajectory.traces) {
      for (const span of trace.spans) {
        if (span instanceof ToolExecutionSpan) {
          if (span.toolCall.name === expectedTool) {
            toolFound = true
            break
          }
        }
      }
    }

    if (toolFound) {
      return [{ score: 1.0, testPass: true, reason: `Found expected tool: ${expectedTool}` }]
    }
    return [{ score: 0.0, testPass: false, reason: `Expected tool '${expectedTool}' not found in trajectory` }]
  }

  override evaluate(evaluationCase: EvaluationData<string, string>): EvaluationOutput[] {
    return this.checkTrajectory(evaluationCase)
  }

  override async evaluateAsync(evaluationCase: EvaluationData<string, string>): Promise<EvaluationOutput[]> {
    return this.checkTrajectory(evaluationCase)
  }
}

describe('MapperAutoDetection', () => {
  it('detect_traceloop_mapper', () => {
    const spans = createTraceloopAgentTrace("What's the weather?", "It's sunny.", 'get_weather', 'Sunny, 72F')
    const mapper = detectOtelMapper(spans)
    expect(mapper).toBeInstanceOf(LangChainOtelSessionMapper)
  })

  it('detect_openinference_mapper', () => {
    const spans = createOpeninferenceAgentTrace("What's the weather?", "It's sunny.", 'get_weather', 'Sunny, 72F')
    const mapper = detectOtelMapper(spans)
    expect(mapper).toBeInstanceOf(OpenInferenceSessionMapper)
  })
})

describe('TraceloopMapperIntegration', () => {
  it('mapper_produces_valid_session', () => {
    const spans = createTraceloopAgentTrace(
      "What's the weather in Seattle?",
      'The weather in Seattle is rainy, 55F.',
      'get_weather',
      'Rainy, 55F',
    )

    const mapper = new LangChainOtelSessionMapper()
    const session = mapper.mapToSession(spans, 'test-session')

    expect(session.sessionId).toBe('test-session')
    expect(session.traces).toHaveLength(1)

    const spanTypes = session.traces[0]!.spans.map((s) => s.constructor.name)
    expect(spanTypes).toContain('InferenceSpan')
    expect(spanTypes).toContain('ToolExecutionSpan')
    expect(spanTypes).toContain('AgentInvocationSpan')
  })

  it('evaluation_with_traceloop_mapper', async () => {
    const testCases = [
      new Case<string, string>({
        name: 'weather-seattle',
        input: "What's the weather in Seattle?",
        metadata: { expected_tool: 'get_weather' },
      }),
    ]

    const taskFunction = (evaluationCase: Case<string, string>): TaskOutput<string, string> => {
      const spans = createTraceloopAgentTrace(
        evaluationCase.input,
        'The weather in Seattle is rainy, 55F.',
        'get_weather',
        'Rainy, 55F',
      )
      const mapper = detectOtelMapper(spans)
      const session = mapper.mapToSession(spans, evaluationCase.sessionId)
      return {
        output: 'The weather in Seattle is rainy, 55F.',
        trajectory: session,
      }
    }

    const experiment = new Experiment({ cases: testCases, evaluators: [new TrajectoryCheckEvaluator()] })
    const report = await experiment.runEvaluations(taskFunction)

    expect(report.scores[0]).toBe(1.0)
    expect(report.testPasses[0]).toBe(true)
  })

  it('traceloop_mapper_extracts_tools', () => {
    const spans = createTraceloopAgentTrace("What's the weather?", 'Sunny!', 'get_weather', 'Sunny')

    const mapper = new LangChainOtelSessionMapper()
    const session = mapper.mapToSession(spans, 'test-session')

    const agentSpans = session.traces[0]!.spans.filter(
      (s): s is AgentInvocationSpan => s instanceof AgentInvocationSpan,
    )
    expect(agentSpans).toHaveLength(1)
    expect(agentSpans[0]!.availableTools).toHaveLength(1)
    expect(agentSpans[0]!.availableTools[0]!.name).toBe('get_weather')
  })
})

describe('OpenInferenceMapperIntegration', () => {
  it('mapper_produces_valid_session', () => {
    const spans = createOpeninferenceAgentTrace(
      "What's the weather in Tokyo?",
      'The weather in Tokyo is clear, 68F.',
      'get_weather',
      'Clear, 68F',
    )

    const mapper = new OpenInferenceSessionMapper()
    const session = mapper.mapToSession(spans, 'test-session')

    expect(session.sessionId).toBe('test-session')
    expect(session.traces).toHaveLength(1)

    const spanTypes = session.traces[0]!.spans.map((s) => s.constructor.name)
    expect(spanTypes).toContain('InferenceSpan')
    expect(spanTypes).toContain('ToolExecutionSpan')
    expect(spanTypes).toContain('AgentInvocationSpan')
  })

  it('evaluation_with_openinference_mapper', async () => {
    const testCases = [
      new Case<string, string>({
        name: 'weather-tokyo',
        input: "What's the weather in Tokyo?",
        metadata: { expected_tool: 'get_weather' },
      }),
    ]

    const taskFunction = (evaluationCase: Case<string, string>): TaskOutput<string, string> => {
      const spans = createOpeninferenceAgentTrace(
        evaluationCase.input,
        'The weather in Tokyo is clear, 68F.',
        'get_weather',
        'Clear, 68F',
      )
      const mapper = detectOtelMapper(spans)
      const session = mapper.mapToSession(spans, evaluationCase.sessionId)
      return {
        output: 'The weather in Tokyo is clear, 68F.',
        trajectory: session,
      }
    }

    const experiment = new Experiment({ cases: testCases, evaluators: [new TrajectoryCheckEvaluator()] })
    const report = await experiment.runEvaluations(taskFunction)

    expect(report.scores[0]).toBe(1.0)
    expect(report.testPasses[0]).toBe(true)
  })

  it('openinference_mapper_extracts_tools', () => {
    const spans = createOpeninferenceAgentTrace("What's the weather?", 'Sunny!', 'get_weather', 'Sunny')

    const mapper = new OpenInferenceSessionMapper()
    const session = mapper.mapToSession(spans, 'test-session')

    const agentSpans = session.traces[0]!.spans.filter(
      (s): s is AgentInvocationSpan => s instanceof AgentInvocationSpan,
    )
    expect(agentSpans).toHaveLength(1)
    expect(agentSpans[0]!.availableTools).toHaveLength(1)
    expect(agentSpans[0]!.availableTools[0]!.name).toBe('get_weather')
  })
})

describe('MultipleCasesEvaluation', () => {
  it('multiple_traceloop_cases', async () => {
    const testCases = [
      new Case<string, string>({
        name: 'weather-seattle',
        input: "What's the weather in Seattle?",
        metadata: { expected_tool: 'get_weather' },
      }),
      new Case<string, string>({
        name: 'weather-tokyo',
        input: 'Tell me the weather in Tokyo',
        metadata: { expected_tool: 'get_weather' },
      }),
    ]

    const weatherData: Record<string, string> = {
      Seattle: 'Rainy, 55F',
      Tokyo: 'Clear, 68F',
    }

    const taskFunction = (evaluationCase: Case<string, string>): TaskOutput<string, string> => {
      const city = evaluationCase.input.includes('Seattle') ? 'Seattle' : 'Tokyo'
      const weather = weatherData[city]!
      const spans = createTraceloopAgentTrace(
        evaluationCase.input,
        `The weather in ${city} is ${weather}.`,
        'get_weather',
        weather,
      )
      const mapper = detectOtelMapper(spans)
      const session = mapper.mapToSession(spans, evaluationCase.sessionId)
      return {
        output: `The weather in ${city} is ${weather}.`,
        trajectory: session,
      }
    }

    const experiment = new Experiment({ cases: testCases, evaluators: [new TrajectoryCheckEvaluator()] })
    const report = await experiment.runEvaluations(taskFunction)

    expect(report.scores).toHaveLength(2)
    expect(report.scores.every((score) => score === 1.0)).toBe(true)
    expect(report.testPasses.every(Boolean)).toBe(true)
    expect(report.overallScore).toBe(1.0)
  })

  it('multiple_openinference_cases', async () => {
    const testCases = [
      new Case<string, string>({
        name: 'weather-london',
        input: "What's the weather in London?",
        metadata: { expected_tool: 'get_weather' },
      }),
      new Case<string, string>({
        name: 'weather-paris',
        input: 'Tell me the weather in Paris',
        metadata: { expected_tool: 'get_weather' },
      }),
    ]

    const weatherData: Record<string, string> = {
      London: 'Cloudy, 60F',
      Paris: 'Partly cloudy, 65F',
    }

    const taskFunction = (evaluationCase: Case<string, string>): TaskOutput<string, string> => {
      const city = evaluationCase.input.includes('London') ? 'London' : 'Paris'
      const weather = weatherData[city]!
      const spans = createOpeninferenceAgentTrace(
        evaluationCase.input,
        `The weather in ${city} is ${weather}.`,
        'get_weather',
        weather,
      )
      const mapper = detectOtelMapper(spans)
      const session = mapper.mapToSession(spans, evaluationCase.sessionId)
      return {
        output: `The weather in ${city} is ${weather}.`,
        trajectory: session,
      }
    }

    const experiment = new Experiment({ cases: testCases, evaluators: [new TrajectoryCheckEvaluator()] })
    const report = await experiment.runEvaluations(taskFunction)

    expect(report.scores).toHaveLength(2)
    expect(report.scores.every((score) => score === 1.0)).toBe(true)
    expect(report.testPasses.every(Boolean)).toBe(true)
  })
})

describe('async evaluation with langchain mappers', () => {
  it('async_evaluation_with_langchain_mappers', async () => {
    const testCases = [
      new Case<string, string>({
        name: 'weather-async',
        input: "What's the weather in New York?",
        metadata: { expected_tool: 'get_weather' },
      }),
    ]

    const asyncTask = async (evaluationCase: Case<string, string>): Promise<TaskOutput<string, string>> => {
      const spans = createTraceloopAgentTrace(
        evaluationCase.input,
        'The weather in New York is sunny, 72F.',
        'get_weather',
        'Sunny, 72F',
      )
      const mapper = detectOtelMapper(spans)
      const session = mapper.mapToSession(spans, evaluationCase.sessionId)
      return {
        output: 'The weather in New York is sunny, 72F.',
        trajectory: session,
      }
    }

    const experiment = new Experiment({ cases: testCases, evaluators: [new TrajectoryCheckEvaluator()] })
    const report = await experiment.runEvaluationsAsync(asyncTask)

    expect(report.scores[0]).toBe(1.0)
    expect(report.testPasses[0]).toBe(true)
  })
})
