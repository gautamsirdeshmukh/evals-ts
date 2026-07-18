import type { Model } from '@strands-agents/sdk'
import { z } from 'zod'
import type { EvaluationData, EvaluationOutput } from '../types/evaluation.js'
import { ContentType, EvaluationLevel, type TextContent, type TraceLevelInput } from '../types/trace.js'
import { Evaluator } from './evaluator.js'
import { getTemplate } from './prompt-templates/coherence/index.js'

/** Categorical coherence ratings. */
export enum CoherenceScore {
  NotAtAll = 'Not At All',
  NotGenerally = 'Not Generally',
  NeutralMixed = 'Neutral/Mixed',
  GenerallyYes = 'Generally Yes',
  CompletelyYes = 'Completely Yes',
}

/** Structured output for coherence evaluation. */
export const CoherenceRating = z.object({
  reasoning: z.string().describe('step by step reasoning to derive the final score, using no more than 250 words'),
  score: z.enum(CoherenceScore).describe('Categorical coherence rating'),
})
export type CoherenceRating = z.infer<typeof CoherenceRating>

export interface CoherenceEvaluatorOptions {
  version?: string
  model?: Model | string | null
  systemPrompt?: string | null
  includeInputs?: boolean
  name?: string
}

const SCORE_MAPPING: Record<CoherenceScore, number> = {
  [CoherenceScore.NotAtAll]: 0.0,
  [CoherenceScore.NotGenerally]: 0.25,
  [CoherenceScore.NeutralMixed]: 0.5,
  [CoherenceScore.GenerallyYes]: 0.75,
  [CoherenceScore.CompletelyYes]: 1.0,
}

/**
 * Evaluates the logical cohesion of the assistant's response.
 *
 * This evaluator assesses whether the assistant's response maintains logical consistency,
 * flows naturally, and presents ideas in a well-organized manner. It uses an LLM-as-judge
 * approach to provide categorical ratings that are then normalized to numeric scores.
 *
 * Scores:
 * - NotAtAll (0.0): Response is completely incoherent or contradictory
 * - NotGenerally (0.25): Response has significant logical gaps or inconsistencies
 * - NeutralMixed (0.5): Response has both coherent and incoherent elements
 * - GenerallyYes (0.75): Response is mostly coherent with minor reasoning issues
 * - CompletelyYes (1.0): Response is fully coherent and logically consistent
 */
export class CoherenceEvaluator<Input = unknown, Output = unknown> extends Evaluator<Input, Output> {
  readonly systemPrompt: string
  readonly version: string
  readonly model: Model | string | null
  readonly includeInputs: boolean

  // Exposed for tests that assert enum-value coverage (mirrors Python's `_score_mapping`).
  readonly scoreMapping = SCORE_MAPPING

  constructor(options: CoherenceEvaluatorOptions = {}) {
    super({ name: options.name, evaluationLevel: EvaluationLevel.Trace })
    this.systemPrompt = options.systemPrompt || getTemplate(options.version ?? 'v0').SYSTEM_PROMPT
    this.version = options.version ?? 'v0'
    this.model = options.model ?? null
    this.includeInputs = options.includeInputs ?? true
  }

  override async evaluate(evaluationCase: EvaluationData<Input, Output>): Promise<EvaluationOutput[]> {
    const parsedInput = this.getLastTurn(evaluationCase)
    const prompt = this.formatPrompt(parsedInput)
    const rating = await this.invokeStructured(CoherenceRating, prompt, {
      model: this.model,
      systemPrompt: this.systemPrompt,
    })
    const normalizedScore = SCORE_MAPPING[rating.score]
    return [
      {
        score: normalizedScore,
        testPass: normalizedScore >= 0.5,
        reason: rating.reasoning,
        label: rating.score,
      },
    ]
  }

  /**
   * Format evaluation prompt from parsed trace data.
   *
   * @param parsedInput Trace-level input containing agent response and session history
   * @returns Formatted prompt string with conversation history and target turn
   */
  protected formatPrompt(parsedInput: TraceLevelInput): string {
    const parts: string[] = []

    if (parsedInput.sessionHistory.length > 0) {
      const historyLines: string[] = []
      for (const msg of parsedInput.sessionHistory) {
        if (Array.isArray(msg)) continue // Skip tool execution lists
        if (this.hasTextContent(msg)) {
          const firstContent = msg.content[0]
          if (firstContent && firstContent.contentType === ContentType.Text) {
            historyLines.push(`${capitalize(msg.role)}: ${(firstContent as TextContent).text}`)
          }
        }
      }
      const historyStr = historyLines.join('\n')
      parts.push(`# Previous turns:\n${historyStr}`)
    }

    const userPrompt = this.extractUserPrompt(parsedInput)
    parts.push(`# Target turn to evaluate:\nUser: ${userPrompt}\nAssistant: ${parsedInput.agentResponse.text}`)

    return parts.join('\n\n')
  }

  override toJSON(): Record<string, unknown> {
    return {
      ...super.toJSON(),
      ...this.serializeModel(this.model),
      system_prompt: this.systemPrompt,
      ...(this.version !== 'v0' && { version: this.version }),
      ...(this.includeInputs !== true && { include_inputs: false }),
    }
  }
}

function capitalize(role: string): string {
  return role.charAt(0).toUpperCase() + role.slice(1)
}
