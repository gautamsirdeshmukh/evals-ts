import { Agent, type AgentConfig, type ContentBlock, type Model, type ToolList } from '@strands-agents/sdk'
import type { z } from 'zod'
import { TraceExtractor } from '../extractors/trace-extractor.js'
import type { EvaluationData, EvaluationOutput } from '../types/evaluation.js'
import {
  ContentType,
  type EvaluationLevel,
  type HistoryEntry,
  type SessionLevelInput,
  type TextContent,
  type ToolConfig,
  type ToolLevelInput,
  type TraceLevelInput,
  isSession,
} from '../types/trace.js'

export const DEFAULT_BEDROCK_MODEL_ID = 'global.anthropic.claude-sonnet-4-6'

export interface EvaluatorOptions {
  name?: string | undefined
  traceExtractor?: TraceExtractor | undefined
}

export type Aggregator = (outputs: EvaluationOutput[]) => {
  score: number
  testPass: boolean
  reason: string
}

export class Evaluator<Input = unknown, Output = unknown> {
  readonly name: string | undefined
  readonly evaluationLevel: EvaluationLevel | undefined
  readonly traceExtractor: TraceExtractor | undefined
  aggregator: Aggregator = Evaluator.defaultAggregator

  constructor(options: EvaluatorOptions & { evaluationLevel?: EvaluationLevel } = {}) {
    this.name = options.name
    this.evaluationLevel = options.evaluationLevel
    this.traceExtractor =
      options.traceExtractor ?? (this.evaluationLevel ? new TraceExtractor(this.evaluationLevel) : undefined)
  }

  evaluate(_evaluationCase: EvaluationData<Input, Output>): EvaluationOutput[] | Promise<EvaluationOutput[]> {
    throw new Error('This method must be implemented by subclasses')
  }

  async evaluateAsync(evaluationCase: EvaluationData<Input, Output>): Promise<EvaluationOutput[]> {
    return this.evaluate(evaluationCase)
  }

  static defaultAggregator(outputs: EvaluationOutput[]): ReturnType<Aggregator> {
    if (outputs.length === 0) return { score: 0, testPass: false, reason: 'No evaluation outputs produced' }
    return {
      score: outputs.reduce((sum, output) => sum + output.score, 0) / outputs.length,
      testPass: outputs.every((output) => output.testPass),
      reason: outputs
        .map((output) => output.reason)
        .filter(Boolean)
        .join(' | '),
    }
  }

  getTypeName(): string {
    return this.constructor.name
  }

  getName(): string {
    return this.name ?? this.getTypeName()
  }

  toJSON(): Record<string, unknown> {
    return { evaluator_type: this.getTypeName(), ...(this.name && { name: this.name }) }
  }

  protected getModelId(model: Model | string | null | undefined): string {
    if (typeof model === 'string') return model
    if (model) return model.modelId ?? ''
    return DEFAULT_BEDROCK_MODEL_ID
  }

  protected serializeModel(model: Model | string | null | undefined): Record<string, string> {
    return typeof model === 'string' ? { model } : { model_id: this.getModelId(model) }
  }

  protected parseTrajectory(evaluationCase: EvaluationData<Input, Output>): unknown {
    if (!this.traceExtractor) {
      throw new TypeError('No trace extractor configured. Set evaluationLevel or provide traceExtractor.')
    }
    if (!isSession(evaluationCase.actualTrajectory)) {
      throw new TypeError('Trace parsing requires actualTrajectory to be a Session object')
    }
    return this.traceExtractor.extract(evaluationCase.actualTrajectory)
  }

  protected getLastTurn(evaluationCase: EvaluationData<Input, Output>): TraceLevelInput {
    const inputs = this.parseTrajectory(evaluationCase) as TraceLevelInput[]
    const last = inputs.at(-1)
    if (!last) {
      throw new TypeError(
        'No turn-level inputs could be parsed from the trajectory. Ensure actualTrajectory is a Session with at least one AgentInvocationSpan.',
      )
    }
    return last
  }

  protected extractUserPrompt(input: TraceLevelInput): string {
    const last = input.sessionHistory.at(-1)
    if (!last || Array.isArray(last)) return ''
    return this.extractTextContent(last)
  }

