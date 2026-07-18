/**
 * `strands-evals fetch` — pull traces from a provider and emit a Session JSON.
 *
 * Each provider is a separate sub-subcommand under `fetch`. CloudWatch is always
 * available; Langfuse and OpenSearch live behind optional extras and are imported
 * lazily so users without those extras can still run the rest of the CLI.
 */

import type { LangfuseProvider } from '../../providers/langfuse-provider.js'
import type { OpenSearchProvider } from '../../providers/opensearch-provider.js'
import { Session, sessionToJSON } from '../../types/trace.js'
import type { TaskOutput } from '../../types/evaluation.js'
import { EXIT_BAD_INPUT, EXIT_OK, InputError, emitError } from '../common.js'
import { writeTextOutput } from '../io.js'
import type { Namespace } from '../main.js'

function positiveInt(value: unknown, fallback: number): number {
  if (value === undefined) return fallback
  const n = Number(value)
  if (!Number.isInteger(n)) throw new InputError(`expected an integer, got '${String(value)}'`)
  return n
}

/**
 * Pull the Session out of a provider TaskOutput and write it as JSON.
 *
 * Output is always JSON — Rich rendering of a Session has no useful shape.
 */
async function emitSession(taskOutput: TaskOutput, sessionId: string, output: string | null): Promise<number> {
  const trajectory = taskOutput.trajectory
  if (!(trajectory instanceof Session)) {
    throw new Error(
      `provider returned no Session for session_id='${sessionId}' (trajectory type: ${typeof trajectory})`,
    )
  }
  await writeTextOutput(`${JSON.stringify(sessionToJSON(trajectory), null, 2)}`, output)
  return EXIT_OK
}

async function runCloudWatch(args: Namespace): Promise<number> {
  const logGroup = (args.log_group as string | undefined) ?? null
  const agentName = (args.agent_name as string | undefined) ?? null
  // Validate client-side and exit 2 rather than letting a ProviderError bubble up as exit 3.
  if ((logGroup === null) === (agentName === null)) {
    emitError('exactly one of --log-group or --agent-name is required')
    return EXIT_BAD_INPUT
  }

  const { CloudWatchProvider } = await import('../../providers/cloudwatch-provider.js')
  const provider = new CloudWatchProvider({
    ...(args.region !== undefined && { region: args.region as string }),
    ...(logGroup !== null && { logGroup }),
    ...(agentName !== null && { agentName }),
    lookbackDays: positiveInt(args.lookback_days, 30),
  })
  return emitSession(
    await provider.getEvaluationData(args.session_id as string),
    args.session_id as string,
    outputArg(args),
  )
}

async function runLangfuse(args: Namespace): Promise<number> {
  let provider: LangfuseProvider
  try {
    // optional extra: langfuse. The SDK is imported lazily inside the provider, so the module
    // import and the constructor are both guarded (scoped tightly so genuine inner errors aren't
    // masked once a session is being fetched).
    const { LangfuseProvider } = await import('../../providers/langfuse-provider.js')
    provider = new LangfuseProvider({
      ...(args.host !== undefined && { host: args.host as string }),
      timeoutMs: positiveInt(args.timeout, 120) * 1_000,
    })
  } catch {
    emitError('langfuse extra not installed; install with `npm install @strands-agents/evals`')
    return EXIT_BAD_INPUT
  }

  return emitSession(
    await provider.getEvaluationData(args.session_id as string),
    args.session_id as string,
    outputArg(args),
  )
}

async function runOpenSearch(args: Namespace): Promise<number> {
  let auth: [string, string] | null = null
  const username = args.username as string | undefined
  const password = args.password as string | undefined
  if (username !== undefined || password !== undefined) {
    if (username === undefined || password === undefined) {
      emitError('--username and --password must be provided together')
      return EXIT_BAD_INPUT
    }
    auth = [username, password]
  }

  let provider: OpenSearchProvider
  try {
    const { OpenSearchProvider } = await import('../../providers/opensearch-provider.js')
    provider = new OpenSearchProvider({
      host: (args.host as string | undefined) ?? 'https://localhost:9200',
      index: (args.index as string | undefined) ?? 'otel-v1-apm-span-*',
      auth,
      verifyCerts: !args.no_verify_certs,
    })
  } catch {
    emitError('opensearch extra not installed; install with `npm install @strands-agents/evals`')
    return EXIT_BAD_INPUT
  }

  return emitSession(
    await provider.getEvaluationData(args.session_id as string),
    args.session_id as string,
    outputArg(args),
  )
}

function outputArg(args: Namespace): string | null {
  return (args.output as string | undefined) ?? null
}

export async function run(args: Namespace): Promise<number> {
  const positional = (args._positional as string[]) ?? []
  const provider = positional[0]
  // argparse requires a provider sub-subcommand.
  if (provider === undefined) {
    throw new InputError('usage: strands-evals fetch (cloudwatch | langfuse | opensearch) --session-id ID')
  }
  if (args.session_id === undefined) {
    throw new InputError('the following arguments are required: --session-id')
  }

  if (provider === 'cloudwatch') {
    return runCloudWatch(args)
  }
  if (provider === 'langfuse') {
    return runLangfuse(args)
  }
  if (provider === 'opensearch') {
    return runOpenSearch(args)
  }
  throw new InputError(
    `argument PROVIDER: invalid choice: '${provider}' (choose from 'cloudwatch', 'langfuse', 'opensearch')`,
  )
}
