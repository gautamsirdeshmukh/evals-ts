/** Tests for CloudWatchProvider — mocked CloudWatch Logs client. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CloudWatchProvider } from './cloudwatch-provider.js'
import { SessionNotFoundError } from './exceptions.js'
import { LangChainOtelSessionMapper, OpenInferenceSessionMapper } from '../mappers/index.js'
import { AgentInvocationSpan, Session, SpanInfo, Trace } from '../types/trace.js'
import { makeAssistantTextMessage, makeLogRecord, makeUserMessage } from '../mappers/cloudwatch-helpers.js'

// The lazy AWS SDK client factory. Only exercised when a provider is created
// WITHOUT an injected client and forced to build one (the creation-failure test).
const clientCtor = vi.fn()
vi.mock('@aws-sdk/client-cloudwatch-logs', () => ({
  CloudWatchLogsClient: class {
    constructor(config: unknown) {
      clientCtor(config)
    }
  },
}))

// --- Helpers ---

/** Build a minimal valid Session that passes CloudWatchProvider's post-mapping checks. */
function sessionWithAgentSpan(sessionId: string, traceId: string, userPrompt: string, agentResponse: string): Session {
  const now = new Date()
  const span = new AgentInvocationSpan({
    spanInfo: new SpanInfo({ sessionId, traceId, spanId: 's1', startTime: now, endTime: now }),
    userPrompt,
    agentResponse,
    availableTools: [],
  })
  return new Session({ sessionId, traces: [new Trace({ traceId, sessionId, spans: [span] })] })
}

/** Wire up mock to return records from a CW Logs Insights query. */
function setupQueryResults(client: any, records: Record<string, any>[]): void {
  client.startQuery.mockResolvedValue({ queryId: 'q-1' })
  client.getQueryResults.mockResolvedValue({
    status: 'Complete',
    results: records.map((r) => [{ field: '@message', value: JSON.stringify(r) }]),
  })
}

function makeClient(): {
  startQuery: ReturnType<typeof vi.fn>
  getQueryResults: ReturnType<typeof vi.fn>
  describeLogGroups: ReturnType<typeof vi.fn>
} {
  return { startQuery: vi.fn(), getQueryResults: vi.fn(), describeLogGroups: vi.fn() }
}

let mockLogsClient: ReturnType<typeof makeClient>
let provider: CloudWatchProvider

beforeEach(() => {
  clientCtor.mockReset()
  mockLogsClient = makeClient()
  provider = new CloudWatchProvider({ logGroup: '/test/group', client: mockLogsClient })
  // Skip hierarchy lookup for tests that only exercise the events path
  ;(provider as any).fetchSpanHierarchy = async () => new Map()
})

afterEach(() => {
  vi.useRealTimers()
})

// --- Constructor ---

