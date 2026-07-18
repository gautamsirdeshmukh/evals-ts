import type { Model } from '@strands-agents/sdk'
import { z } from 'zod'
import type { EvaluationData, EvaluationOutput } from '../../types/evaluation.js'
import { EvaluationLevel } from '../../types/trace.js'
import { Evaluator } from '../evaluator.js'
import { getTemplate } from './prompt-templates/partial-completion/index.js'

/** Structured output for partial completion evaluation. */
export const PartialCompletionRating = z.object({
  reasoning: z.string().describe('Step by step reasoning to derive the final score'),
  completionPercentage: z.number().min(0.0).max(1.0).describe('Completion percentage from 0.0 to 1.0'),
})
export type PartialCompletionRating = z.infer<typeof PartialCompletionRating>

export interface PartialCompletionEvaluatorOptions {
  version?: string
  model?: Model | string | null
  systemPrompt?: string | null
  name?: string
}

/** Evaluates what percentage of task objectives were achieved despite failures. */
export class PartialCompletionEvaluator<Input = unknown, Output = unknown> extends Evaluator<Input, Output> {
  readonly version: string
  readonly systemPrompt: string
  readonly model: Model | string | null

  constructor(options: PartialCompletionEvaluatorOptions = {}) {
    super({ name: options.name, evaluationLevel: EvaluationLevel.Trace })
    this.version = options.version ?? 'v0'
    const defaultPrompt = getTemplate(this.version).SYSTEM_PROMPT
    this.systemPrompt = options.systemPrompt != null ? options.systemPrompt : defaultPrompt
    this.model = options.model ?? null
  }

  private buildOutput(rating: PartialCompletionRating): EvaluationOutput[] {
    return [
      {
        score: rating.completionPercentage,
        testPass: rating.completionPercentage >= 0.5,
        reason: rating.reasoning,
        label: rating.completionPercentage.toFixed(2),
      },
    ]
  }

  override async evaluate(evaluationCase: EvaluationData<Input, Output>): Promise<EvaluationOutput[]> {
    const parsedInput = this.getLastTurn(evaluationCase)
    const prompt = this.formatTraceLevelPrompt(parsedInput)
    const rating = await this.invokeStructured(PartialCompletionRating, prompt, {
      model: this.model,
      systemPrompt: this.systemPrompt,
    })
    return this.buildOutput(rating)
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
