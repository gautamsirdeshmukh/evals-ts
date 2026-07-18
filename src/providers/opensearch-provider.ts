/**
 * OpenSearch trace provider for retrieving agent evaluation data.
 *
 * Requires the opensearch extra:
 *     npm install @strands-agents/evals (with opensearch retriever)
 */

import { OpenSearchSessionMapper, type OpenSearchSpanRecord } from '../mappers/opensearch-session-mapper.js'
import { SpanType, type AgentInvocationSpan, type Session } from '../types/trace.js'
import type { TaskOutput } from '../types/evaluation.js'
import { ProviderError, SessionNotFoundError, TraceProviderError } from './exceptions.js'
import { TraceProvider } from './trace-provider.js'

/**
 * A retriever that queries OpenSearch for a session's traces.
 *
 * Mirrors `OpenSearchTraceRetriever` from opensearch-genai-observability-sdk-py.
 * `getTraces` returns a session record whose `traces[].spans` are SpanRecords.
 */
export interface OpenSearchRetriever {
  getTraces(sessionId: string): Promise<any> | any
}

export interface OpenSearchProviderOptions {
  /** Injectable retriever. When omitted, `host`/`index`/`auth`/`verifyCerts` are used. */
  retriever?: OpenSearchRetriever
  mapper?: OpenSearchSessionMapper
  host?: string
  index?: string
  auth?: [string, string] | null
  verifyCerts?: boolean
}

/**
 * Retrieves agent traces from OpenSearch via genai-observability-sdk-py.
 *
 * Wraps OpenSearchTraceRetriever to query spans by session (conversation)
 * ID or trace ID and returns Session objects for the evaluation pipeline.
 */
export class OpenSearchProvider extends TraceProvider {
  private readonly retriever: OpenSearchRetriever
  private readonly mapper: OpenSearchSessionMapper

  /**
   * Initialize the OpenSearch provider.
   *
   * @throws Error If no retriever is injected and no HTTP configuration is provided.
   */
  constructor(options: OpenSearchProviderOptions = {}) {
    super()
    if (!options.retriever) {
      throw new Error(
        'opensearch retriever is required. Provide a retriever, or configure host/index/auth via the CLI.',
      )
    }
    this.retriever = options.retriever
    this.mapper = options.mapper ?? new OpenSearchSessionMapper()
  }

  /** Retrieve traces for a session and return evaluation data. */
  override async getEvaluationData(sessionId: string): Promise<TaskOutput> {
    let sessionRecord: any
    try {
      sessionRecord = await this.retriever.getTraces(sessionId)
    } catch (error) {
      if (error instanceof TraceProviderError) {
        throw error
      }
      throw new ProviderError(`Failed to query OpenSearch: ${errorMessage(error)}`)
    }

    if (!sessionRecord?.traces?.length) {
      throw new SessionNotFoundError(`No traces found for session: ${sessionId}`)
    }

    const spanRecords = (sessionRecord.traces as any[]).flatMap(
      (trace) => (trace.spans ?? []) as OpenSearchSpanRecord[],
    )
    const session = this.mapper.mapToSession(spanRecords, sessionId)
    const output = OpenSearchProvider.extractOutput(session)

    return { output, trajectory: session }
  }

  /** Extract final agent response from the last AgentInvocationSpan. */
  private static extractOutput(session: Session): string {
    for (const trace of [...session.traces].reverse()) {
      for (const span of [...trace.spans].reverse()) {
        if (span.spanType === SpanType.AgentInvocation && (span as AgentInvocationSpan).agentResponse) {
          return (span as AgentInvocationSpan).agentResponse
        }
      }
    }
    return ''
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