describe('Constructor', () => {
  it('explicit_log_group', () => {
    const p = new CloudWatchProvider({ logGroup: '/custom/group', client: makeClient() })
    expect((p as any).explicitLogGroup).toBe('/custom/group')
    expect((p as any).lookbackDays).toBe(30)
    expect((p as any).queryTimeoutSeconds).toBe(60.0)
  })

  it('custom_params', () => {
    const p = new CloudWatchProvider({
      region: 'eu-west-1',
      logGroup: '/custom/log-group',
      lookbackDays: 7,
      queryTimeoutSeconds: 120.0,
      client: makeClient(),
    })
    expect((p as any).region).toBe('eu-west-1')
    expect((p as any).explicitLogGroup).toBe('/custom/log-group')
    expect((p as any).lookbackDays).toBe(7)
    expect((p as any).queryTimeoutSeconds).toBe(120.0)
  })

  it('agent_name_discovery', async () => {
    const client = makeClient()
    client.describeLogGroups.mockResolvedValue({
      logGroups: [{ logGroupName: '/aws/bedrock-agentcore/runtimes/my-agent-abc-DEFAULT' }],
    })
    const p = new CloudWatchProvider({ agentName: 'my-agent', client })
    const resolved = await (p as any).getLogGroup()
    expect(resolved).toBe('/aws/bedrock-agentcore/runtimes/my-agent-abc-DEFAULT')
    expect(client.describeLogGroups).toHaveBeenCalledWith({
      logGroupNamePrefix: '/aws/bedrock-agentcore/runtimes/my-agent',
    })
  })

  it('agent_name_no_match_raises', async () => {
    const client = makeClient()
    client.describeLogGroups.mockResolvedValue({ logGroups: [] })
    const p = new CloudWatchProvider({ agentName: 'nonexistent-agent', client })
    await expect((p as any).getLogGroup()).rejects.toThrow(/no log group found/)
  })

  it('neither_log_group_nor_agent_name_raises', () => {
    expect(() => new CloudWatchProvider({ client: makeClient() })).toThrow(/log_group.*agent_name/)
  })

  it('region_from_aws_region_env', () => {
    const previous = { region: process.env.AWS_REGION, dflt: process.env.AWS_DEFAULT_REGION }
    delete process.env.AWS_DEFAULT_REGION
    process.env.AWS_REGION = 'ap-southeast-1'
    try {
      const p = new CloudWatchProvider({ logGroup: '/test/group', client: makeClient() })
      expect((p as any).region).toBe('ap-southeast-1')
    } finally {
      restoreEnv('AWS_REGION', previous.region)
      restoreEnv('AWS_DEFAULT_REGION', previous.dflt)
    }
  })

  it('region_from_aws_default_region_env', () => {
    const previous = { region: process.env.AWS_REGION, dflt: process.env.AWS_DEFAULT_REGION }
    delete process.env.AWS_REGION
    process.env.AWS_DEFAULT_REGION = 'us-west-2'
    try {
      const p = new CloudWatchProvider({ logGroup: '/test/group', client: makeClient() })
      expect((p as any).region).toBe('us-west-2')
    } finally {
      restoreEnv('AWS_REGION', previous.region)
      restoreEnv('AWS_DEFAULT_REGION', previous.dflt)
    }
  })

  it('aws_region_takes_precedence_over_default_region', () => {
    const previous = { region: process.env.AWS_REGION, dflt: process.env.AWS_DEFAULT_REGION }
    process.env.AWS_REGION = 'eu-central-1'
    process.env.AWS_DEFAULT_REGION = 'us-west-2'
    try {
      const p = new CloudWatchProvider({ logGroup: '/test/group', client: makeClient() })
      expect((p as any).region).toBe('eu-central-1')
    } finally {
      restoreEnv('AWS_REGION', previous.region)
      restoreEnv('AWS_DEFAULT_REGION', previous.dflt)
    }
  })

  it('explicit_region_overrides_env', () => {
    const previous = process.env.AWS_REGION
    process.env.AWS_REGION = 'eu-central-1'
    try {
      const p = new CloudWatchProvider({ region: 'ca-central-1', logGroup: '/test/group', client: makeClient() })
      expect((p as any).region).toBe('ca-central-1')
    } finally {
      restoreEnv('AWS_REGION', previous)
    }
  })

  it('boto3_client_creation_failure', async () => {
    // In TS the SDK client is built lazily; a creation failure surfaces when a
    // query is run without an injected client.
    clientCtor.mockImplementation(() => {
      throw new Error('bad credentials')
    })
    const p = new CloudWatchProvider({ logGroup: '/test/group' })
    await expect(p.getEvaluationData('sess-1')).rejects.toThrow(/bad credentials/)
  })
})

// --- Output extraction ---

describe('ExtractOutput', () => {
  it('extract_output_from_agent_response', async () => {
    const records = [
      makeLogRecord({
        traceId: 't1',
        spanId: 's1',
        inputMessages: [makeUserMessage('Hi')],
        outputMessages: [makeAssistantTextMessage('First response')],
        timeNano: 1000,
      }),
      makeLogRecord({
        traceId: 't1',
        spanId: 's2',
        inputMessages: [makeUserMessage('Hi')],
        outputMessages: [makeAssistantTextMessage('Final response')],
        timeNano: 2000,
      }),
    ]
    setupQueryResults(mockLogsClient, records)
    const result = await provider.getEvaluationData('sess-1')
    expect(result.output).toBe('Final response')
  })
})

// --- CW Logs Insights polling ---

