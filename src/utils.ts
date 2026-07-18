import { ModelThrottledError } from '@strands-agents/sdk'

export const THROTTLING_ERROR_CODES = new Set([
  'ThrottlingException',
  'TooManyRequestsException',
  'RequestLimitExceeded',
  'ServiceUnavailable',
  'ProvisionedThroughputExceededException',
])

/**
 * Exception raised by the event loop.
 *
 * The Strands Python SDK exposes `EventLoopException` from `strands.types.exceptions`, and
 * `is_throttling_error` treats it as a throttling error. The TypeScript SDK does not re-export an
 * equivalent, so this package mirrors the Python type here to preserve identical behavior.
 */
export class EventLoopError extends Error {
  /** The original exception that was raised. */
  readonly originalException: Error
  /** The state of the request at the time of the exception. */
  readonly requestState: Record<string, unknown>

  constructor(originalException: Error, requestState: Record<string, unknown> | null = null) {
    super(originalException.message)
    this.name = 'EventLoopError'
    this.originalException = originalException
    this.requestState = requestState ?? {}
  }
}

/**
 * Check if an exception is a throttling/rate limiting error.
 *
 * @param error The exception to check
 * @returns True if the exception indicates throttling, False otherwise
 */
export function isThrottlingError(error: unknown): boolean {
  // Check for Strands-specific throttling exceptions
  if (error instanceof ModelThrottledError || error instanceof EventLoopError) return true
  if (!(error instanceof Error)) return false
  const candidate = error as Error & { code?: string; $metadata?: { httpStatusCode?: number } }
  // Check for a botocore ThrottlingException (dynamically generated) and for a client error whose
  // error code is one of the throttling error codes. The AWS SDK for JavaScript surfaces the service
  // error code as `error.name` (and, on some clients, `error.code`), analogous to
  // botocore's ClientError response["Error"]["Code"].
  return (
    THROTTLING_ERROR_CODES.has(candidate.name) ||
    (candidate.code !== undefined && THROTTLING_ERROR_CODES.has(candidate.code)) ||
    candidate.$metadata?.httpStatusCode === 429
  )
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

export async function withThrottlingRetry<T>(
  operation: () => T | Promise<T>,
  options: { attempts?: number; initialDelayMs?: number; maximumDelayMs?: number } = {},
): Promise<T> {
  const attempts = options.attempts ?? 6
  const initialDelayMs = options.initialDelayMs ?? 4_000
  const maximumDelayMs = options.maximumDelayMs ?? 240_000
  let lastError: unknown
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await operation()
    } catch (error) {
      lastError = error
      if (!isThrottlingError(error) || attempt === attempts - 1) throw error
      await sleep(Math.min(initialDelayMs * 2 ** attempt, maximumDelayMs))
    }
  }
  throw lastError
}

export function serialize(value: unknown): string {
  return JSON.stringify(value, (_key, item) => {
    if (typeof item === 'bigint') return item.toString()
    if (item instanceof Error) return { name: item.name, message: item.message }
    return item
  })
}
