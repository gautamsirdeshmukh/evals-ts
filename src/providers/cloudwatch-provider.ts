/** CloudWatch trace provider for retrieving agent traces from AWS CloudWatch Logs. */

import { CloudWatchLogsParser } from '../mappers/cloudwatch-parser.js'
import { detectOtelMapper } from '../mappers/utils.js'
import type { SessionMapper } from '../mappers/session-mapper.js'
import { SpanType, type AgentInvocationSpan, type Session } from '../types/trace.js'
import type { TaskOutput } from '../types/evaluation.js'
import { sleep } from '../utils.js'
import { ProviderError, SessionNotFoundError } from './exceptions.js'
import { TraceProvider } from './trace-provider.js'

/**
 * A minimal CloudWatch Logs client surface.
 *
 * Mirrors the boto3 `logs` client methods the provider calls. In production a
 * client is created from `@aws-sdk/client-cloudwatch-logs`; tests inject a mock.
 */
export interface CloudWatchLogsClientLike {
  send?: (command: any) => Promise<any>
  startQuery?: (input: Record<string, unknown>) => Promise<any>
  getQueryResults?: (input: Record<string, unknown>) => Promise<any>
  describeLogGroups?: (input: Record<string, unknown>) => Promise<any>
}

export interface CloudWatchProviderOptions {
  region?: string
  logGroup?: string
  agentName?: string
  lookbackDays?: number
  queryTimeoutSeconds?: number
  mapper?: SessionMapper
  endTime?: Date
  /** Injectable CloudWatch Logs client. Defaults to a lazily-imported AWS SDK client. */
  client?: CloudWatchLogsClientLike
}

/**
 * Retrieves agent trace data from AWS CloudWatch Logs for evaluation.
 *
 * Queries CloudWatch Logs Insights to fetch OTEL log records from an
 * agent-specific runtime log group, parses body.input/output messages,
 * and returns Session objects ready for the evaluation pipeline.
 */
export class CloudWatchProvider extends TraceProvider {
  static readonly spansLogGroup = 'aws/spans'

  private client: CloudWatchLogsClientLike | undefined
  private readonly injectedClient: CloudWatchLogsClientLike | undefined
  private readonly region: string
  private readonly explicitLogGroup: string | undefined
  private readonly agentName: string | undefined
  private resolvedLogGroup: string | undefined
  private readonly lookbackDays: number
  private queryTimeoutSeconds: number
  private readonly mapper: SessionMapper | undefined
  private readonly endTime: Date | undefined

  /**
   * Initialize the CloudWatch provider.
   *
   * The log group can be specified directly or discovered automatically
   * from an agent name. Region falls back to AWS_REGION, then
   * AWS_DEFAULT_REGION, then `us-east-1`.
   *
   * @throws ProviderError If neither `logGroup` nor `agentName` is provided.
   */
  constructor(options: CloudWatchProviderOptions = {}) {
    super()

    this.region = options.region ?? process.env.AWS_REGION ?? process.env.AWS_DEFAULT_REGION ?? 'us-east-1'
    this.injectedClient = options.client
    this.explicitLogGroup = options.logGroup
    this.agentName = options.agentName
    this.lookbackDays = options.lookbackDays ?? 30
    this.queryTimeoutSeconds = options.queryTimeoutSeconds ?? 60.0
    this.mapper = options.mapper
    this.endTime = options.endTime

    if (!options.logGroup && !options.agentName) {
      throw new ProviderError('CloudWatch: either log_group or agent_name must be provided')
    }
  }

