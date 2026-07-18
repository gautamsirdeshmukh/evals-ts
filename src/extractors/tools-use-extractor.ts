import type { Agent } from '@strands-agents/sdk'
import { EvaluationLevel, type Session, type ToolLevelInput, isSession } from '../types/trace.js'
import { TraceExtractor } from './trace-extractor.js'

type MessageLike = Record<string, any>

/** Tool usage extracted from an agent message history. */
export interface ExtractedToolUse {
  name: string | undefined
  input: unknown
  tool_result: string | null
  is_error: boolean
}

/** Tool usage extracted from an agent's execution metrics. */
export interface ExtractedToolMetric {
  name: string
  input: unknown
  call_count: number
  success_count: number
  total_time: number
}

/** Tool usage extracted from trace data (Session object). */
export interface ExtractedTraceToolUse {
  name: string | undefined
  input: unknown
  tool_result: unknown
}

/**
 * Extract tool usage information from agent message history.
 *
 * @param agentMessages List of message dictionaries from agent conversation
 * @returns Tool usage information with name, input, and tool_result
 *   `[{name: str, input: dict, tool_result: str}, ...]`
 */
export function extractAgentToolsUsedFromMessages(agentMessages: MessageLike[]): ExtractedToolUse[] {
  const toolsUsed: ExtractedToolUse[] = []
  agentMessages.forEach((message, i) => {
    if (message.role === 'assistant') {
      const messageInfo = message.content
      if (messageInfo) {
        // Collect tool uses from this message. Python's `if cb.get("toolUse")` treats an empty dict
        // `{}` as falsy, so a `{"toolUse": {}}` block is skipped; JS objects are always truthy, so we
        // must additionally reject empty objects to match Python.
        const tools = messageInfo
          .map((cb: any) => cb.toolUse)
          .filter((toolUse: any) => toolUse && (typeof toolUse !== 'object' || Object.keys(toolUse).length > 0))
        if (tools.length === 0) {
          return
        }

        // Build lookup dict of tool results from subsequent user messages
        const toolIdsNeeded = new Set(tools.map((tool: any) => tool.toolUseId))
        const toolResultsById: Record<string, any> = {}
        for (const nextMessage of agentMessages.slice(i + 1)) {
          if (nextMessage.role === 'user') {
            for (const contentBlock of nextMessage.content ?? []) {
              const toolResultDict = contentBlock.toolResult
              if (toolResultDict) {
                const toolId = toolResultDict.toolUseId
                if (toolIdsNeeded.has(toolId) && !(toolId in toolResultsById)) {
                  toolResultsById[toolId] = toolResultDict
                }
              }
            }
          }
          if (Object.keys(toolResultsById).length === toolIdsNeeded.size) {
            break
          }
        }

        for (const tool of tools) {
          const toolName = tool.name
          const toolInput = tool.input
          const toolId = tool.toolUseId
          let toolResult: string | null = null
          let isError = false

          // Find the matching tool result block
          const toolResultDict = toolResultsById[toolId]
          if (toolResultDict) {
            const toolResultContent = toolResultDict.content ?? []
            for (const resultItem of toolResultContent) {
              if (typeof resultItem === 'object' && resultItem !== null && 'text' in resultItem) {
                toolResult = resultItem.text
                break
              }
            }
            isError = toolResultDict.status === 'error'
          }

          toolsUsed.push({ name: toolName, input: toolInput, tool_result: toolResult, is_error: isError })
        }
      }
    }
  })
  return toolsUsed
}

/**
 * Extract tool usage metrics from agent execution result.
 *
 * @param agentResult Agent result object containing metrics
 * @returns Tool metrics with name, input, counts, and timing
 *   ```
 *   [{
 *       name: str,
 *       input: dict,
 *       call_count: int,
 *       success_count: int,
 *       total_time: float
 *   }, ...]
 *   ```
 */
export function extractAgentToolsUsedFromMetrics(agentResult: {
  metrics: {
    tool_metrics: Record<
      string,
      { tool: Record<string, any>; call_count: number; success_count: number; total_time: number }
    >
  }
}): ExtractedToolMetric[] {
  const toolMetrics = agentResult.metrics.tool_metrics
  const toolsUsed: ExtractedToolMetric[] = []
  for (const [toolName, toolInfo] of Object.entries(toolMetrics)) {
    toolsUsed.push({
      name: toolName,
      input: toolInfo.tool.input,
      call_count: toolInfo.call_count,
      success_count: toolInfo.success_count,
      total_time: toolInfo.total_time,
    })
  }
  return toolsUsed
}

/**
 * Extract tool usage information from trace data (Session object).
 * This function uses TraceExtractor to parse the session at TOOL_LEVEL,
 * then transforms the ToolLevelInput objects into the same format as
 * extractAgentToolsUsedFromMessages for consistency.
 *
 * @param session Session object containing trace data
 * @returns Tool usage information with name, input, and tool_result
 *   `[{name: str, input: dict, tool_result: str}, ...]`
 */
export function extractAgentToolsUsedFromTrace(session: Session): ExtractedTraceToolUse[] {
  // Use TraceExtractor to get tool-level inputs
  const extractor = new TraceExtractor(EvaluationLevel.ToolCall)
  const toolInputs = extractor.extract(session) as ToolLevelInput[]

  // Transform to the same format as message-based extraction
  const toolsUsed: ExtractedTraceToolUse[] = []
  for (const toolInput of toolInputs) {
    const toolExecution = toolInput.toolExecutionDetails
    const toolName = toolExecution.toolCall.name
    const toolInputArgs = toolExecution.toolCall.arguments
    const toolResult = toolExecution.toolResult ? toolExecution.toolResult.content : null

    toolsUsed.push({ name: toolName, input: toolInputArgs, tool_result: toolResult })
  }

  return toolsUsed
}

/**
 * Extract tool usage information from either agent messages or trace data.
 * This is a unified interface that automatically detects the input type and uses
 * the appropriate extraction method:
 * - If source is a Session object, uses trace-based extraction
 * - If source is a list, uses message-based extraction
 *
 * @param source Either agentMessages (list) or Session object
 * @returns Tool usage information with name, input, and tool_result
 *   `[{name: str, input: dict, tool_result: str}, ...]`
 * @throws TypeError If source is neither a list nor a Session object
 */
export function extractAgentToolsUsed(source: MessageLike[] | Session): ExtractedToolUse[] | ExtractedTraceToolUse[] {
  if (isSession(source)) {
    return extractAgentToolsUsedFromTrace(source)
  } else if (Array.isArray(source)) {
    return extractAgentToolsUsedFromMessages(source)
  } else {
    throw new TypeError(`source must be either a list (agent messages) or Session object, got ${typeof source}`)
  }
}

/**
 * Extract a dictionary of all tools used in a given agent.
 *
 * @param agent Target agent to extract tool registry from
 * @param isShort Whether to return only the description of the tools or everything. Defaults to True.
 * @returns Tool name and its corresponding description
 *   `{<tool_name>: <tool_description>, ...}`
 */
export function extractToolsDescription(agent: Agent, isShort = true): Record<string, unknown> {
  const description = (
    agent as unknown as { toolRegistry: { getAllToolsConfig(): Record<string, any> } }
  ).toolRegistry.getAllToolsConfig()
  if (isShort) {
    const shortenDescrip: Record<string, unknown> = {}
    for (const [toolName, toolInfo] of Object.entries(description)) {
      shortenDescrip[toolName] = toolInfo.description
    }
    return shortenDescrip
  }

  return description
}
