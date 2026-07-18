/**
 * Root cause analysis for agent execution sessions.
 *
 * Performs deep causal analysis of detected failures using a 3-tier hierarchical
 * strategy to handle sessions that exceed LLM context limits:
 *
 * 1. Direct analysis (full session)
 * 2. Failure path pruning (keep only ancestor + descendant spans of failures)
 * 3. Chunked analysis with merge (split pruned session, analyze each, merge)
 */

import { Agent, ContextWindowOverflowError, type Model } from '@strands-agents/sdk'
import { z } from 'zod'
import { type FailureItem, RCAItem, RCAOutput, RCAStructuredOutputSchema } from '../types/detector.js'
import { type Session, type Span, sessionToJSON, sessionFromJSON } from '../types/trace.js'
import { wouldExceedContext } from './chunking.js'
import { RCA_MAX_DESCENDANTS, RCA_MIN_WINDOW_SIZE, RCA_WINDOW_SPLIT_FACTOR } from './constants.js'
import { detectFailures } from './failure-detector.js'
import { getMergeTemplate, getTemplate } from './prompt-templates/root-cause/index.js'
import { isContextExceeded, resolveModel, serializeSession, serializeSpans } from './utils.js'

const TEMPLATE_VERSION = 'v0'
const TEMPLATE = getTemplate(TEMPLATE_VERSION)
const MERGE_TEMPLATE = getMergeTemplate(TEMPLATE_VERSION)

// Plain schema (no transforms) used as the `structuredOutputSchema` passed to
// the SDK Agent. It mirrors the aliased JSON the LLM produces. Parsing/mapping
// into public RCAItems is handled separately by parseStructuredResult, which
// uses the transform-based schema from types/detector.ts.
const RootCauseWireItemSchema = z.object({
  'Failure Span ID': z.string(),
  Location: z.string(),
  'Failure Causality': z.enum(['PRIMARY_FAILURE', 'SECONDARY_FAILURE', 'TERTIARY_FAILURE', 'UNCLEAR']),
  'Failure Propagation Impact': z.array(
    z.enum([
      'TASK_TERMINATION',
      'QUALITY_DEGRADATION',
      'INCORRECT_PATH',
      'STATE_CORRUPTION',
      'NO_PROPAGATION',
      'UNCLEAR',
    ]),
  ),
  'Failure Detection Timing': z.enum([
    'IMMEDIATELY_AT_OCCURRENCE',
    'SEVERAL_STEPS_LATER',
    'ONLY_AT_TASK_END',
    'SILENT_UNDETECTED',
  ]),
  'Completion Status': z.enum(['COMPLETE_SUCCESS', 'PARTIAL_SUCCESS', 'COMPLETE_FAILURE']),
  'Root Cause Explanation': z.string(),
  'Fix Recommendation': z.object({
    'Fix Type': z.enum(['SYSTEM_PROMPT_FIX', 'TOOL_DESCRIPTION_FIX', 'OTHERS']),
    Recommendation: z.string(),
  }),
})

const RCAWireSchema = z.object({
  root_causes: z.array(RootCauseWireItemSchema),
})

export interface AnalyzeRootCauseOptions {
  failures?: FailureItem[] | null | undefined
  model?: Model | string | null | undefined
}

/**
 * Perform root cause analysis on detected failures in a session.
 *
 * Uses a 3-tier fallback strategy for handling large sessions:
 * 1. Direct: analyze full session in one LLM call
 * 2. Pruned: keep only spans on failure paths, retry
 * 3. Chunked: split pruned session into windows, analyze each, merge
 *
 * @param session The Session object to analyze.
 * @param options.failures List of FailureItems from detectFailures(). If null/undefined,
 *   detectFailures() is called automatically.
 * @param options.model A Model instance, model ID string (wrapped in BedrockModel),
 *   or null (uses default). Passed to Strands Agent.
 * @returns RCAOutput with list of RCAItems.
 */
