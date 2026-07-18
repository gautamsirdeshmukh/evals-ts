/** Tests for diagnosis module. */

import type { Model } from '@strands-agents/sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ConfidenceLevel, DiagnosisResult, FailureItem, FailureOutput, RCAItem, RCAOutput } from '../types/detector.js'
import {
  AgentInvocationSpan,
  InferenceSpan,
  Session,
  SpanInfo,
  TextContent,
  ToolConfig,
  Trace,
  UserMessage,
} from '../types/trace.js'
import * as failureDetector from './failure-detector.js'
import * as rootCauseAnalyzer from './root-cause-analyzer.js'
import { diagnoseSession } from './diagnosis.js'

function spanInfo(spanId = 'span_1'): SpanInfo {
  const now = new Date()
  return new SpanInfo({ sessionId: 'sess_1', spanId, traceId: 'trace_1', startTime: now, endTime: now })
}

function makeSession(): Session {
  const spans = [
    new AgentInvocationSpan({
      spanInfo: spanInfo('span_1'),
      userPrompt: 'Hello',
      agentResponse: 'Hi there',
      availableTools: [new ToolConfig({ name: 'search' })],
    }),
    new InferenceSpan({
      spanInfo: spanInfo('span_2'),
      messages: [new UserMessage({ content: [new TextContent({ text: 'Hello' })] })],
    }),
  ]
  return new Session({
    sessionId: 'sess_1',
    traces: [new Trace({ traceId: 'trace_1', sessionId: 'sess_1', spans })],
  })
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('diagnoseSession', () => {
  it('test_no_failures_skips_rca', async () => {
    vi.spyOn(failureDetector, 'detectFailures').mockResolvedValue(
      new FailureOutput({ sessionId: 'sess_1', failures: [] }),
    )
    const session = makeSession()

    const result = await diagnoseSession(session)

    expect(result).toBeInstanceOf(DiagnosisResult)
    expect(result.sessionId).toBe('sess_1')
    expect(result.failures).toEqual([])
    expect(result.rootCauses).toEqual([])
  })

  it('test_with_failures_runs_rca', async () => {
    const failures = [
      new FailureItem({ spanId: 'span_1', category: ['hallucination'], confidence: [0.9], evidence: ['made up data'] }),
    ]
    vi.spyOn(failureDetector, 'detectFailures').mockResolvedValue(new FailureOutput({ sessionId: 'sess_1', failures }))
    const rcaItems = [
      new RCAItem({
        failureSpanId: 'span_1',
        location: 'span_1',
        causality: 'PRIMARY_FAILURE',
        propagationImpact: ['QUALITY_DEGRADATION'],
        failureDetectionTiming: 'IMMEDIATELY_AT_OCCURRENCE',
        completionStatus: 'PARTIAL_SUCCESS',
        rootCauseExplanation: 'Bad tool output',
        fixType: 'TOOL_DESCRIPTION_FIX',
        fixRecommendation: 'Improve tool description',
      }),
    ]
    const rcaSpy = vi
      .spyOn(rootCauseAnalyzer, 'analyzeRootCause')
      .mockResolvedValue(new RCAOutput({ rootCauses: rcaItems }))
    const session = makeSession()

    const result = await diagnoseSession(session)

    expect(result.failures).toHaveLength(1)
    expect(result.rootCauses).toHaveLength(1)
    expect(result.rootCauses[0]!.fixRecommendation).toBe('Improve tool description')
    expect(rcaSpy).toHaveBeenCalledOnce()
  })

  it('test_passes_model_and_threshold', async () => {
    const detectSpy = vi
      .spyOn(failureDetector, 'detectFailures')
      .mockResolvedValue(new FailureOutput({ sessionId: 'sess_1', failures: [] }))
    const session = makeSession()
    const mockModel = {} as Model

    await diagnoseSession(session, { model: mockModel, confidenceThreshold: ConfidenceLevel.High })

    expect(detectSpy).toHaveBeenCalledOnce()
    expect(detectSpy).toHaveBeenCalledWith(session, {
      confidenceThreshold: ConfidenceLevel.High,
      model: mockModel,
    })
  })

  it('test_passes_model_to_rca', async () => {
    const failures = [new FailureItem({ spanId: 's1', category: ['error'], confidence: [0.9], evidence: ['e'] })]
    vi.spyOn(failureDetector, 'detectFailures').mockResolvedValue(new FailureOutput({ sessionId: 'sess_1', failures }))
    const rcaSpy = vi.spyOn(rootCauseAnalyzer, 'analyzeRootCause').mockResolvedValue(new RCAOutput({ rootCauses: [] }))
    const session = makeSession()
    const mockModel = {} as Model

    await diagnoseSession(session, { model: mockModel })

    expect(rcaSpy).toHaveBeenCalledOnce()
    expect(rcaSpy).toHaveBeenCalledWith(session, { failures, model: mockModel })
  })

  it('test_serialization_round_trip', async () => {
    vi.spyOn(failureDetector, 'detectFailures').mockResolvedValue(
      new FailureOutput({ sessionId: 'sess_1', failures: [] }),
    )
    const session = makeSession()

    const result = await diagnoseSession(session)
    const dumped = result.toJSON()

    expect(dumped.session_id).toBe('sess_1')
    expect(dumped.failures).toEqual([])
    expect(dumped.root_causes).toEqual([])

    const restored = DiagnosisResult.fromJSON(dumped)
    expect(restored).toEqual(result)
  })
})
