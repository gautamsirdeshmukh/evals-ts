/**
 * Types for detectors.
 *
 * Includes both output types (FailureOutput, RCAOutput, etc.) and
 * LLM structured output schemas (FailureDetectionStructuredOutput, etc.).
 */

import type { Model } from '@strands-agents/sdk'
import { z } from 'zod'

/** Minimum confidence level for failure detection filtering. */
export enum ConfidenceLevel {
  Low = 'low',
  Medium = 'medium',
  High = 'high',
}

/** When to run diagnosis in an experiment. */
export enum DiagnosisTrigger {
  OnFailure = 'on_failure',
  Always = 'always',
}

export interface DiagnosisConfigOptions {
  trigger?: DiagnosisTrigger
  model?: Model | string | null
  confidenceThreshold?: ConfidenceLevel
}

/**
 * Configuration for detectors in an experiment.
 *
 * @property trigger When to run diagnosis — "on_failure" or "always".
 * @property model The model to use for diagnosis.
 * @property confidenceThreshold Minimum confidence level for failure detection.
 */
export class DiagnosisConfig {
  trigger: DiagnosisTrigger
  model: Model | string | null
  confidenceThreshold: ConfidenceLevel

  constructor(options: DiagnosisConfigOptions = {}) {
    this.trigger = options.trigger ?? DiagnosisTrigger.OnFailure
    this.model = options.model ?? null
    this.confidenceThreshold = options.confidenceThreshold ?? ConfidenceLevel.Medium
  }
}

/**
 * A single detected failure.
 *
 * `confidence` is a list of floats (one per category) in the range [0.0, 1.0].
 * Strings from the LLM (`"low"|"medium"|"high"`) are mapped to numeric
 * values at parse time so downstream thresholding and merging can use
 * direct numeric comparisons.
 */
export class FailureItem {
  spanId: string
  category: string[]
  confidence: number[]
  evidence: string[]

  constructor(options: { spanId: string; category: string[]; confidence: number[]; evidence: string[] }) {
    this.spanId = options.spanId
    this.category = options.category
    this.confidence = options.confidence
    this.evidence = options.evidence
  }

  toJSON(): Record<string, unknown> {
    return { span_id: this.spanId, category: this.category, confidence: this.confidence, evidence: this.evidence }
  }

  static fromJSON(value: Record<string, any>): FailureItem {
    return new FailureItem({
      spanId: value.spanId ?? value.span_id,
      category: value.category,
      confidence: value.confidence,
      evidence: value.evidence,
    })
  }
}

/** Output from detectFailures(). */
export class FailureOutput {
  sessionId: string
  failures: FailureItem[]

  constructor(options: { sessionId: string; failures?: FailureItem[] }) {
    this.sessionId = options.sessionId
    this.failures = options.failures ?? []
  }

  toJSON(): Record<string, unknown> {
    return { session_id: this.sessionId, failures: this.failures.map((failure) => failure.toJSON()) }
  }

  static fromJSON(value: Record<string, any>): FailureOutput {
    return new FailureOutput({
      sessionId: value.sessionId ?? value.session_id,
      failures: ((value.failures ?? []) as Record<string, any>[]).map(FailureItem.fromJSON),
    })
  }
}

/** A single root cause finding. */
export class RCAItem {
  failureSpanId: string
  location: string
  causality: string
  propagationImpact: string[]
  failureDetectionTiming: string
  completionStatus: string
  rootCauseExplanation: string
  fixType: string
  fixRecommendation: string

  constructor(options: {
    failureSpanId: string
    location: string
    causality: string
    propagationImpact?: string[]
    failureDetectionTiming: string
    completionStatus: string
    rootCauseExplanation: string
    fixType: string
    fixRecommendation: string
  }) {
    this.failureSpanId = options.failureSpanId
    this.location = options.location
    this.causality = options.causality
    this.propagationImpact = options.propagationImpact ?? []
    this.failureDetectionTiming = options.failureDetectionTiming
    this.completionStatus = options.completionStatus
    this.rootCauseExplanation = options.rootCauseExplanation
    this.fixType = options.fixType
    this.fixRecommendation = options.fixRecommendation
  }