export async function analyzeRootCause(session: Session, options: AnalyzeRootCauseOptions = {}): Promise<RCAOutput> {
  let failures = options.failures ?? null
  if (failures === null) {
    failures = (await detectFailures(session, { model: options.model })).failures
  }
  if (failures.length === 0) {
    return new RCAOutput()
  }

  const effectiveModel = resolveModel(options.model)

  const sessionJson = serializeSession(session)
  const failuresJson = serializeFailures(failures)

  // Tier 1: Direct analysis
  const systemPrompt = TEMPLATE.buildPrompt(sessionJson, failuresJson)

  if (!wouldExceedContext(systemPrompt)) {
    try {
      const raw = await rcaDirect(systemPrompt, effectiveModel)
      return new RCAOutput({ rootCauses: raw })
    } catch (error) {
      if (!isContextExceeded(error)) {
        throw error
      }
    }
  }

  // Tier 2: Pruned analysis
  const failureSpanIds = failures.map((f) => f.spanId)
  const prunedSession = pruneSessionToFailurePaths(session, failureSpanIds)
  const prunedJson = serializeSession(prunedSession)

  const prunedPrompt = TEMPLATE.buildPrompt(prunedJson, failuresJson)

  if (!wouldExceedContext(prunedPrompt)) {
    try {
      const raw = await rcaDirect(prunedPrompt, effectiveModel)
      return new RCAOutput({ rootCauses: raw })
    } catch (error) {
      if (!isContextExceeded(error)) {
        throw error
      }
    }
  }

  // Tier 3: Chunked analysis with merge
  const raw = await rcaChunked(prunedSession, failures, effectiveModel)
  return new RCAOutput({ rootCauses: raw })
}

async function rcaDirect(systemPrompt: string, model: Model): Promise<RCAItem[]> {
  const agent = new Agent({ model, systemPrompt, printer: false })
  const result = await agent.invoke(TEMPLATE.USER_PROMPT, { structuredOutputSchema: RCAWireSchema })
  return parseStructuredResult(result.structuredOutput)
}

/** Split pruned session into per-trace windows, analyze each, merge results. */
async function rcaChunked(prunedSession: Session, failures: FailureItem[], model: Model): Promise<RCAItem[]> {
  const totalSpans = prunedSession.traces.reduce((total, trace) => total + trace.spans.length, 0)

  if (totalSpans <= RCA_MIN_WINDOW_SIZE) {
    return []
  }

  const windowSize = Math.max(RCA_MIN_WINDOW_SIZE, Math.floor(totalSpans / RCA_WINDOW_SPLIT_FACTOR))
  const failuresJson = serializeFailures(failures)

  const chunkResults: string[] = []

  for (const trace of prunedSession.traces) {
    if (trace.spans.length === 0) {
      continue
    }

    for (let i = 0; i < trace.spans.length; i += windowSize) {
      const windowSpans = trace.spans.slice(i, i + windowSize)

      const windowSpanIds = new Set(windowSpans.map((s) => getSpanId(s)))
      const windowFailures = failures.filter((f) => windowSpanIds.has(f.spanId))
      const windowFailuresJson = windowFailures.length > 0 ? serializeFailures(windowFailures) : failuresJson

      const windowJson = serializeSpans(windowSpans)
      const systemPrompt = TEMPLATE.buildPrompt(windowJson, windowFailuresJson)

      try {
        const agent = new Agent({ model, systemPrompt, printer: false })
        const result = await agent.invoke(TEMPLATE.USER_PROMPT, { structuredOutputSchema: RCAWireSchema })
        const structured = RCAWireSchema.parse(result.structuredOutput)
        chunkResults.push(JSON.stringify(structured, null, 2))
      } catch (error) {
        // ContextWindowOverflowError, or a generic error whose message matches
        // the context-exceeded patterns, is swallowed and the chunk skipped.
        if (error instanceof ContextWindowOverflowError || isContextExceeded(error)) {
          continue
        }
        throw error
      }
    }
  }

  if (chunkResults.length === 0) {
    return []
  }

  if (chunkResults.length === 1) {
    return parseStructuredResult(JSON.parse(chunkResults[0]!))
  }

  // Merge chunk results
  const mergePrompt = MERGE_TEMPLATE.buildPrompt(chunkResults, failuresJson)

  const agent = new Agent({ model, systemPrompt: mergePrompt, printer: false })
  const result = await agent.invoke(MERGE_TEMPLATE.USER_PROMPT, { structuredOutputSchema: RCAWireSchema })
  return parseStructuredResult(result.structuredOutput)
}

