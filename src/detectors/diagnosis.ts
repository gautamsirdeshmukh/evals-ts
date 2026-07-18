/** Session diagnosis: detect failures and analyze root causes. */

import type { Model } from '@strands-agents/sdk'
import { ConfidenceLevel, DiagnosisResult, type RCAItem } from '../types/detector.js'
import type { Session } from '../types/trace.js'
import { detectFailures } from './failure-detector.js'
import { analyzeRootCause } from './root-cause-analyzer.js'

export interface DiagnoseSessionOptions {
  model?: Model | string | null | undefined
  confidenceThreshold?: ConfidenceLevel
}

/**
 * Run failure detection and root cause analysis on a session.
 *
 * Pipeline: detectFailures → analyzeRootCause (if failures found).
 *
 * @param session The Session object to diagnose.
 * @param options.model Model for LLM-based detectors. null/undefined uses default.
 * @param options.confidenceThreshold Minimum confidence for failure detection.
 * @returns DiagnosisResult with failures and root causes.
 */
export async function diagnoseSession(
  session: Session,
  options: DiagnoseSessionOptions = {},
): Promise<DiagnosisResult> {
  const failureOutput = await detectFailures(session, {
    confidenceThreshold: options.confidenceThreshold ?? ConfidenceLevel.Low,
    model: options.model,
  })

  let rootCauses: RCAItem[] = []
  if (failureOutput.failures.length > 0) {
    const rcaOutput = await analyzeRootCause(session, {
      failures: failureOutput.failures,
      model: options.model,
    })
    rootCauses = rcaOutput.rootCauses
  }

  return new DiagnosisResult({
    sessionId: session.sessionId,
    failures: failureOutput.failures,
    rootCauses,
  })
}
