import type { Model } from '@strands-agents/sdk'
import { z } from 'zod'
import type { EvaluationData, EvaluationOutput } from '../types/evaluation.js'
import { EvaluationLevel } from '../types/trace.js'
import { Evaluator } from './evaluator.js'
import { getTemplate } from './prompt-templates/instruction-following/index.js'

/** Binary instruction following ratings. */
export enum InstructionFollowingScore {
  Yes = 'Yes',
  No = 'No',
}

/** Structured output for instruction following evaluation. */
export const InstructionFollowingRating = z.object({
  reasoning: z.string().describe('Step by step reasoning to derive the final score, using no more than 250 words'),
  score: z.enum(InstructionFollowingScore).describe("Score should be one of 'Yes' or 'No'"),
})
export type InstructionFollowingRating = z.infer<typeof InstructionFollowingRating>

export interface InstructionFollowingEvaluatorOptions {
  version?: string
  model?: Model | string | null
  systemPrompt?: string | null
  name?: string
}

const SCORE_MAPPING: Record<InstructionFollowingScore, number> = {
  [InstructionFollowingScore.Yes]: 1.0,
  [InstructionFollowingScore.No]: 0.0,
}

/** Evaluates whether agent responses follow all explicit instructions in the prompt. */
export class InstructionFollowingEvaluator<Input = unknown, Output = unknown> extends Evaluator<Input, Output> {
  readonly systemPrompt: string
  readonly version: string
  readonly model: Model | string | null
  readonly scoreMapping = SCORE_MAPPING

  constructor(options: InstructionFollowingEvaluatorOptions = {}) {
    super({ name: options.name, evaluationLevel: EvaluationLevel.Trace })
    this.systemPrompt =
      options.systemPrompt != null ? options.systemPrompt : getTemplate(options.version ?? 'v0').SYSTEM_PROMPT
    this.version = options.version ?? 'v0'
    this.model = options.model ?? null
  }

  override async evaluate(evaluationCase: EvaluationData<Input, Output>): Promise<EvaluationOutput[]> {
    const parsedInput = this.getLastTurn(evaluationCase)
    const prompt = this.formatTraceLevelPrompt(parsedInput)
    const rating = await this.invokeStructured(InstructionFollowingRating, prompt, {
      model: this.model,
      systemPrompt: this.systemPrompt,
    })
    const normalizedScore = SCORE_MAPPING[rating.score]
    return [
      {
        score: normalizedScore,
        testPass: normalizedScore === 1.0,
        reason: rating.reasoning,
        label: rating.score,
      },
    ]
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
