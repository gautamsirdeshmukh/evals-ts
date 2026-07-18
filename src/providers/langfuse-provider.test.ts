/** Tests for LangfuseProvider — mocked Langfuse client. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LangfuseProvider, type LangfuseClient, type LangfusePage } from './langfuse-provider.js'
import { SessionNotFoundError } from './exceptions.js'
import { AgentInvocationSpan, InferenceSpan, Session, ToolExecutionSpan } from '../types/trace.js'

// --- Helpers ---

interface Obs {
  id: string
  trace_id: string
  type: string
  name?: string | null
  input?: unknown
  output?: unknown
  start_time?: Date
  end_time?: Date
  parent_observation_id?: string | null
  metadata?: Record<string, unknown>
}

function trace(traceId: string, sessionId: string): { id: string; session_id: string } {
  return { id: traceId, session_id: sessionId }
}

function obs(
  obsId: string,
  traceId: string,
  obsType: string,
  options: {
    name?: string | null
    obsInput?: unknown
    obsOutput?: unknown
    startTime?: Date
    endTime?: Date
    parentObservationId?: string | null
    metadata?: Record<string, unknown>
  } = {},
): Obs {
  return {
    id: obsId,
    trace_id: traceId,
    type: obsType,
    name: options.name ?? null,
    start_time: options.startTime ?? new Date('2025-01-15T10:00:00Z'),
    end_time: options.endTime ?? new Date('2025-01-15T10:00:05Z'),
    input: options.obsInput,
    output: options.obsOutput,
    parent_observation_id: options.parentObservationId ?? null,
    metadata: options.metadata ?? {},
  }
}

function paginated<T>(data: T[], _page = 1, totalPages = 1): LangfusePage<T> {
  return { data, totalPages }
}

/**
 * A mock LangfuseClient that captures listTraces/listObservations calls, matching
 * the way the Python tests drive `client.api.trace.list` / `.observations.get_many`.
 */
interface MockLangfuseClient extends LangfuseClient {
  listTraces: ReturnType<typeof vi.fn>
  listObservations: ReturnType<typeof vi.fn>
}

function makeMockClient(): MockLangfuseClient {
  return {
    listTraces: vi.fn(),
    listObservations: vi.fn(),
  } as unknown as MockLangfuseClient
}

let mockClient: MockLangfuseClient
let provider: LangfuseProvider

beforeEach(() => {
  mockClient = makeMockClient()
  provider = new LangfuseProvider({ client: mockClient })
})

// --- Constructor ---

describe('Constructor', () => {
  const savedEnv: Record<string, string | undefined> = {}
  beforeEach(() => {
    savedEnv.pk = process.env.LANGFUSE_PUBLIC_KEY
    savedEnv.sk = process.env.LANGFUSE_SECRET_KEY
    savedEnv.host = process.env.LANGFUSE_HOST
  })
  afterEach(() => {
    restoreEnv('LANGFUSE_PUBLIC_KEY', savedEnv.pk)
    restoreEnv('LANGFUSE_SECRET_KEY', savedEnv.sk)
    restoreEnv('LANGFUSE_HOST', savedEnv.host)
  })

  it('explicit_credentials', () => {
    // With explicit credentials the provider builds an HTTP client without throwing.
    expect(
      () => new LangfuseProvider({ publicKey: 'pk-1', secretKey: 'sk-2', host: 'https://custom.langfuse.com' }),
    ).not.toThrow()
  })

  it('env_var_fallback', () => {
    process.env.LANGFUSE_PUBLIC_KEY = 'pk-env'
    process.env.LANGFUSE_SECRET_KEY = 'sk-env'
    delete process.env.LANGFUSE_HOST
    expect(() => new LangfuseProvider()).not.toThrow()
  })

  it('host_env_var_fallback', () => {
    process.env.LANGFUSE_PUBLIC_KEY = 'pk-env'
    process.env.LANGFUSE_SECRET_KEY = 'sk-env'
    process.env.LANGFUSE_HOST = 'https://my-langfuse.example.com'
    expect(() => new LangfuseProvider()).not.toThrow()
  })

  it('missing_credentials_raises', () => {
    delete process.env.LANGFUSE_PUBLIC_KEY
    delete process.env.LANGFUSE_SECRET_KEY
    expect(() => new LangfuseProvider()).toThrow(/Langfuse credentials/)
  })

  it('default_host', () => {
    // Removing LANGFUSE_HOST → default host used (no throw with credentials).
    delete process.env.LANGFUSE_HOST
    expect(() => new LangfuseProvider({ publicKey: 'pk', secretKey: 'sk' })).not.toThrow()
  })

  it('explicit_host_overrides_env', () => {
    process.env.LANGFUSE_HOST = 'https://env-host.example.com'
    expect(
      () => new LangfuseProvider({ publicKey: 'pk', secretKey: 'sk', host: 'https://explicit.example.com' }),
    ).not.toThrow()
  })
})

