import type { Model } from '@strands-agents/sdk'
import { z } from 'zod'
import type { EvaluationData, EvaluationOutput } from '../types/evaluation.js'
import { EvaluationLevel } from '../types/trace.js'
import { Evaluator } from './evaluator.js'
import { getTemplate } from './prompt-templates/helpfulness/index.js'

/** Categorical helpfulness ratings. */
export enum HelpfulnessScore {
  NotHelpful = 'Not helpful at all',
  VeryUnhelpful = 'Very unhelpful',
  SomewhatUnhelpful = 'Somewhat unhelpful',
  Neutral = 'Neutral/Mixed',
  SomewhatHelpful = 'Somewhat helpful',
  VeryHelpful = 'Very helpful',
  AboveAndBeyond = 'Above and beyond',
}

/** Structured output for helpfulness evaluation. */
export const HelpfulnessRating = z.object({
  reasoning: z.string().describe('Step by step reasoning to derive the final score'),
  score: z.enum(HelpfulnessScore).describe('Categorical helpfulness rating'),
})
export type HelpfulnessRating = z.infer<typeof HelpfulnessRating>

export interface HelpfulnessEvaluatorOptions {
  version?: string
  model?: Model | string | null
  systemPrompt?: string | null
  includeInputs?: boolean
  name?: string
}

const SCORE_MAPPING: Record<HelpfulnessScore, number> = {
  [HelpfulnessScore.NotHelpful]: 0.0,
  [HelpfulnessScore.VeryUnhelpful]: 0.167,
  [HelpfulnessScore.SomewhatUnhelpful]: 0.333,
  [HelpfulnessScore.Neutral]: 0.5,
  [HelpfulnessScore.SomewhatHelpful]: 0.667,
  [HelpfulnessScore.VeryHelpful]: 0.833,
  [HelpfulnessScore.AboveAndBeyond]: 1.0,
}

/** Evaluates helpfulness of agent responses from the user's perspective. */
export class HelpfulnessEvaluator<Input = unknown, Output = unknown> extends Evaluator<Input, Output> {
  readonly systemPrompt: string
  readonly version: string
  readonly model: Model | string | null
  readonly includeInputs: boolean
  readonly scoreMapping = SCORE_MAPPING

  constructor(options: HelpfulnessEvaluatorOptions = {}) {
    super({ name: options.name, evaluationLevel: EvaluationLevel.Trace })
    this.systemPrompt =
      options.systemPrompt != null ? options.systemPrompt : getTemplate(options.version ?? 'v0').SYSTEM_PROMPT
    this.version = options.version ?? 'v0'
    this.model = options.model ?? null
    this.includeInputs = options.includeInputs ?? true
  }

  override async evaluate(evaluationCase: EvaluationData<Input, Output>): Promise<EvaluationOutput[]> {
    const parsedInput = this.getLastTurn(evaluationCase)
    const prompt = this.formatTraceLevelPrompt(parsedInput)
    const rating = await this.invokeStructured(HelpfulnessRating, prompt, {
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