  /**
   * Check if a message object has accessible text content.
   *
   * @param message Message object to check (UserMessage or AssistantMessage)
   * @returns True if message has content with at least one TextContent block.
   *   Note: TextContent may not be at index 0 due to tool calls or other content types.
   */
  protected hasTextContent(message: Exclude<HistoryEntry, unknown[]>): boolean {
    if (!message.content || message.content.length === 0) return false
    // Check if ANY content block is TextContent, not just the first
    return message.content.some((block) => block.contentType === ContentType.Text)
  }

  /**
   * Extract and concatenate text from all TextContent blocks in a message.
   *
   * @param message Message object containing content blocks
   * @returns Concatenated text from all TextContent blocks, or empty string if none found.
   *   Multiple text blocks are joined with a space.
   *   Note: Iterates through all content blocks since TextContent may not be first.
   */
  protected extractTextContent(message: Exclude<HistoryEntry, unknown[]>): string {
    return message.content
      .filter((block): block is TextContent => block.contentType === ContentType.Text)
      .map((block) => block.text)
      .join(' ')
  }

  protected formatTools(tools: ToolConfig[]): string {
    return tools
      .map((tool) => {
        const properties = (tool.parameters?.properties ?? {}) as Record<string, Record<string, unknown>>
        const required = new Set((tool.parameters?.required ?? []) as string[])
        const parameters = Object.entries(properties)
          .map(
            ([name, info]) =>
              `    - ${name} (${String(info.type ?? 'any')}${required.has(name) ? ' (required)' : ''}): ${String(info.description ?? '')}`,
          )
          .join('\n')
        return `- ${tool.name}: ${tool.description ?? 'No description'}${parameters ? `\n  Parameters:\n${parameters}` : ''}`
      })
      .join('\n')
  }

  protected formatSessionHistory(input: SessionLevelInput): string {
    return input.sessionHistory
      .flatMap((context) => [
        `User: ${context.userPrompt.text}`,
        ...(context.toolExecutionHistory ?? []).flatMap((execution) => [
          `Action: ${execution.toolCall.name}(${JSON.stringify(execution.toolCall.arguments)})`,
          `Tool: ${execution.toolResult.content}`,
        ]),
        `Assistant: ${context.agentResponse.text}`,
      ])
      .join('\n')
  }

  protected formatToolLevelPrompt(input: ToolLevelInput): string {
    const parts: string[] = []
    if (input.availableTools.length > 0)
      parts.push(`## Available tool-calls\n${this.formatTools(input.availableTools)}`)
    if (input.sessionHistory.length > 0) {
      parts.push(`## Previous conversation history\n${this.formatHistory(input.sessionHistory)}`)
    }
    parts.push(
      `## Target tool-call to evaluate\nTool call: ${input.toolExecutionDetails.toolCall.name}(${JSON.stringify(input.toolExecutionDetails.toolCall.arguments)})`,
    )
    return parts.join('\n\n')
  }

  protected formatTraceLevelPrompt(input: TraceLevelInput): string {
    const parts: string[] = []
    if (input.sessionHistory.length > 0) {
      parts.push(`# Conversation History:\n${this.formatHistory(input.sessionHistory)}`)
    }
    parts.push(`# Assistant's Response:\n${input.agentResponse.text}`)
    return parts.join('\n\n')
  }

  protected async invokeStructured<T extends z.ZodType>(
    schema: T,
    prompt: string | ContentBlock[],
    options: {
      model?: Model | string | null | undefined
      systemPrompt: string
      tools?: ToolList | undefined
    },
  ): Promise<z.output<T>> {
    const config: AgentConfig = {
      systemPrompt: options.systemPrompt,
      printer: false,
      ...(options.model != null && { model: options.model }),
      ...(options.tools && { tools: options.tools }),
    }
    const result = await new Agent(config).invoke(prompt, { structuredOutputSchema: schema })
    if (result.structuredOutput === undefined) throw new TypeError('Judge did not return structured output')
    return schema.parse(result.structuredOutput)
  }

  private formatHistory(history: HistoryEntry[]): string {
    return history
      .flatMap((entry) => {
        if (Array.isArray(entry)) {
          return entry.flatMap((execution) => [
            `Tool call: ${execution.toolCall.name}(${JSON.stringify(execution.toolCall.arguments)})`,
            `Tool result: ${execution.toolResult.content}`,
          ])
        }
        const first = entry.content[0]
        const text = first?.contentType === ContentType.Text ? first.text : ''
        return [`${entry.role[0]?.toUpperCase()}${entry.role.slice(1)}: ${text}`]
      })
      .join('\n')
  }
}