  /**
   * Fetch all traces for a session and return evaluation data.
   *
   * Queries two CloudWatch log groups:
   *
   * 1. **Runtimes log group** — event records with `body.input/output.messages`
   * 2. **aws/spans** — lightweight hierarchy lookup (`spanId → parentSpanId`)
   *    to enrich the events with proper parent-child relationships.
   */
  override async getEvaluationData(sessionId: string): Promise<TaskOutput> {
    const query = `fields @message | filter attributes.session.id like '${sessionId}' | sort @timestamp asc | limit 10000`

    let rawRecords: Record<string, any>[]
    try {
      rawRecords = await this.runLogsInsightsQuery(query)
    } catch (error) {
      if (error instanceof ProviderError) {
        throw error
      }
      throw new ProviderError(`CloudWatch: failed to query spans for session '${sessionId}': ${errorMessage(error)}`)
    }

    if (rawRecords.length === 0) {
      throw new SessionNotFoundError(`CloudWatch: no spans found for session_id='${sessionId}'`)
    }

    // Normalize raw CloudWatch log records into the standard span format.
    const spanDicts = new CloudWatchLogsParser(rawRecords).parse()

    if (spanDicts.length === 0) {
      throw new SessionNotFoundError(`CloudWatch: no normalizable spans found for session_id='${sessionId}'`)
    }

    // Enrich with hierarchy from aws/spans (best-effort).
    const hierarchy = await this.fetchSpanHierarchy(sessionId)
    if (hierarchy.size > 0) {
      for (const span of spanDicts) {
        const parent = hierarchy.get(span.span_id ?? '')
        if (parent) {
          span.parent_span_id = parent
        }
      }
    }

    const mapper = this.mapper ?? detectOtelMapper(spanDicts)
    const session = mapper.mapToSession(spanDicts, sessionId)

    if (session.traces.length === 0) {
      throw new SessionNotFoundError(
        `CloudWatch: spans found for session_id='${sessionId}' but none contained convertible spans`,
      )
    }

    const output = this.extractOutput(session)
    return { output, trajectory: session }
  }

  /** Resolve the log group, discovering it from an agent name if needed. */
  protected async getLogGroup(): Promise<string> {
    if (this.resolvedLogGroup) {
      return this.resolvedLogGroup
    }
    if (this.explicitLogGroup) {
      this.resolvedLogGroup = this.explicitLogGroup
    } else {
      this.resolvedLogGroup = await this.discoverLogGroup(this.agentName!)
    }
    return this.resolvedLogGroup
  }

  /** Discover the runtime log group for an agent via describe_log_groups. */
  protected async discoverLogGroup(agentName: string): Promise<string> {
    const prefix = `/aws/bedrock-agentcore/runtimes/${agentName}`
    const client = await this.getClient()
    const response = await callClient(client, 'describeLogGroups', 'DescribeLogGroupsCommand', {
      logGroupNamePrefix: prefix,
    })
    const logGroups = response.logGroups ?? []
    if (logGroups.length === 0) {
      throw new ProviderError(`CloudWatch: no log group found for agent_name='${agentName}' (prefix=${prefix})`)
    }
    return logGroups[0].logGroupName
  }

  /** Fetch spanId→parentSpanId map from aws/spans. Returns empty map on failure. */
  protected async fetchSpanHierarchy(sessionId: string): Promise<Map<string, string>> {
    const query = `fields spanId, parentSpanId | filter attributes.session.id like '${sessionId}' | limit 10000`
    let rawResults: { field?: string; value?: string }[][]
    try {
      const client = await this.getClient()
      const end = this.endTime ?? new Date()
      const response = await callClient(client, 'startQuery', 'StartQueryCommand', {
        logGroupName: CloudWatchProvider.spansLogGroup,
        startTime: Math.floor((end.getTime() - this.lookbackDays * 86_400_000) / 1_000),
        endTime: Math.floor(end.getTime() / 1_000),
        queryString: query,
      })
      rawResults = await this.pollQueryResults(response.queryId)
    } catch {
      // CloudWatch: aws/spans hierarchy query failed, continuing without hierarchy
      return new Map()
    }

    const hierarchy = new Map<string, string>()
    for (const row of rawResults) {
      const fields = Object.fromEntries(row.map((f) => [f.field, f.value]))
      const spanId = fields.spanId ?? ''
      const parentSpanId = fields.parentSpanId ?? ''
      if (spanId && parentSpanId) {
        hierarchy.set(spanId, parentSpanId)
      }
    }

    return hierarchy
  }

