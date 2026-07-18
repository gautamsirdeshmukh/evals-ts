/** Shared test helpers for building CloudWatch body-format OTEL log records. */

/** Build a body-format OTEL log record dict as found in runtime log groups. */
export function makeLogRecord(
  options: {
    traceId?: string
    spanId?: string
    inputMessages?: Record<string, any>[] | null
    outputMessages?: Record<string, any>[] | null
    sessionId?: string
    timeNano?: number
  } = {},
): Record<string, any> {
  const {
    traceId = 'abc123',
    spanId = 'span-1',
    inputMessages = null,
    outputMessages = null,
    sessionId = 'sess-1',
    timeNano = 1000000000000000000,
  } = options
  return {
    traceId,
    spanId,
    timeUnixNano: timeNano,
    body: {
      input: { messages: inputMessages ?? [] },
      output: { messages: outputMessages ?? [] },
    },
    attributes: { 'session.id': sessionId },
  }
}

/** Build a user input message with double-encoded content. */
export function makeUserMessage(text: string): Record<string, any> {
  return { role: 'user', content: { content: JSON.stringify([{ text }]) } }
}

/** Build an assistant output message with double-encoded text content. */
export function makeAssistantTextMessage(text: string): Record<string, any> {
  return {
    role: 'assistant',
    content: { message: JSON.stringify([{ text }]), finish_reason: 'end_turn' },
  }
}