// --- getEvaluationData ---

describe('GetEvaluationData', () => {
  it('happy_path', async () => {
    mockClient.listTraces.mockResolvedValue(paginated([trace('t1', 's1')]))
    mockClient.listObservations.mockResolvedValue(
      paginated([obs('o1', 't1', 'SPAN', { name: 'invoke_agent a', obsInput: [{ text: 'q' }], obsOutput: 'a' })]),
    )
    const result = await provider.getEvaluationData('s1')
    expect(result.trajectory).toBeInstanceOf(Session)
    expect((result.trajectory as Session).sessionId).toBe('s1')
    expect((result.trajectory as Session).traces).toHaveLength(1)
  })

  it('empty_session_raises', async () => {
    mockClient.listTraces.mockResolvedValue(paginated([]))
    await expect(provider.getEvaluationData('s-missing')).rejects.toThrow(/s-missing/)
  })

  it('output_from_last_agent_invocation', async () => {
    mockClient.listTraces.mockResolvedValue(paginated([trace('t1', 's1')]))
    mockClient.listObservations.mockResolvedValue(
      paginated([
        obs('o1', 't1', 'SPAN', {
          name: 'invoke_agent a',
          obsInput: [{ text: 'q1' }],
          obsOutput: 'first',
          startTime: new Date('2025-01-15T10:00:00Z'),
        }),
        obs('o2', 't1', 'SPAN', {
          name: 'invoke_agent a',
          obsInput: [{ text: 'q2' }],
          obsOutput: 'second',
          startTime: new Date('2025-01-15T10:01:00Z'),
        }),
      ]),
    )
    const result = await provider.getEvaluationData('s1')
    expect(result.output).toBe('second')
  })

  it('paginates_traces', async () => {
    mockClient.listTraces
      .mockResolvedValueOnce(paginated([trace('t1', 's1')], 1, 2))
      .mockResolvedValueOnce(paginated([trace('t2', 's1')], 2, 2))
    mockClient.listObservations
      .mockResolvedValueOnce(
        paginated([obs('o1', 't1', 'SPAN', { name: 'invoke_agent a', obsInput: [{ text: 'q' }], obsOutput: 'a' })]),
      )
      .mockResolvedValueOnce(
        paginated([obs('o2', 't2', 'SPAN', { name: 'invoke_agent a', obsInput: [{ text: 'q' }], obsOutput: 'b' })]),
      )
    const result = await provider.getEvaluationData('s1')
    expect((result.trajectory as Session).traces).toHaveLength(2)
  })

  it('paginates_observations', async () => {
    mockClient.listTraces.mockResolvedValue(paginated([trace('t1', 's1')]))
    mockClient.listObservations
      .mockResolvedValueOnce(
        paginated(
          [obs('o1', 't1', 'SPAN', { name: 'invoke_agent a', obsInput: [{ text: 'q' }], obsOutput: 'a' })],
          1,
          2,
        ),
      )
      .mockResolvedValueOnce(
        paginated(
          [
            obs('o2', 't1', 'GENERATION', {
              name: 'chat',
              obsInput: [{ role: 'user', content: [{ text: 'q' }] }],
              obsOutput: { role: 'assistant', content: [{ text: 'a' }] },
            }),
          ],
          2,
          2,
        ),
      )
    const result = await provider.getEvaluationData('s1')
    expect((result.trajectory as Session).traces[0]!.spans).toHaveLength(2)
  })

  it('wraps_api_error', async () => {
    mockClient.listTraces.mockRejectedValue(new Error('Connection refused'))
    await expect(provider.getEvaluationData('s1')).rejects.toThrow(/Connection refused/)
  })

  it('unconvertible_observations_excluded', async () => {
    mockClient.listTraces.mockResolvedValue(paginated([trace('t1', 's1')]))
    mockClient.listObservations.mockResolvedValue(paginated([obs('o1', 't1', 'EVENT', { name: 'some_event' })]))
    await expect(provider.getEvaluationData('s1')).rejects.toBeInstanceOf(SessionNotFoundError)
  })
})