describe('LogsInsightsPolling', () => {
  function makeRecordJson(traceId = 't1', spanId = 's1'): Record<string, any> {
    return makeLogRecord({
      traceId,
      spanId,
      inputMessages: [makeUserMessage('Hi')],
      outputMessages: [makeAssistantTextMessage('Hello!')],
    })
  }

  it('happy_path', async () => {
    mockLogsClient.startQuery.mockResolvedValue({ queryId: 'q-1' })
    mockLogsClient.getQueryResults.mockResolvedValue({
      status: 'Complete',
      results: [[{ field: '@message', value: JSON.stringify(makeRecordJson()) }]],
    })
    const results = await (provider as any).runLogsInsightsQuery('fields @message')
    expect(results).toHaveLength(1)
    expect(results[0].traceId).toBe('t1')
  })

  it('polls_through_intermediate_statuses', async () => {
    vi.useFakeTimers()
    mockLogsClient.startQuery.mockResolvedValue({ queryId: 'q-1' })
    mockLogsClient.getQueryResults
      .mockResolvedValueOnce({ status: 'Scheduled', results: [] })
      .mockResolvedValueOnce({ status: 'Running', results: [] })
      .mockResolvedValueOnce({
        status: 'Complete',
        results: [[{ field: '@message', value: JSON.stringify(makeRecordJson()) }]],
      })
    const promise = (provider as any).runLogsInsightsQuery('fields @message')
    await vi.advanceTimersByTimeAsync(3000)
    const results = await promise
    expect(results).toHaveLength(1)
  })

  it('failed_status_raises', async () => {
    mockLogsClient.startQuery.mockResolvedValue({ queryId: 'q-1' })
    mockLogsClient.getQueryResults.mockResolvedValue({ status: 'Failed', results: [] })
    await expect((provider as any).runLogsInsightsQuery('fields @message')).rejects.toThrow(/Failed/)
  })

  it('timeout_raises', async () => {
    vi.useFakeTimers()
    mockLogsClient.startQuery.mockResolvedValue({ queryId: 'q-1' })
    mockLogsClient.getQueryResults.mockResolvedValue({ status: 'Running', results: [] })
    ;(provider as any).queryTimeoutSeconds = 0.01
    const promise = (provider as any).runLogsInsightsQuery('fields @message')
    const assertion = expect(promise).rejects.toThrow(/timed out/)
    await vi.advanceTimersByTimeAsync(600)
    await assertion
  })

  it('empty_results', async () => {
    mockLogsClient.startQuery.mockResolvedValue({ queryId: 'q-1' })
    mockLogsClient.getQueryResults.mockResolvedValue({ status: 'Complete', results: [] })
    const results = await (provider as any).runLogsInsightsQuery('fields @message')
    expect(results).toEqual([])
  })

  it('parses_message_field', async () => {
    const record1 = makeLogRecord({ traceId: 't1', spanId: 's1' })
    const record2 = makeLogRecord({ traceId: 't1', spanId: 's2' })
    mockLogsClient.startQuery.mockResolvedValue({ queryId: 'q-1' })
    mockLogsClient.getQueryResults.mockResolvedValue({
      status: 'Complete',
      results: [
        [{ field: '@message', value: JSON.stringify(record1) }],
        [{ field: '@message', value: JSON.stringify(record2) }],
      ],
    })
    const results = await (provider as any).runLogsInsightsQuery('fields @message')
    expect(results).toHaveLength(2)
    expect(results[0].spanId).toBe('s1')
    expect(results[1].spanId).toBe('s2')
  })

  it('start_query_failure_raises', async () => {
    mockLogsClient.startQuery.mockRejectedValue(new Error('access denied'))
    await expect((provider as any).runLogsInsightsQuery('fields @message')).rejects.toThrow(/access denied/)
  })
})

// --- getEvaluationData ---

