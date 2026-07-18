import type { Model } from '@strands-agents/sdk'
import { z } from 'zod'
import type { EvaluationData, EvaluationOutput } from '../types/evaluation.js'
import { EvaluationLevel, type ToolLevelInput } from '../types/trace.js'
import { Evaluator } from './evaluator.js'
import { getTemplate } from './prompt-templates/tool-selection-accuracy/index.js'

/** Binary tool selection accuracy ratings. */
export enum ToolSelectionScore {
  Yes = 'Yes',
  No = 'No',
}

/** Structured output for tool selection accuracy evaluation. */
export const ToolSelectionRating = z.object({
  reasoning: z.string().describe('Step by step reasoning to derive the final score'),
  score: z.enum(ToolSelectionScore).describe("Score should be one of 'Yes' or 'No'"),
})
export type ToolSelectionRating = z.infer<typeof ToolSelectionRating>

export interface ToolSelectionAccuracyEvaluatorOptions {
  version?: string
  model?: Model | string | null
  systemPrompt?: string | null
  name?: string
}

const SCORE_MAPPING: Record<ToolSelectionScore, number> = {
  [ToolSelectionScore.Yes]: 1.0,
  [ToolSelectionScore.No]: 0.0,
}

/** Evaluates whether tool calls are justified at specific points in the conversation. */
export class ToolSelectionAccuracyEvaluator<Input = unknown, Output = unknown> extends Evaluator<Input, Output> {
  readonly systemPrompt: string
  readonly version: string
  readonly model: Model | string | null
  readonly scoreMapping = SCORE_MAPPING

  constructor(options: ToolSelectionAccuracyEvaluatorOptions = {}) {
    super({ name: options.name, evaluationLevel: EvaluationLevel.ToolCall })
    this.systemPrompt =
      options.systemPrompt != null ? options.systemPrompt : getTemplate(options.version ?? 'v0').SYSTEM_PROMPT
    this.version = options.version ?? 'v0'
    this.model = options.model ?? null
  }

  override async evaluate(evaluationCase: EvaluationData<Input, Output>): Promise<EvaluationOutput[]> {
    const toolInputs = this.parseTrajectory(evaluationCase) as ToolLevelInput[]
    const results: EvaluationOutput[] = []
    for (const toolInput of toolInputs) {
      const prompt = this.formatToolLevelPrompt(toolInput)
      const rating = await this.invokeStructured(ToolSelectionRating, prompt, {
        model: this.model,
        systemPrompt: this.systemPrompt,
      })
      const normalizedScore = SCORE_MAPPING[rating.score]
      results.push({
        score: normalizedScore,
        testPass: normalizedScore === 1.0,
        reason: rating.reasoning,
        label: rating.score,
      })
    }
    return results
  }

  override toJSON(): Record<string, unknown> {
    return {
      ...super.toJSON(),
      ...this.serializeModel(this.model),
      system_prompt: this.systemPrompt,
      ...(this.version !== 'v0' && { version: this.version }),
    }
  }
}