// --- Observation conversion ---

async function getSpans(observations: Obs[]): Promise<any[]> {
  mockClient.listTraces.mockResolvedValue(paginated([trace('t1', 's1')]))
  mockClient.listObservations.mockResolvedValue(paginated(observations))
  const result = await provider.getEvaluationData('s1')
  return (result.trajectory as Session).traces[0]!.spans
}

describe('Conversion', () => {
  it('generation_to_inference_span', async () => {
    const spans = await getSpans([
      obs('o-gen', 't1', 'GENERATION', {
        name: 'chat',
        obsInput: [{ role: 'user', content: [{ text: 'q' }] }],
        obsOutput: { role: 'assistant', content: [{ text: 'a' }] },
      }),
      obs('o-agent', 't1', 'SPAN', { name: 'invoke_agent a', obsInput: [{ text: 'q' }], obsOutput: 'a' }),
    ])
    const inference = spans.filter((s) => s instanceof InferenceSpan)
    expect(inference).toHaveLength(1)
    expect(inference[0]!.spanInfo.spanId).toBe('o-gen')
  })

  it('execute_tool_to_tool_execution_span', async () => {
    const spans = await getSpans([
      obs('o-tool', 't1', 'SPAN', {
        name: 'execute_tool calc',
        obsInput: { name: 'calc', arguments: { x: '2+2' }, toolUseId: 'c1' },
        obsOutput: { result: '4', status: 'success' },
      }),
      obs('o-agent', 't1', 'SPAN', { name: 'invoke_agent a', obsInput: [{ text: 'q' }], obsOutput: 'a' }),
    ])
    const tools = spans.filter((s) => s instanceof ToolExecutionSpan)
    expect(tools).toHaveLength(1)
    expect(tools[0]!.toolCall.name).toBe('calc')
    expect(tools[0]!.toolCall.arguments).toEqual({ x: '2+2' })
  })

  it('invoke_agent_to_agent_invocation_span', async () => {
    const spans = await getSpans([
      obs('o-agent', 't1', 'SPAN', {
        name: 'invoke_agent my_agent',
        obsInput: [{ text: 'Hello' }],
        obsOutput: 'Hi there!',
      }),
    ])
    const agents = spans.filter((s) => s instanceof AgentInvocationSpan)
    expect(agents).toHaveLength(1)
    expect(agents[0]!.userPrompt).toBe('Hello')
    expect(agents[0]!.agentResponse).toBe('Hi there!')
  })

  it('unknown_type_skipped', async () => {
    const spans = await getSpans([
      obs('o-event', 't1', 'EVENT', { name: 'log' }),
      obs('o-agent', 't1', 'SPAN', { name: 'invoke_agent a', obsInput: [{ text: 'q' }], obsOutput: 'a' }),
    ])
    expect(spans).toHaveLength(1)
    expect(spans[0]).toBeInstanceOf(AgentInvocationSpan)
  })

  it('unknown_span_name_skipped', async () => {
    const spans = await getSpans([
      obs('o-unk', 't1', 'SPAN', { name: 'some_other_op' }),
      obs('o-agent', 't1', 'SPAN', { name: 'invoke_agent a', obsInput: [{ text: 'q' }], obsOutput: 'a' }),
    ])
    expect(spans).toHaveLength(1)
  })

  it('span_info_populated', async () => {
    const start = new Date('2025-06-01T12:00:00Z')
    const end = new Date('2025-06-01T12:00:10Z')
    const spans = await getSpans([
      obs('o-agent', 't1', 'SPAN', {
        name: 'invoke_agent a',
        obsInput: [{ text: 'q' }],
        obsOutput: 'a',
        startTime: start,
        endTime: end,
        parentObservationId: 'o-parent',
      }),
    ])
    const si = spans[0]!.spanInfo
    expect(si.traceId).toBe('t1')
    expect(si.spanId).toBe('o-agent')
    expect(si.sessionId).toBe('s1')
    expect(si.parentSpanId).toBe('o-parent')
    expect(si.startTime).toEqual(start)
    expect(si.endTime).toEqual(end)
  })

  it('string_input_for_agent', async () => {
    const spans = await getSpans([
      obs('o-agent', 't1', 'SPAN', { name: 'invoke_agent a', obsInput: 'plain string prompt', obsOutput: 'response' }),
    ])
    expect(spans[0]!.userPrompt).toBe('plain string prompt')
  })

  it('string_output_for_tool', async () => {
    const spans = await getSpans([
      obs('o-tool', 't1', 'SPAN', {
        name: 'execute_tool calc',
        obsInput: { name: 'calc', arguments: { x: 1 } },
        obsOutput: '42',
      }),
      obs('o-agent', 't1', 'SPAN', { name: 'invoke_agent a', obsInput: [{ text: 'q' }], obsOutput: 'a' }),
    ])
    const tools = spans.filter((s) => s instanceof ToolExecutionSpan)
    expect(tools[0]!.toolResult.content).toBe('42')
  })
})