describe('GetEvaluationData', () => {
  it('happy_path', async () => {
    const records = [
      makeLogRecord({
        traceId: 't1',
        spanId: 's1',
        sessionId: 'sess-1',
        inputMessages: [makeUserMessage('What is 6*7?')],
        outputMessages: [makeAssistantTextMessage('The answer is 42.')],
      }),
    ]
    setupQueryResults(mockLogsClient, records)

    const result = await provider.getEvaluationData('sess-1')
    expect(result.trajectory).toBeInstanceOf(Session)
    expect((result.trajectory as Session).sessionId).toBe('sess-1')
    expect((result.trajectory as Session).traces).toHaveLength(1)
    expect(result.output).toBe('The answer is 42.')
  })

  it('no_results_raises_session_not_found', async () => {
    setupQueryResults(mockLogsClient, [])
    await expect(provider.getEvaluationData('sess-missing')).rejects.toThrow(/sess-missing/)
    await expect(provider.getEvaluationData('sess-missing')).rejects.toBeInstanceOf(SessionNotFoundError)
  })

  it('query_failure_raises_provider_error', async () => {
    mockLogsClient.startQuery.mockRejectedValue(new Error('throttled'))
    await expect(provider.getEvaluationData('sess-1')).rejects.toThrow(/throttled/)
  })

  it('query_uses_session_id_filter', async () => {
    const records = [
      makeLogRecord({
        sessionId: 'sess-1',
        inputMessages: [makeUserMessage('Hi')],
        outputMessages: [makeAssistantTextMessage('Hello')],
      }),
    ]
    setupQueryResults(mockLogsClient, records)
    await provider.getEvaluationData('sess-1')
    const queryString = mockLogsClient.startQuery.mock.calls[0]![0].queryString
    expect(queryString).toContain('attributes.session.id')
    expect(queryString).toContain('sess-1')
  })

  it('multiple_traces', async () => {
    const records = [
      makeLogRecord({
        traceId: 't1',
        spanId: 's1',
        inputMessages: [makeUserMessage('q1')],
        outputMessages: [makeAssistantTextMessage('first')],
      }),
      makeLogRecord({
        traceId: 't2',
        spanId: 's2',
        inputMessages: [makeUserMessage('q2')],
        outputMessages: [makeAssistantTextMessage('second')],
      }),
    ]
    setupQueryResults(mockLogsClient, records)
    const result = await provider.getEvaluationData('sess-1')
    expect((result.trajectory as Session).traces).toHaveLength(2)
    expect(result.output).toBe('second')
  })

  it('output_from_last_agent_invocation', async () => {
    const records = [
      makeLogRecord({
        traceId: 't1',
        spanId: 's1',
        inputMessages: [makeUserMessage('Hi')],
        outputMessages: [makeAssistantTextMessage('first')],
        timeNano: 1000,
      }),
      makeLogRecord({
        traceId: 't1',
        spanId: 's2',
        inputMessages: [makeUserMessage('Hi')],
        outputMessages: [makeAssistantTextMessage('last')],
        timeNano: 2000,
      }),
    ]
    setupQueryResults(mockLogsClient, records)
    const result = await provider.getEvaluationData('sess-1')
    expect(result.output).toBe('last')
  })
})

// --- Mapper auto-detection ---

describe('MapperAutoDetection', () => {
  it('default_mapper_is_none', () => {
    const p = new CloudWatchProvider({ logGroup: '/test/group', client: makeClient() })
    expect((p as any).mapper).toBeUndefined()
  })

  it('explicit_mapper_override', () => {
    const mapper = new LangChainOtelSessionMapper()
    const p = new CloudWatchProvider({ logGroup: '/test/group', mapper, client: makeClient() })
    expect((p as any).mapper).toBe(mapper)
  })

  it('auto_detects_strands_mapper_for_strands_spans', async () => {
    const records = [
      makeLogRecord({
        traceId: 't1',
        inputMessages: [makeUserMessage('Hi')],
        outputMessages: [makeAssistantTextMessage('Hello!')],
      }),
    ]
    const client = makeClient()
    setupQueryResults(client, records)
    const p = new CloudWatchProvider({ logGroup: '/test/group', client })
    ;(p as any).fetchSpanHierarchy = async () => new Map()
    const result = await p.getEvaluationData('sess-1')
    expect(result.trajectory).toBeInstanceOf(Session)
    expect(result.output).toBe('Hello!')
  })

  it('auto_detects_langchain_otel_mapper', async () => {
    const span = {
      trace_id: 't1',
      span_id: 's1',
      scope: { name: 'opentelemetry.instrumentation.langchain', version: '0.1' },
      attributes: { 'traceloop.span.kind': 'workflow' },
      span_events: [],
    }
    const client = makeClient()
    setupQueryResults(client, [span])
    const p = new CloudWatchProvider({ logGroup: '/test/group', client })
    ;(p as any).fetchSpanHierarchy = async () => new Map()
    const spy = vi
      .spyOn(LangChainOtelSessionMapper.prototype, 'mapToSession')
      .mockReturnValue(sessionWithAgentSpan('sess-1', 't1', 'Hello', 'Hi!'))
    try {
      const result = await p.getEvaluationData('sess-1')
      expect(spy).toHaveBeenCalledOnce()
      expect(result.output).toBe('Hi!')
    } finally {
      spy.mockRestore()
    }
  })

  it('auto_detects_openinference_mapper', async () => {
    const span = {
      trace_id: 't1',
      span_id: 's1',
      scope: { name: 'openinference.instrumentation.langchain', version: '0.1' },
      attributes: { 'openinference.span.kind': 'CHAIN' },
      span_events: [],
    }
    const client = makeClient()
    setupQueryResults(client, [span])
    const p = new CloudWatchProvider({ logGroup: '/test/group', client })
    ;(p as any).fetchSpanHierarchy = async () => new Map()
    const spy = vi
      .spyOn(OpenInferenceSessionMapper.prototype, 'mapToSession')
      .mockReturnValue(sessionWithAgentSpan('sess-1', 't1', 'Hello', 'Hi!'))
    try {
      const result = await p.getEvaluationData('sess-1')
      expect(spy).toHaveBeenCalledOnce()
      expect(result.output).toBe('Hi!')
    } finally {
      spy.mockRestore()
    }
  })
})