/** Map a validated structured RCA output into public RCAItems. */
export function parseStructuredResult(value: unknown): RCAItem[] {
  const output = RCAStructuredOutputSchema.parse(value)
  return output.rootCauses.map(
    (rc) =>
      new RCAItem({
        failureSpanId: rc.failureSpanId,
        location: rc.location,
        causality: rc.failureCausality,
        propagationImpact: [...rc.failurePropagationImpact],
        failureDetectionTiming: rc.failureDetectionTiming,
        completionStatus: rc.completionStatus,
        rootCauseExplanation: rc.rootCauseExplanation,
        fixType: rc.fixRecommendation.fixType,
        fixRecommendation: rc.fixRecommendation.recommendation,
      }),
  )
}

/**
 * Prune session to keep only paths from root spans to failure spans.
 *
 * Keeps:
 * 1. All spans on paths from root to failure spans (ancestors)
 * 2. Up to maxDescendants descendants for each failure span (context)
 */
export function pruneSessionToFailurePaths(
  session: Session,
  failureSpanIds: string[],
  maxDescendants: number = RCA_MAX_DESCENDANTS,
): Session {
  if (failureSpanIds.length === 0) {
    return session
  }

  // Deep copy so we don't mutate the original (mirrors Python's deepcopy).
  const prunedSession = sessionFromJSON(sessionToJSON(session))
  const failureSet = new Set(failureSpanIds)

  for (const trace of prunedSession.traces) {
    const parentMap = new Map<string, string | null>()
    const childrenMap = new Map<string, string[]>()

    for (const span of trace.spans) {
      const sid = getSpanId(span)
      const pid = getParentSpanId(span)
      parentMap.set(sid, pid)
      if (pid) {
        const children = childrenMap.get(pid) ?? []
        children.push(sid)
        childrenMap.set(pid, children)
      }
    }

    const spansToKeep = new Set<string>()
    for (const fid of failureSet) {
      if (parentMap.has(fid)) {
        traceToRoots(fid, parentMap, spansToKeep)
        collectDescendants(fid, childrenMap, spansToKeep, maxDescendants)
      }
    }

    trace.spans = trace.spans.filter((s) => spansToKeep.has(getSpanId(s)))
  }

  return prunedSession
}

export function traceToRoots(spanId: string, parentMap: Map<string, string | null>, visited: Set<string>): void {
  if (visited.has(spanId) || !parentMap.has(spanId)) {
    return
  }
  visited.add(spanId)
  const parentId = parentMap.get(spanId)
  if (parentId) {
    traceToRoots(parentId, parentMap, visited)
  }
}

export function collectDescendants(
  spanId: string,
  childrenMap: Map<string, string[]>,
  visited: Set<string>,
  maxCount: number,
): void {
  if (maxCount <= 0) {
    return
  }
  const queue: string[] = [spanId]
  let collected = 0
  while (queue.length > 0 && collected < maxCount) {
    const current = queue.shift()!
    for (const childId of childrenMap.get(current) ?? []) {
      if (collected >= maxCount) {
        break
      }
      if (!visited.has(childId)) {
        visited.add(childId)
        queue.push(childId)
        collected += 1
      }
    }
  }
}

function getSpanId(span: Span): string {
  return span.spanInfo.spanId ?? ''
}

function getParentSpanId(span: Span): string | null {
  return span.spanInfo.parentSpanId
}

function serializeFailures(failures: FailureItem[]): string {
  return JSON.stringify(
    failures.map((f) => f.toJSON()),
    null,
    2,
  )
}
