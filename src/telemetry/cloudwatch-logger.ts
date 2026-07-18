interface CloudWatchLogsClientLike {
  send?: (command: any) => Promise<any>
  createLogGroup?: (input: Record<string, unknown>) => Promise<any>
  createLogStream?: (input: Record<string, unknown>) => Promise<any>
  describeLogStreams?: (input: Record<string, unknown>) => Promise<any>
  putLogEvents?: (input: Record<string, unknown>) => Promise<any>
}

export interface CloudWatchLogConfig {
  destinationLogGroup: string
  logStreamName: string
  serviceName: string
  resourceLogGroup: string | null
}

export interface CloudWatchEvaluationResult {
  message: string
  logData: Record<string, unknown>
  traceId: string
  evaluatorName: string
  score: number
  configId: string
  label?: string
  client?: CloudWatchLogsClientLike
  now?: () => number
}

let cloudWatchClient: CloudWatchLogsClientLike | undefined

export function parseCloudWatchLogConfig(environment: NodeJS.ProcessEnv = process.env): CloudWatchLogConfig {
  let logStreamName = 'default'
  for (const header of (environment.OTEL_EXPORTER_OTLP_LOGS_HEADERS ?? '').split(',')) {
    const separator = header.indexOf('=')
    if (separator < 0) continue
    if (header.slice(0, separator).trim() === 'x-aws-log-stream') {
      logStreamName = header.slice(separator + 1).trim()
    }
  }

  let serviceName: string | null = null
  let resourceLogGroup: string | null = null
  for (const attribute of (environment.OTEL_RESOURCE_ATTRIBUTES ?? '').split(',')) {
    const separator = attribute.indexOf('=')
    if (separator < 0) continue
    const key = attribute.slice(0, separator).trim()
    const value = attribute.slice(separator + 1).trim()
    if (key === 'service.name') serviceName = value
    if (key === 'aws.log.group.names') resourceLogGroup = value
  }
  if (!serviceName) {
    throw new TypeError('service.name must be set in OTEL_RESOURCE_ATTRIBUTES environment variable')
  }

  const configuredGroup = environment.EVALUATION_RESULTS_LOG_GROUP ?? 'default_strands_evals_results'
  return {
    destinationLogGroup: `/aws/bedrock-agentcore/evaluations/results/${configuredGroup}`,
    logStreamName,
    serviceName,
    resourceLogGroup,
  }
}

export async function sendEvaluationResultToCloudWatch(options: CloudWatchEvaluationResult): Promise<boolean> {
  try {
    const config = parseCloudWatchLogConfig()
    const client = options.client ?? (await getCloudWatchClient())
    await ignoreAlreadyExists(() =>
      callCloudWatch(client, 'createLogGroup', {
        logGroupName: config.destinationLogGroup,
      }),
    )
    await ignoreAlreadyExists(() =>
      callCloudWatch(client, 'createLogStream', {
        logGroupName: config.destinationLogGroup,
        logStreamName: config.logStreamName,
      }),
    )

    let sequenceToken: string | undefined
    try {
      const response = await callCloudWatch(client, 'describeLogStreams', {
        logGroupName: config.destinationLogGroup,
        logStreamNamePrefix: config.logStreamName,
      })
      sequenceToken = response.logStreams?.[0]?.uploadSequenceToken
    } catch {
      // CloudWatch accepts the first event without a sequence token.
    }

    const currentTimeMs = Math.floor(options.now?.() ?? Date.now())
    const currentTimeNs = currentTimeMs * 1_000_000
    const configArn = options.logData['aws.bedrock_agentcore.online_evaluation_config.arn']
    const onlineEvaluationConfigId =
      typeof configArn === 'string' && configArn.includes('/') ? configArn.split('/').at(-1)! : ''
    const label = options.label || 'YES'
    const emfLog = {
      resource: {
        attributes: {
          'aws.local.service': config.serviceName,
          'aws.service.type': 'gen_ai_agent',
          'telemetry.sdk.language': 'nodejs',
          'service.name': config.serviceName,
          'aws.log.group.names': config.resourceLogGroup ?? config.destinationLogGroup,
        },
      },
      timeUnixNano: currentTimeNs,
      observedTimeUnixNano: currentTimeNs,
      severityText: 'INFO',
      body: options.message,
      attributes: {
        otelServiceName: config.serviceName,
        otelTraceID: options.traceId,
        otelTraceSampled: true,
        ...options.logData,
      },
      flags: 1,
      traceId: options.traceId,
      onlineEvaluationConfigId,
      [options.evaluatorName]: options.score,
      label,
      'service.name': config.serviceName,
      _aws: {
        Timestamp: currentTimeMs,
        CloudWatchMetrics: [
          {
            Namespace: 'Bedrock-AgentCore/Evaluations',
            Dimensions: [
              ['service.name'],
              ['label', 'service.name'],
              ['service.name', 'onlineEvaluationConfigId'],
              ['label', 'service.name', 'onlineEvaluationConfigId'],
            ],
            Metrics: [{ Name: options.evaluatorName, Unit: 'None' }],
          },
        ],
      },
    }
    await callCloudWatch(client, 'putLogEvents', {
      logGroupName: config.destinationLogGroup,
      logStreamName: config.logStreamName,
      logEvents: [{ timestamp: currentTimeMs, message: JSON.stringify(emfLog) }],
      ...(sequenceToken && { sequenceToken }),
    })
    return true
  } catch (error) {
    console.warn(
      `Failed to send evaluation result to CloudWatch: ${error instanceof Error ? error.message : String(error)}`,
    )
    return false
  }
}

async function getCloudWatchClient(): Promise<CloudWatchLogsClientLike> {
  if (cloudWatchClient) return cloudWatchClient
  const { CloudWatchLogsClient } = await import('@aws-sdk/client-cloudwatch-logs')
  const client = new CloudWatchLogsClient({
    region: process.env.AWS_REGION ?? process.env.AWS_DEFAULT_REGION ?? 'us-east-1',
  }) as CloudWatchLogsClientLike
  cloudWatchClient = client
  return client
}

async function callCloudWatch(
  client: CloudWatchLogsClientLike,
  operation: 'createLogGroup' | 'createLogStream' | 'describeLogStreams' | 'putLogEvents',
  input: Record<string, unknown>,
): Promise<any> {
  const direct = client[operation]
  if (direct) return direct.call(client, input)
  if (!client.send) throw new TypeError(`CloudWatch client cannot ${operation}`)
  const sdk = await import('@aws-sdk/client-cloudwatch-logs')
  const constructors = {
    createLogGroup: sdk.CreateLogGroupCommand,
    createLogStream: sdk.CreateLogStreamCommand,
    describeLogStreams: sdk.DescribeLogStreamsCommand,
    putLogEvents: sdk.PutLogEventsCommand,
  }
  const Command = constructors[operation] as new (value: any) => unknown
  return client.send(new Command(input))
}

async function ignoreAlreadyExists(callback: () => Promise<unknown>): Promise<void> {
  try {
    await callback()
  } catch (error) {
    const name =
      typeof error === 'object' && error !== null && 'name' in error ? String((error as { name: unknown }).name) : ''
    if (name !== 'ResourceAlreadyExistsException') throw error
  }
}