  toJSON(): Record<string, unknown> {
    return {
      failure_span_id: this.failureSpanId,
      location: this.location,
      causality: this.causality,
      propagation_impact: this.propagationImpact,
      failure_detection_timing: this.failureDetectionTiming,
      completion_status: this.completionStatus,
      root_cause_explanation: this.rootCauseExplanation,
      fix_type: this.fixType,
      fix_recommendation: this.fixRecommendation,
    }
  }

  static fromJSON(value: Record<string, any>): RCAItem {
    return new RCAItem({
      failureSpanId: value.failureSpanId ?? value.failure_span_id,
      location: value.location,
      causality: value.causality,
      propagationImpact: value.propagationImpact ?? value.propagation_impact ?? [],
      failureDetectionTiming: value.failureDetectionTiming ?? value.failure_detection_timing,
      completionStatus: value.completionStatus ?? value.completion_status,
      rootCauseExplanation: value.rootCauseExplanation ?? value.root_cause_explanation,
      fixType: value.fixType ?? value.fix_type,
      fixRecommendation: value.fixRecommendation ?? value.fix_recommendation,
    })
  }
}

/** Output from analyzeRootCause(). */
export class RCAOutput {
  rootCauses: RCAItem[]

  constructor(options: { rootCauses?: RCAItem[] } = {}) {
    this.rootCauses = options.rootCauses ?? []
  }

  toJSON(): Record<string, unknown> {
    return { root_causes: this.rootCauses.map((rootCause) => rootCause.toJSON()) }
  }

  static fromJSON(value: Record<string, any>): RCAOutput {
    return new RCAOutput({
      rootCauses: ((value.rootCauses ?? value.root_causes ?? []) as Record<string, any>[]).map(RCAItem.fromJSON),
    })
  }
}

/** Output from diagnoseSession(). */
export class DiagnosisResult {
  sessionId: string
  failures: FailureItem[]
  rootCauses: RCAItem[]

  constructor(options: { sessionId: string; failures?: FailureItem[]; rootCauses?: RCAItem[] }) {
    this.sessionId = options.sessionId
    this.failures = options.failures ?? []
    this.rootCauses = options.rootCauses ?? []
  }

  /** Deduplicated fix recommendations from all root causes. */
  get recommendations(): string[] {
    const seen = new Set<string>()
    const result: string[] = []
    for (const rootCause of this.rootCauses) {
      const rec = rootCause.fixRecommendation.trim()
      if (rec && !seen.has(rec)) {
        result.push(rec)
        seen.add(rec)
      }
    }
    return result
  }

  toJSON(): Record<string, unknown> {
    return {
      session_id: this.sessionId,
      failures: this.failures.map((failure) => failure.toJSON()),
      root_causes: this.rootCauses.map((rootCause) => rootCause.toJSON()),
    }
  }

  static fromJSON(value: Record<string, any>): DiagnosisResult {
    return new DiagnosisResult({
      sessionId: value.sessionId ?? value.session_id,
      failures: ((value.failures ?? []) as Record<string, any>[]).map(FailureItem.fromJSON),
      rootCauses: ((value.rootCauses ?? value.root_causes ?? []) as Record<string, any>[]).map(RCAItem.fromJSON),
    })
  }
}

// =============================================================================
// LLM structured-output schemas (zod). These mirror the Pydantic BaseModels
// used purely as `structured_output_model` targets in Python.
// =============================================================================

/** LLM output schema: single failure entry. */
export const FailureErrorSchema = z.object({
  location: z.string(),
  category: z.array(z.string()),
  confidence: z.array(z.enum(['low', 'medium', 'high'])),
  evidence: z.array(z.string()),
})

export type FailureError = z.infer<typeof FailureErrorSchema>

/** LLM output schema: failure detection result. */
export const FailureDetectionStructuredOutputSchema = z.object({
  errors: z.array(FailureErrorSchema),
})

