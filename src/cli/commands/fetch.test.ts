/** Tests for `strands-evals fetch`. */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { SessionNotFoundError } from '../../providers/exceptions.js'
import type { TaskOutput } from '../../types/evaluation.js'
import { AgentInvocationSpan, Session, SpanInfo, Trace } from '../../types/trace.js'
import { main } from '../main.js'
import { buildCliFixtures, type CliFixtures } from '../__fixtures__/conftest.js'

// Mock the provider modules so the constructors can be stubbed and their call options asserted.
const providerMocks = vi.hoisted(() => ({
  CloudWatchProvider: vi.fn(),
  LangfuseProvider: vi.fn(),
  OpenSearchProvider: vi.fn(),
}))

vi.mock('../../providers/cloudwatch-provider.js', () => ({ CloudWatchProvider: providerMocks.CloudWatchProvider }))
vi.mock('../../providers/langfuse-provider.js', () => ({ LangfuseProvider: providerMocks.LangfuseProvider }))
vi.mock('../../providers/opensearch-provider.js', () => ({ OpenSearchProvider: providerMocks.OpenSearchProvider }))

let fixtures: CliFixtures
let out: string
let err: string

function buildSession(): Session {
  const now = new Date('2026-01-01T00:00:00Z')
  const span = new AgentInvocationSpan({
    spanInfo: new SpanInfo({ sessionId: 'sess_1', spanId: 's1', traceId: 't1', startTime: now, endTime: now }),
    userPrompt: 'hi',
    agentResponse: 'hello',
    availableTools: [],
  })
  return new Session({
    sessionId: 'sess_1',
    traces: [new Trace({ traceId: 't1', sessionId: 'sess_1', spans: [span] })],
  })
}

function taskOutput(session: Session): TaskOutput {
  return { output: 'hi', trajectory: session }
}

/** A provider stub whose getEvaluationData resolves to the given task output. */
function providerStub(session: Session): { getEvaluationData: ReturnType<typeof vi.fn> } {
  return { getEvaluationData: vi.fn().mockResolvedValue(taskOutput(session)) }
}

beforeEach(async () => {
  fixtures = await buildCliFixtures()
  out = ''
  err = ''
  providerMocks.CloudWatchProvider.mockReset()
  providerMocks.LangfuseProvider.mockReset()
  providerMocks.OpenSearchProvider.mockReset()
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
    out += String(chunk)
    return true
  })
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => {
    err += String(chunk)
    return true
  })
})

afterEach(async () => {
  vi.restoreAllMocks()
  await fixtures.cleanup()
})

