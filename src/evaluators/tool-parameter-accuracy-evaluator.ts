import type { Model } from '@strands-agents/sdk'
import { z } from 'zod'
import type { EvaluationData, EvaluationOutput } from '../types/evaluation.js'
import { EvaluationLevel, type ToolLevelInput } from '../types/trace.js'
import { Evaluator } from './evaluator.js'
import { getTemplate } from './prompt-templates/tool-parameter-accuracy/index.js'

/** Binary tool parameter accuracy ratings. */
export enum ToolParameterAccuracyScore {
  Yes = 'Yes',
  No = 'No',
}

/** Structured output for tool parameter accuracy evaluation. */
export const ToolParameterAccuracyRating = z.object({
  reasoning: z.string().describe('Step by step reasoning to derive the final score'),
  score: z.enum(ToolParameterAccuracyScore).describe("Score should be one of 'Yes' or 'No'"),
})
export type ToolParameterAccuracyRating = z.infer<typeof ToolParameterAccuracyRating>

export interface ToolParameterAccuracyEvaluatorOptions {
  version?: string
  model?: Model | string | null
  systemPrompt?: string | null
  name?: string
}

const SCORE_MAPPING: Record<ToolParameterAccuracyScore, number> = {
  [ToolParameterAccuracyScore.Yes]: 1.0,
  [ToolParameterAccuracyScore.No]: 0.0,
}

/** Evaluates whether tool call parameters faithfully use information from the preceding context. */
export class ToolParameterAccuracyEvaluator<Input = unknown, Output = unknown> extends Evaluator<Input, Output> {
  readonly systemPrompt: string
  readonly version: string
  readonly model: Model | string | null
  readonly scoreMapping = SCORE_MAPPING

  constructor(options: ToolParameterAccuracyEvaluatorOptions = {}) {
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
      const rating = await this.invokeStructured(ToolParameterAccuracyRating, prompt, {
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
