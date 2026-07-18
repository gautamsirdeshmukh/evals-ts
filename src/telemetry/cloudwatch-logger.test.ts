import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseCloudWatchLogConfig, sendEvaluationResultToCloudWatch } from './cloudwatch-logger.js'

// The CloudWatch logger has no Python counterpart under strands_evals.telemetry; these tests cover
// the TypeScript-only AgentCore online-evaluation logging path.

const originalEnvironment = { ...process.env }

beforeEach(() => {
  process.env = { ...originalEnvironment }
})

afterEach(() => {
  process.env = { ...originalEnvironment }
  vi.restoreAllMocks()
})

describe('cloudwatch-logger', () => {
  it('parses AgentCore log configuration from the environment', () => {
    process.env.OTEL_EXPORTER_OTLP_LOGS_HEADERS = 'other=x,x-aws-log-stream=evaluation-stream'
    process.env.OTEL_RESOURCE_ATTRIBUTES =
      'service.name=checkout-agent,aws.log.group.names=/aws/bedrock-agentcore/runtime'
    process.env.EVALUATION_RESULTS_LOG_GROUP = 'checkout-evaluations'

    expect(parseCloudWatchLogConfig()).toEqual({
      destinationLogGroup: '/aws/bedrock-agentcore/evaluations/results/checkout-evaluations',
      logStreamName: 'evaluation-stream',
      serviceName: 'checkout-agent',
      resourceLogGroup: '/aws/bedrock-agentcore/runtime',
    })
  })

  it('writes an EMF evaluation event with the current sequence token', async () => {
    process.env.OTEL_RESOURCE_ATTRIBUTES = 'service.name=checkout-agent'
    process.env.EVALUATION_RESULTS_LOG_GROUP = 'results'
    const client = {
      createLogGroup: vi.fn().mockRejectedValue(
        Object.assign(new Error('exists'), {
          name: 'ResourceAlreadyExistsException',
        }),
      ),
      createLogStream: vi.fn().mockResolvedValue({}),
      describeLogStreams: vi.fn().mockResolvedValue({
        logStreams: [{ uploadSequenceToken: 'next-token' }],
      }),
      putLogEvents: vi.fn().mockResolvedValue({}),
    }

    expect(
      await sendEvaluationResultToCloudWatch({
        message: 'gen_ai.evaluation.result',
        logData: {
          'event.name': 'gen_ai.evaluation.result',
          'aws.bedrock_agentcore.online_evaluation_config.arn': 'arn:config/result-set',
        },
        traceId: 'abc123',
        evaluatorName: 'Custom.Equals',
        score: 1,
        configId: 'result-set',
        label: 'YES',
        client,
        now: () => 1_700_000_000_000,
      }),
    ).toBe(true)

    expect(client.putLogEvents).toHaveBeenCalledWith(
      expect.objectContaining({
        logGroupName: '/aws/bedrock-agentcore/evaluations/results/results',
        logStreamName: 'default',
        sequenceToken: 'next-token',
      }),
    )
    const input = client.putLogEvents.mock.calls[0]![0]
    const event = JSON.parse(input.logEvents[0].message)
    expect(event).toMatchObject({
      body: 'gen_ai.evaluation.result',
      traceId: 'abc123',
      onlineEvaluationConfigId: 'result-set',
      label: 'YES',
      'service.name': 'checkout-agent',
      'Custom.Equals': 1,
      _aws: {
        Timestamp: 1_700_000_000_000,
        CloudWatchMetrics: [{ Namespace: 'Bedrock-AgentCore/Evaluations' }],
      },
    })
    expect(event.attributes).toMatchObject({
      otelServiceName: 'checkout-agent',
      otelTraceID: 'abc123',
      'event.name': 'gen_ai.evaluation.result',
    })
  })
})