  // --- Internal: CW Logs Insights query execution ---

  /** Execute a CW Logs Insights query and return parsed span dicts from @message fields. */
  protected async runLogsInsightsQuery(query: string): Promise<Record<string, any>[]> {
    const end = this.endTime ?? new Date()
    const startTime = new Date(end.getTime() - this.lookbackDays * 86_400_000)
    const client = await this.getClient()
    const logGroup = await this.getLogGroup()

    let response: any
    try {
      response = await callClient(client, 'startQuery', 'StartQueryCommand', {
        logGroupName: logGroup,
        startTime: Math.floor(startTime.getTime() / 1_000),
        endTime: Math.floor(end.getTime() / 1_000),
        queryString: query,
      })
    } catch (error) {
      throw new ProviderError(`CloudWatch: failed to start query: ${errorMessage(error)}`)
    }

    const queryId = response.queryId
    const rawResults = await this.pollQueryResults(queryId)
    return CloudWatchProvider.parseQueryResults(rawResults)
  }

  /** Poll for query completion with exponential backoff. Returns raw result rows. */
  protected async pollQueryResults(queryId: string): Promise<{ field?: string; value?: string }[][]> {
    let delay = 500
    const maxDelay = 8_000
    const deadline = Date.now() + this.queryTimeoutSeconds * 1_000
    const client = await this.getClient()

    for (;;) {
      const response = await callClient(client, 'getQueryResults', 'GetQueryResultsCommand', { queryId })
      const status = response.status ?? ''

      if (status === 'Complete') {
        return response.results ?? []
      } else if (['Failed', 'Cancelled', 'Timeout'].includes(status)) {
        throw new ProviderError(`CloudWatch: query ${status}`)
      }

      if (Date.now() >= deadline) {
        throw new ProviderError(`CloudWatch: query timed out after ${this.queryTimeoutSeconds}s`)
      }

      await sleep(delay)
      delay = Math.min(delay * 2, maxDelay)
    }
  }

  /** Parse @message fields from CW Logs Insights results into span dicts. */
  protected static parseQueryResults(results: { field?: string; value?: string }[][]): Record<string, any>[] {
    const spanDicts: Record<string, any>[] = []
    for (const row of results) {
      for (const field of row) {
        if (field.field === '@message') {
          try {
            spanDicts.push(JSON.parse(field.value ?? ''))
          } catch {
            // Failed to parse @message; skip.
          }
        }
      }
    }
    return spanDicts
  }

  // --- Internal: output extraction ---

  /** Extract the final agent response from the session for TaskOutput.output. */
  protected extractOutput(session: Session): string {
    for (const trace of [...session.traces].reverse()) {
      for (const span of [...trace.spans].reverse()) {
        if (span.spanType === SpanType.AgentInvocation) {
          return (span as AgentInvocationSpan).agentResponse
        }
      }
    }
    return ''
  }

  private async getClient(): Promise<CloudWatchLogsClientLike> {
    if (this.injectedClient) {
      return this.injectedClient
    }
    if (this.client) {
      return this.client
    }
    try {
      const mod: any = await import('@aws-sdk/client-cloudwatch-logs')
      const created: CloudWatchLogsClientLike = new mod.CloudWatchLogsClient({ region: this.region })
      this.client = created
      return created
    } catch (error) {
      throw new ProviderError(`CloudWatch: failed to create logs client: ${errorMessage(error)}`)
    }
  }
}

/**
 * Call a CloudWatch Logs client method, preferring a direct method (mock or
 * flat-client style) and falling back to the AWS SDK command/`send` pattern.
 */
async function callClient(
  client: CloudWatchLogsClientLike,
  method: 'startQuery' | 'getQueryResults' | 'describeLogGroups',
  commandName: string,
  input: Record<string, unknown>,
): Promise<any> {
  const direct = client[method]
  if (direct) {
    return direct.call(client, input)
  }
  const mod: any = await import('@aws-sdk/client-cloudwatch-logs')
  const Command = mod[commandName]
  return client.send!(new Command(input))
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
