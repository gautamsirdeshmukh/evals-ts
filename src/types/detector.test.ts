// Tests for detector types.
import { describe, expect, test } from 'vitest'
import {
  DiagnosisResult,
  FailureDetectionStructuredOutputSchema,
  type FailureError,
  FailureErrorSchema,
  FailureItem,
  FailureOutput,
  FixRecommendationSchema,
  RCAItem,
  RCAOutput,
  RCAStructuredOutputSchema,
  RootCauseItemSchema,
} from './detector.js'

describe('detector types', () => {
  test('test_failure_item_creation', () => {
    const item = new FailureItem({
      spanId: 'span_123',
      category: ['hallucination', 'incomplete_task'],
      confidence: [0.9, 0.75],
      evidence: ['Made up product ID', 'Did not finish checkout'],
    })
    expect(item.spanId).toBe('span_123')
    expect(item.category).toHaveLength(2)
    expect(item.confidence[0]).toBe(0.9)
    expect(item.evidence[1]).toBe('Did not finish checkout')
  })

  test('test_failure_output_empty', () => {
    const output = new FailureOutput({ sessionId: 'sess_1' })
    expect(output.sessionId).toBe('sess_1')
    expect(output.failures).toEqual([])
  })

  test('test_failure_output_with_failures', () => {
    const item = new FailureItem({
      spanId: 'span_1',
      category: ['error'],
      confidence: [0.9],
      evidence: ['timeout'],
    })
    const output = new FailureOutput({ sessionId: 'sess_1', failures: [item] })
    expect(output.failures).toHaveLength(1)
    expect(output.failures[0]!.spanId).toBe('span_1')
  })

  test('test_rca_item_creation', () => {
    const item = new RCAItem({
      failureSpanId: 'span_1',
      location: 'span_0',
      causality: 'PRIMARY_FAILURE',
      propagationImpact: ['TASK_TERMINATION'],
      failureDetectionTiming: 'IMMEDIATELY_AT_OCCURRENCE',
      completionStatus: 'COMPLETE_FAILURE',
      rootCauseExplanation: 'The tool returned ambiguous results',
      fixType: 'TOOL_DESCRIPTION_FIX',
      fixRecommendation: 'Add disambiguation instructions',
    })
    expect(item.failureSpanId).toBe('span_1')
    expect(item.causality).toBe('PRIMARY_FAILURE')
    expect(item.failureDetectionTiming).toBe('IMMEDIATELY_AT_OCCURRENCE')
    expect(item.completionStatus).toBe('COMPLETE_FAILURE')
  })

  test('test_rca_output_empty', () => {
    const output = new RCAOutput()
    expect(output.rootCauses).toEqual([])
  })

  test('test_failure_error', () => {
    const err: FailureError = FailureErrorSchema.parse({
      location: 'span_1',
      category: ['hallucination'],
      confidence: ['high'],
      evidence: ['Made up data'],
    })
    expect(err.location).toBe('span_1')
    expect(err.confidence).toEqual(['high'])
  })

  test('test_failure_detection_structured_output', () => {
    const output = FailureDetectionStructuredOutputSchema.parse({
      errors: [
        {
          location: 'span_1',
          category: ['error'],
          confidence: ['low'],
          evidence: ['Timed out'],
        },
      ],
    })
    expect(output.errors).toHaveLength(1)
  })

  test('test_root_cause_item_with_aliases', () => {
    // RootCauseItem should accept both alias names and field names.
    const item = RootCauseItemSchema.parse({
      failureSpanId: 'span_1',
      location: 'span_0',
      failureCausality: 'PRIMARY_FAILURE',
      failurePropagationImpact: ['TASK_TERMINATION'],
      failureDetectionTiming: 'IMMEDIATELY_AT_OCCURRENCE',
      completionStatus: 'COMPLETE_FAILURE',
      rootCauseExplanation: 'Tool returned bad data',
      fixRecommendation: {
        fixType: 'TOOL_DESCRIPTION_FIX',
        recommendation: 'Add validation',
      },
    })
    expect(item.failureSpanId).toBe('span_1')
    expect(item.failureCausality).toBe('PRIMARY_FAILURE')
  })

  test('test_root_cause_item_from_llm_aliases', () => {
    // RootCauseItem should parse from LLM output using JSON aliases.
    const data = {
      'Failure Span ID': 'span_1',
      Location: 'span_0',
      'Failure Causality': 'SECONDARY_FAILURE',
      'Failure Propagation Impact': ['QUALITY_DEGRADATION'],
      'Failure Detection Timing': 'SEVERAL_STEPS_LATER',
      'Completion Status': 'PARTIAL_SUCCESS',
      'Root Cause Explanation': 'Ambiguous tool output',
      'Fix Recommendation': {
        'Fix Type': 'SYSTEM_PROMPT_FIX',
        Recommendation: 'Add disambiguation',
      },
    }
    const item = RootCauseItemSchema.parse(data)
    expect(item.failureSpanId).toBe('span_1')
    expect(item.failureCausality).toBe('SECONDARY_FAILURE')
    expect(item.fixRecommendation.fixType).toBe('SYSTEM_PROMPT_FIX')
  })

  test('test_rca_structured_output', () => {
    const output = RCAStructuredOutputSchema.parse({
      rootCauses: [
        {
          failureSpanId: 'span_1',
          location: 'span_0',
          failureCausality: 'PRIMARY_FAILURE',
          failurePropagationImpact: ['TASK_TERMINATION'],
          failureDetectionTiming: 'IMMEDIATELY_AT_OCCURRENCE',
          completionStatus: 'COMPLETE_FAILURE',
          rootCauseExplanation: 'Error',
          fixRecommendation: {
            fixType: 'OTHERS',
            recommendation: 'Fix it',
          },
        },
      ],
    })
    expect(output.rootCauses).toHaveLength(1)
  })

  test('test_failure_output_serialization_roundtrip', () => {
    // Test that models can serialize and deserialize.
    const item = new FailureItem({
      spanId: 'span_1',
      category: ['hallucination'],
      confidence: [0.9],
      evidence: ['Made up data'],
    })
    const output = new FailureOutput({ sessionId: 'sess_1', failures: [item] })
    const jsonStr = JSON.stringify(output.toJSON())
    const restored = FailureOutput.fromJSON(JSON.parse(jsonStr))
    expect(restored.sessionId).toBe('sess_1')
    expect(restored.failures[0]!.confidence[0]).toBe(0.9)
  })

  test('test_diagnosis_result_recommendations', () => {
    // Test that recommendations property extracts and deduplicates fixRecommendations.
    const result = new DiagnosisResult({
      sessionId: 'sess_1',
      rootCauses: [
        new RCAItem({
          failureSpanId: 's1',
          location: 's0',
          causality: 'PRIMARY_FAILURE',
          failureDetectionTiming: 'IMMEDIATELY_AT_OCCURRENCE',
          completionStatus: 'PARTIAL_SUCCESS',
          rootCauseExplanation: 'Bad tool output',
          fixType: 'TOOL_DESCRIPTION_FIX',
          fixRecommendation: 'Add disambiguation instructions',
        }),
        new RCAItem({
          failureSpanId: 's2',
          location: 's0',
          causality: 'SECONDARY_FAILURE',
          failureDetectionTiming: 'SEVERAL_STEPS_LATER',
          completionStatus: 'PARTIAL_SUCCESS',
          rootCauseExplanation: 'Missing context',
          fixType: 'SYSTEM_PROMPT_FIX',
          fixRecommendation: 'Add disambiguation instructions',
        }),
        new RCAItem({
          failureSpanId: 's3',
          location: 's1',
          causality: 'PRIMARY_FAILURE',
          failureDetectionTiming: 'SILENT_UNDETECTED',
          completionStatus: 'COMPLETE_FAILURE',
          rootCauseExplanation: 'Hallucination',
          fixType: 'SYSTEM_PROMPT_FIX',
          fixRecommendation: 'Add grounding examples',
        }),
      ],
    })
    const recs = result.recommendations
    expect(recs).toEqual(['Add disambiguation instructions', 'Add grounding examples'])
  })

  test('test_diagnosis_result_recommendations_empty', () => {
    // Recommendations should be empty when there are no root causes.
    const result = new DiagnosisResult({ sessionId: 'sess_1' })
    expect(result.recommendations).toEqual([])
  })

  test('test_fix_recommendation_camel_and_alias', () => {
    expect(FixRecommendationSchema.parse({ fixType: 'OTHERS', recommendation: 'x' }).fixType).toBe('OTHERS')
    expect(FixRecommendationSchema.parse({ 'Fix Type': 'OTHERS', Recommendation: 'x' }).recommendation).toBe('x')
  })
})