export type FailureDetectionStructuredOutput = z.infer<typeof FailureDetectionStructuredOutputSchema>

const FixTypeSchema = z.enum(['SYSTEM_PROMPT_FIX', 'TOOL_DESCRIPTION_FIX', 'OTHERS'])
const FailureCausalitySchema = z.enum(['PRIMARY_FAILURE', 'SECONDARY_FAILURE', 'TERTIARY_FAILURE', 'UNCLEAR'])
const FailurePropagationImpactSchema = z.enum([
  'TASK_TERMINATION',
  'QUALITY_DEGRADATION',
  'INCORRECT_PATH',
  'STATE_CORRUPTION',
  'NO_PROPAGATION',
  'UNCLEAR',
])
const FailureDetectionTimingSchema = z.enum([
  'IMMEDIATELY_AT_OCCURRENCE',
  'SEVERAL_STEPS_LATER',
  'ONLY_AT_TASK_END',
  'SILENT_UNDETECTED',
])
const CompletionStatusSchema = z.enum(['COMPLETE_SUCCESS', 'PARTIAL_SUCCESS', 'COMPLETE_FAILURE'])

/**
 * LLM output schema: fix recommendation. Accepts both camelCase field names and
 * the aliased "Fix Type"/"Recommendation" keys the LLM produces.
 */
const CamelFixRecommendationSchema = z.object({
  fixType: FixTypeSchema,
  recommendation: z.string(),
})

const AliasedFixRecommendationSchema = z
  .object({
    'Fix Type': FixTypeSchema,
    Recommendation: z.string(),
  })
  .transform((value) => ({
    fixType: value['Fix Type'],
    recommendation: value.Recommendation,
  }))

export const FixRecommendationSchema = z.union([CamelFixRecommendationSchema, AliasedFixRecommendationSchema])

export type FixRecommendation = z.infer<typeof FixRecommendationSchema>

/** LLM output schema: single root cause entry. Accepts field names and JSON aliases. */
const CamelRootCauseItemSchema = z.object({
  failureSpanId: z.string(),
  location: z.string(),
  failureCausality: FailureCausalitySchema,
  failurePropagationImpact: z.array(FailurePropagationImpactSchema),
  failureDetectionTiming: FailureDetectionTimingSchema,
  completionStatus: CompletionStatusSchema,
  rootCauseExplanation: z.string(),
  fixRecommendation: FixRecommendationSchema,
})

const AliasedRootCauseItemSchema = z
  .object({
    'Failure Span ID': z.string(),
    Location: z.string(),
    'Failure Causality': FailureCausalitySchema,
    'Failure Propagation Impact': z.array(FailurePropagationImpactSchema),
    'Failure Detection Timing': FailureDetectionTimingSchema,
    'Completion Status': CompletionStatusSchema,
    'Root Cause Explanation': z.string(),
    'Fix Recommendation': FixRecommendationSchema,
  })
  .transform((value) => ({
    failureSpanId: value['Failure Span ID'],
    location: value.Location,
    failureCausality: value['Failure Causality'],
    failurePropagationImpact: value['Failure Propagation Impact'],
    failureDetectionTiming: value['Failure Detection Timing'],
    completionStatus: value['Completion Status'],
    rootCauseExplanation: value['Root Cause Explanation'],
    fixRecommendation: value['Fix Recommendation'],
  }))

export const RootCauseItemSchema = z.union([CamelRootCauseItemSchema, AliasedRootCauseItemSchema])

export type RootCauseItem = z.infer<typeof RootCauseItemSchema>

/** LLM output schema: root cause analysis result. */
export const RCAStructuredOutputSchema = z.union([
  z.object({ rootCauses: z.array(RootCauseItemSchema) }),
  z.object({ root_causes: z.array(RootCauseItemSchema) }).transform((value) => ({ rootCauses: value.root_causes })),
  z.array(RootCauseItemSchema).transform((rootCauses) => ({ rootCauses })),
])

export type RCAStructuredOutput = z.infer<typeof RCAStructuredOutputSchema>