describe('fetch', () => {
  // --- cloudwatch ---
  test('test_fetch_cloudwatch_writes_session_json', async () => {
    const session = buildSession()
    const outPath = join(fixtures.dir, 'out.json')
    const provider = providerStub(session)
    providerMocks.CloudWatchProvider.mockReturnValue(provider)

    const exitCode = await main([
      'fetch',
      'cloudwatch',
      '--session-id',
      'sess_1',
      '--log-group',
      '/aws/foo',
      '--region',
      'us-west-2',
      '--lookback-days',
      '7',
      '-o',
      outPath,
    ])

    expect(exitCode).toBe(0)
    expect(providerMocks.CloudWatchProvider).toHaveBeenCalledExactlyOnceWith({
      region: 'us-west-2',
      logGroup: '/aws/foo',
      lookbackDays: 7,
    })
    expect(provider.getEvaluationData).toHaveBeenCalledExactlyOnceWith('sess_1')
    const payload = JSON.parse(await readFile(outPath, 'utf8'))
    expect(payload.session_id).toBe('sess_1')
  })

  test('test_fetch_cloudwatch_to_stdout', async () => {
    const session = buildSession()
    providerMocks.CloudWatchProvider.mockReturnValue(providerStub(session))
    const exitCode = await main(['fetch', 'cloudwatch', '--session-id', 'sess_1', '--log-group', '/aws/foo'])
    expect(exitCode).toBe(0)
    const payload = JSON.parse(out)
    expect(payload.session_id).toBe('sess_1')
  })

  test('test_fetch_cloudwatch_requires_one_target', async () => {
    const exitCode = await main(['fetch', 'cloudwatch', '--session-id', 'sess_1'])
    expect(exitCode).toBe(2)
    expect(err).toContain('exactly one of --log-group or --agent-name')
  })

  test('test_fetch_cloudwatch_rejects_both_targets', async () => {
    const exitCode = await main([
      'fetch',
      'cloudwatch',
      '--session-id',
      'sess_1',
      '--log-group',
      '/aws/foo',
      '--agent-name',
      'agent-x',
    ])
    expect(exitCode).toBe(2)
    expect(err).toContain('exactly one of --log-group or --agent-name')
  })

  test('test_fetch_cloudwatch_provider_error_exits_3', async () => {
    const provider = { getEvaluationData: vi.fn().mockRejectedValue(new SessionNotFoundError('nope')) }
    providerMocks.CloudWatchProvider.mockReturnValue(provider)
    const exitCode = await main(['fetch', 'cloudwatch', '--session-id', 'missing', '--log-group', '/aws/foo'])
    expect(exitCode).toBe(3)
  })

  // --- langfuse ---
  test('test_fetch_langfuse_writes_session_json', async () => {
    const session = buildSession()
    const outPath = join(fixtures.dir, 'out.json')
    const provider = providerStub(session)
    providerMocks.LangfuseProvider.mockReturnValue(provider)

    const exitCode = await main([
      'fetch',
      'langfuse',
      '--session-id',
      'sess_1',
      '--host',
      'https://lf.example.com',
      '-o',
      outPath,
    ])

    expect(exitCode).toBe(0)
    expect(providerMocks.LangfuseProvider).toHaveBeenCalledExactlyOnceWith({
      host: 'https://lf.example.com',
      timeoutMs: 120_000,
    })
    expect(provider.getEvaluationData).toHaveBeenCalledExactlyOnceWith('sess_1')
    expect(JSON.parse(await readFile(outPath, 'utf8')).session_id).toBe('sess_1')
  })

  test('test_fetch_langfuse_missing_extra_exits_2', async () => {
    providerMocks.LangfuseProvider.mockImplementation(() => {
      throw new Error('langfuse not installed')
    })
    const exitCode = await main(['fetch', 'langfuse', '--session-id', 'sess_1'])
    expect(exitCode).toBe(2)
    expect(err).toContain('langfuse extra not installed')
  })

  // --- opensearch ---
  test('test_fetch_opensearch_writes_session_json', async () => {
    const session = buildSession()
    const outPath = join(fixtures.dir, 'out.json')
    const provider = providerStub(session)
    providerMocks.OpenSearchProvider.mockReturnValue(provider)

    const exitCode = await main([
      'fetch',
      'opensearch',
      '--session-id',
      'sess_1',
      '--host',
      'https://os.example.com',
      '--index',
      'my-spans-*',
      '--username',
      'u',
      '--password',
      'p',
      '--no-verify-certs',
      '-o',
      outPath,
    ])

    expect(exitCode).toBe(0)
    expect(providerMocks.OpenSearchProvider).toHaveBeenCalledExactlyOnceWith({
      host: 'https://os.example.com',
      index: 'my-spans-*',
      auth: ['u', 'p'],
      verifyCerts: false,
    })
    expect(JSON.parse(await readFile(outPath, 'utf8')).session_id).toBe('sess_1')
  })

  test('test_fetch_opensearch_default_no_auth', async () => {
    const session = buildSession()
    providerMocks.OpenSearchProvider.mockReturnValue(providerStub(session))
    const exitCode = await main(['fetch', 'opensearch', '--session-id', 'sess_1'])
    expect(exitCode).toBe(0)
    expect(providerMocks.OpenSearchProvider).toHaveBeenCalledExactlyOnceWith({
      host: 'https://localhost:9200',
      index: 'otel-v1-apm-span-*',
      auth: null,
      verifyCerts: true,
    })
  })

  test('test_fetch_opensearch_missing_extra_exits_2', async () => {
    providerMocks.OpenSearchProvider.mockImplementation(() => {
      throw new Error('opensearch_genai_observability_sdk_py is required')
    })
    const exitCode = await main(['fetch', 'opensearch', '--session-id', 'sess_1'])
    expect(exitCode).toBe(2)
    expect(err).toContain('opensearch extra not installed')
  })

  test('test_fetch_opensearch_partial_credentials_rejected', async () => {
    const exitCode = await main(['fetch', 'opensearch', '--session-id', 'sess_1', '--username', 'u'])
    expect(exitCode).toBe(2)
    expect(err).toContain('must be provided together')
  })

  // --- subcommand routing ---
  test('test_fetch_requires_provider', async () => {
    const exitCode = await main(['fetch'])
    expect(exitCode).toBe(2)
  })
})
