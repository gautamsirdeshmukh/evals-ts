import type { Model } from '@strands-agents/sdk'
import { z } from 'zod'
import type { EvaluationData, EvaluationOutput } from '../types/evaluation.js'
import { EvaluationLevel } from '../types/trace.js'
import { Evaluator } from './evaluator.js'
import { getTemplate } from './prompt-templates/faithfulness/index.js'

/** Categorical faithfulness ratings. */
export enum FaithfulnessScore {
  NotAtAll = 'Not At All',
  NotGenerally = 'Not Generally',
  Neutral = 'Neutral/Mixed',
  GenerallyYes = 'Generally Yes',
  CompletelyYes = 'Completely Yes',
}

/** Structured output for faithfulness evaluation. */
export const FaithfulnessRating = z.object({
  reasoning: z.string().describe('Step by step reasoning to derive the final score'),
  score: z.enum(FaithfulnessScore).describe('Categorical faithfulness rating'),
})
export type FaithfulnessRating = z.infer<typeof FaithfulnessRating>

export interface FaithfulnessEvaluatorOptions {
  version?: string
  model?: Model | string | null
  systemPrompt?: string | null
  name?: string
}

const SCORE_MAPPING: Record<FaithfulnessScore, number> = {
  [FaithfulnessScore.NotAtAll]: 0.0,
  [FaithfulnessScore.NotGenerally]: 0.25,
  [FaithfulnessScore.Neutral]: 0.5,
  [FaithfulnessScore.GenerallyYes]: 0.75,
  [FaithfulnessScore.CompletelyYes]: 1.0,
}

/** Evaluates faithfulness of agent responses against conversation history. */
export class FaithfulnessEvaluator<Input = unknown, Output = unknown> extends Evaluator<Input, Output> {
  readonly systemPrompt: string
  readonly version: string
  readonly model: Model | string | null
  readonly scoreMapping = SCORE_MAPPING

  constructor(options: FaithfulnessEvaluatorOptions = {}) {
    super({ name: options.name, evaluationLevel: EvaluationLevel.Trace })
    this.systemPrompt =
      options.systemPrompt != null ? options.systemPrompt : getTemplate(options.version ?? 'v0').SYSTEM_PROMPT
    this.version = options.version ?? 'v0'
    this.model = options.model ?? null
  }

  override async evaluate(evaluationCase: EvaluationData<Input, Output>): Promise<EvaluationOutput[]> {
    const parsedInput = this.getLastTurn(evaluationCase)
    const prompt = this.formatTraceLevelPrompt(parsedInput)
    const rating = await this.invokeStructured(FaithfulnessRating, prompt, {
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
    }
  }
}