// --- Span hierarchy (aws/spans) ---

function makeHierarchyRow(spanId: string, parentSpanId: string): { field: string; value: string }[] {
  return [
    { field: 'spanId', value: spanId },
    { field: 'parentSpanId', value: parentSpanId },
  ]
}

describe('SpanHierarchy', () => {
  it('hierarchy_enriches_parent_span_id', async () => {
    const events = [
      makeLogRecord({
        traceId: 't1',
        spanId: 's1',
        inputMessages: [makeUserMessage('Hi')],
        outputMessages: [makeAssistantTextMessage('Hello!')],
      }),
      makeLogRecord({
        traceId: 't1',
        spanId: 's2',
        inputMessages: [makeUserMessage('More')],
        outputMessages: [makeAssistantTextMessage('Done')],
      }),
    ]
    const hierarchyRows = [makeHierarchyRow('s1', 'root'), makeHierarchyRow('s2', 's1')]

    const client = makeClient()
    let callCount = 0
    client.startQuery.mockImplementation(async () => {
      callCount += 1
      return { queryId: `q-${callCount}` }
    })
    client.getQueryResults.mockImplementation(async (input: Record<string, unknown>) => {
      if (input.queryId === 'q-1') {
        // events
        return {
          status: 'Complete',
          results: events.map((e) => [{ field: '@message', value: JSON.stringify(e) }]),
        }
      }
      // hierarchy
      return { status: 'Complete', results: hierarchyRows }
    })

    const p = new CloudWatchProvider({ logGroup: '/test/group', client })
    await p.getEvaluationData('sess-1')
    // Verify hierarchy query was made
    expect(client.startQuery).toHaveBeenCalledTimes(2)
    // Second query targets aws/spans
    const secondCall = client.startQuery.mock.calls[1]![0]
    expect(secondCall.logGroupName).toBe('aws/spans')
    expect(secondCall.queryString).toContain('spanId, parentSpanId')
  })

  it('hierarchy_failure_still_works', async () => {
    const events = [
      makeLogRecord({
        traceId: 't1',
        spanId: 's1',
        inputMessages: [makeUserMessage('Hi')],
        outputMessages: [makeAssistantTextMessage('Works!')],
      }),
    ]
    const client = makeClient()
    let callCount = 0
    client.startQuery.mockImplementation(async () => {
      callCount += 1
      if (callCount === 2) {
        // hierarchy query
        throw new Error('access denied to aws/spans')
      }
      return { queryId: 'q-1' }
    })
    client.getQueryResults.mockResolvedValue({
      status: 'Complete',
      results: events.map((e) => [{ field: '@message', value: JSON.stringify(e) }]),
    })

    const p = new CloudWatchProvider({ logGroup: '/test/group', client })
    const result = await p.getEvaluationData('sess-1')
    expect(result.output).toBe('Works!')
  })

  it('hierarchy_empty_is_fine', async () => {
    const events = [
      makeLogRecord({
        traceId: 't1',
        spanId: 's1',
        inputMessages: [makeUserMessage('Hi')],
        outputMessages: [makeAssistantTextMessage('OK')],
      }),
    ]
    const client = makeClient()
    let callCount = 0
    client.startQuery.mockImplementation(async () => {
      callCount += 1
      return { queryId: `q-${callCount}` }
    })
    client.getQueryResults.mockImplementation(async (input: Record<string, unknown>) => {
      if (input.queryId === 'q-1') {
        return {
          status: 'Complete',
          results: events.map((e) => [{ field: '@message', value: JSON.stringify(e) }]),
        }
      }
      return { status: 'Complete', results: [] }
    })

    const p = new CloudWatchProvider({ logGroup: '/test/group', client })
    const result = await p.getEvaluationData('sess-1')
    expect(result.output).toBe('OK')
  })
})

function restoreEnv(key: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[key]
  } else {
    process.env[key] = value
  }
}