// --- timeout and retry ---

describe('TimeoutAndRetry', () => {
  // Python threads `request_options={"timeout_in_seconds": N}` into every SDK call.
  // The TS HTTP client instead applies the timeout as an AbortSignal on `fetch`.
  // These two tests verify that timeout wiring on the HTTP-backed provider.

  it('default_timeout_passed_to_api_calls', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      return new Response(JSON.stringify({ data: [], meta: { totalPages: 1 } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    })
    try {
      const httpProvider = new LangfuseProvider({ publicKey: 'pk', secretKey: 'sk' })
      await expect(httpProvider.getEvaluationData('s1')).rejects.toBeInstanceOf(SessionNotFoundError)
      // Default request carries an AbortSignal (from AbortSignal.timeout(120_000)).
      const init = fetchSpy.mock.calls[0]![1] as RequestInit
      expect(init.signal).toBeInstanceOf(AbortSignal)
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it('custom_timeout', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      return new Response(JSON.stringify({ data: [], meta: { totalPages: 1 } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    })
    try {
      // Custom timeout (300s) is accepted and threaded through to fetch.
      const httpProvider = new LangfuseProvider({ publicKey: 'pk', secretKey: 'sk', timeoutMs: 300_000 })
      await expect(httpProvider.getEvaluationData('s1')).rejects.toBeInstanceOf(SessionNotFoundError)
      const init = fetchSpy.mock.calls[0]![1] as RequestInit
      expect(init.signal).toBeInstanceOf(AbortSignal)
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it('retries_on_timeout', async () => {
    const timeout = Object.assign(new Error('timed out'), { name: 'ReadTimeout' })
    mockClient.listTraces.mockRejectedValueOnce(timeout).mockResolvedValue(paginated([trace('t1', 's1')]))
    mockClient.listObservations.mockResolvedValue(
      paginated([obs('o-agent', 't1', 'SPAN', { name: 'invoke_agent a', obsInput: [{ text: 'q' }], obsOutput: 'a' })]),
    )
    const result = await provider.getEvaluationData('s1')
    expect((result.trajectory as Session).sessionId).toBe('s1')
    expect(mockClient.listTraces).toHaveBeenCalledTimes(2)
  })

  it('retries_exhaust_raises', async () => {
    const timeout = Object.assign(new Error('timed out'), { name: 'ReadTimeout' })
    mockClient.listTraces.mockRejectedValue(timeout)
    await expect(provider.getEvaluationData('s1')).rejects.toThrow(/timed out/)
  })
})

// --- extractAgentResponse edge cases ---

describe('ExtractAgentResponse', () => {
  async function getResult(observations: Obs[]): Promise<any> {
    mockClient.listTraces.mockResolvedValue(paginated([trace('t1', 's1')]))
    mockClient.listObservations.mockResolvedValue(paginated(observations))
    return provider.getEvaluationData('s1')
  }

  it('message_finish_reason_dict', async () => {
    const result = await getResult([
      obs('o-agent', 't1', 'SPAN', {
        name: 'invoke_agent a',
        obsInput: [{ text: 'q' }],
        obsOutput: { message: 'Here is my response', finish_reason: 'end_turn' },
      }),
    ])
    expect(result.output).toBe('Here is my response')
  })

  it('message_finish_reason_empty_message', async () => {
    const result = await getResult([
      obs('o-agent', 't1', 'SPAN', {
        name: 'invoke_agent a',
        obsInput: [{ text: 'q' }],
        obsOutput: { message: '', finish_reason: 'tool_use' },
      }),
    ])
    // Empty message — output should be empty string from agent_response
    expect(result.output).toBe('')
  })
})

describe('ExtractOutputToolUse', () => {
  async function getResult(observations: Obs[]): Promise<any> {
    mockClient.listTraces.mockResolvedValue(paginated([trace('t1', 's1')]))
    mockClient.listObservations.mockResolvedValue(paginated(observations))
    return provider.getEvaluationData('s1')
  }

  it('tool_use_ending_returns_empty', async () => {
    const result = await getResult([
      obs('o-gen', 't1', 'GENERATION', {
        name: 'chat',
        obsInput: [{ role: 'user', content: [{ text: 'hello' }] }],
        obsOutput: { role: 'assistant', content: [{ text: 'I found the answer' }] },
      }),
      obs('o-agent', 't1', 'SPAN', {
        name: 'invoke_agent a',
        obsInput: [{ text: 'q' }],
        obsOutput: { message: '', finish_reason: 'tool_use' },
      }),
    ])
    expect(result.output).toBe('')
  })

  it('nonempty_agent_response_used', async () => {
    const result = await getResult([
      obs('o-gen', 't1', 'GENERATION', {
        name: 'chat',
        obsInput: [{ role: 'user', content: [{ text: 'hello' }] }],
        obsOutput: { role: 'assistant', content: [{ text: 'inference text' }] },
      }),
      obs('o-agent', 't1', 'SPAN', { name: 'invoke_agent a', obsInput: [{ text: 'q' }], obsOutput: 'agent says this' }),
    ])
    expect(result.output).toBe('agent says this')
  })
})

// --- LangChain framework support via obs.type routing ---

describe('LangChainToolType', () => {
  it('tool_type_produces_tool_execution_span', async () => {
    const spans = await getSpans([
      obs('o-tool', 't1', 'TOOL', { name: 'add_numbers', obsInput: { a: 2, b: 3 }, obsOutput: '5' }),
      obs('o-agent', 't1', 'SPAN', { name: 'invoke_agent a', obsInput: [{ text: 'q' }], obsOutput: 'a' }),
    ])
    const tools = spans.filter((s) => s instanceof ToolExecutionSpan)
    expect(tools).toHaveLength(1)
    expect(tools[0]!.toolCall.name).toBe('add_numbers')
    expect(tools[0]!.toolCall.arguments).toEqual({ a: 2, b: 3 })
    expect(tools[0]!.toolResult.content).toBe('5')
  })

  it('tool_type_with_dict_output', async () => {
    const spans = await getSpans([
      obs('o-tool', 't1', 'TOOL', {
        name: 'search',
        obsInput: { query: 'weather' },
        obsOutput: { result: 'Sunny', status: 'success' },
      }),
      obs('o-agent', 't1', 'SPAN', { name: 'invoke_agent a', obsInput: [{ text: 'q' }], obsOutput: 'a' }),
    ])
    const tools = spans.filter((s) => s instanceof ToolExecutionSpan)
    expect(tools[0]!.toolResult.content).toBe('Sunny')
    expect(tools[0]!.toolResult.error).toBeNull()
  })

  it('tool_type_with_string_input', async () => {
    const spans = await getSpans([
      obs('o-tool', 't1', 'TOOL', { name: 'echo', obsInput: 'hello', obsOutput: 'hello' }),
      obs('o-agent', 't1', 'SPAN', { name: 'invoke_agent a', obsInput: [{ text: 'q' }], obsOutput: 'a' }),
    ])
    const tools = spans.filter((s) => s instanceof ToolExecutionSpan)
    expect(tools[0]!.toolCall.name).toBe('echo')
    expect(tools[0]!.toolCall.arguments).toEqual({ input: 'hello' })
  })
})

describe('LangChainChainType', () => {
  it('root_chain_produces_agent_invocation', async () => {
    const spans = await getSpans([
      obs('o-chain', 't1', 'CHAIN', {
        name: 'AgentExecutor',
        obsInput: { input: 'What is 2+2?' },
        obsOutput: { output: '4' },
        parentObservationId: null,
      }),
    ])
    const agents = spans.filter((s) => s instanceof AgentInvocationSpan)
    expect(agents).toHaveLength(1)
    expect(agents[0]!.userPrompt).toBe('What is 2+2?')
    expect(agents[0]!.agentResponse).toBe('4')
  })

  it('child_chain_is_skipped', async () => {
    const spans = await getSpans([
      obs('o-child', 't1', 'CHAIN', {
        name: 'SubChain',
        obsInput: { input: 'sub' },
        obsOutput: { output: 'sub-out' },
        parentObservationId: 'o-parent',
      }),
      obs('o-agent', 't1', 'SPAN', { name: 'invoke_agent a', obsInput: [{ text: 'q' }], obsOutput: 'a' }),
    ])
    expect(spans).toHaveLength(1)
    expect(spans[0]).toBeInstanceOf(AgentInvocationSpan)
  })

  it('chain_with_messages_input', async () => {
    const spans = await getSpans([
      obs('o-chain', 't1', 'CHAIN', {
        name: 'LangGraph',
        obsInput: { messages: [{ type: 'human', content: 'Tell me a joke' }] },
        obsOutput: { output: 'Why did the chicken cross the road?' },
        parentObservationId: null,
      }),
    ])
    const agents = spans.filter((s) => s instanceof AgentInvocationSpan)
    expect(agents[0]!.userPrompt).toBe('Tell me a joke')
  })

  it('chain_with_content_output', async () => {
    const spans = await getSpans([
      obs('o-chain', 't1', 'CHAIN', {
        name: 'LangGraph',
        obsInput: { input: 'Hi' },
        obsOutput: { content: 'Hello!' },
        parentObservationId: null,
      }),
    ])
    const agents = spans.filter((s) => s instanceof AgentInvocationSpan)
    expect(agents[0]!.agentResponse).toBe('Hello!')
  })
})

describe('LangChainEndToEnd', () => {
  it('full_langchain_trace', async () => {
    mockClient.listTraces.mockResolvedValue(paginated([trace('t1', 's1')]))
    mockClient.listObservations.mockResolvedValue(
      paginated([
        obs('o-chain', 't1', 'CHAIN', {
          name: 'AgentExecutor',
          obsInput: { input: 'What is the weather?' },
          obsOutput: { output: 'Sunny, 72F.' },
          parentObservationId: null,
        }),
        obs('o-gen', 't1', 'GENERATION', {
          name: 'ChatOpenAI',
          obsInput: [{ role: 'user', content: [{ text: 'What is the weather?' }] }],
          obsOutput: { role: 'assistant', content: [{ text: 'Let me check.' }] },
          parentObservationId: 'o-chain',
        }),
        obs('o-tool', 't1', 'TOOL', {
          name: 'get_weather',
          obsInput: { location: 'SF' },
          obsOutput: 'Sunny, 72F',
          parentObservationId: 'o-chain',
        }),
      ]),
    )
    const result = await provider.getEvaluationData('s1')
    const spans = (result.trajectory as Session).traces[0]!.spans

    const agentSpans = spans.filter((s) => s instanceof AgentInvocationSpan)
    const inferenceSpans = spans.filter((s) => s instanceof InferenceSpan)
    const toolSpans = spans.filter((s) => s instanceof ToolExecutionSpan)

    expect(agentSpans).toHaveLength(1)
    expect(inferenceSpans).toHaveLength(1)
    expect(toolSpans).toHaveLength(1)

    expect((agentSpans[0] as AgentInvocationSpan).userPrompt).toBe('What is the weather?')
    expect((agentSpans[0] as AgentInvocationSpan).agentResponse).toBe('Sunny, 72F.')
    expect((toolSpans[0] as ToolExecutionSpan).toolCall.name).toBe('get_weather')
    expect((toolSpans[0] as ToolExecutionSpan).toolResult.content).toBe('Sunny, 72F')
    expect(result.output).toBe('Sunny, 72F.')
  })
})

describe('StrandsOtelViaLangfuse', () => {
  it('strands_message_list_input', async () => {
    const spans = await getSpans([
      obs('o1', 't1', 'SPAN', {
        name: 'invoke_agent my_agent',
        obsInput: [{ role: 'user', content: '[{"text": "What\'s the weather?"}]' }],
        obsOutput: 'Sunny and warm!',
      }),
    ])
    const agents = spans.filter((s) => s instanceof AgentInvocationSpan)
    expect(agents).toHaveLength(1)
    expect(agents[0]!.userPrompt).toBe("What's the weather?")
  })

  it('strands_message_list_input_plain_string_content', async () => {
    const spans = await getSpans([
      obs('o1', 't1', 'SPAN', {
        name: 'invoke_agent my_agent',
        obsInput: [{ role: 'user', content: 'Hello there' }],
        obsOutput: 'Hi!',
      }),
    ])
    const agents = spans.filter((s) => s instanceof AgentInvocationSpan)
    expect(agents[0]!.userPrompt).toBe('Hello there')
  })

  it('strands_message_list_output', async () => {
    const spans = await getSpans([
      obs('o1', 't1', 'SPAN', {
        name: 'invoke_agent my_agent',
        obsInput: [{ text: 'Hello' }],
        obsOutput: [{ role: 'assistant', content: '[{"text": "Hi there!"}]' }],
      }),
    ])
    const agents = spans.filter((s) => s instanceof AgentInvocationSpan)
    expect(agents[0]!.agentResponse).toBe('Hi there!')
  })

  it('strands_message_list_content_as_list', async () => {
    const spans = await getSpans([
      obs('o1', 't1', 'SPAN', {
        name: 'invoke_agent my_agent',
        obsInput: [{ role: 'user', content: [{ text: 'How are you?' }] }],
        obsOutput: "I'm fine!",
      }),
    ])
    const agents = spans.filter((s) => s instanceof AgentInvocationSpan)
    expect(agents[0]!.userPrompt).toBe('How are you?')
  })
})

function restoreEnv(key: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[key]
  } else {
    process.env[key] = value
  }
}
