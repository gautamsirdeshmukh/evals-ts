import type { Model } from '@strands-agents/sdk'
import { z } from 'zod'
import type { EvaluationData, EvaluationOutput } from '../../types/evaluation.js'
import { EvaluationLevel } from '../../types/trace.js'
import { Evaluator } from '../evaluator.js'
import { getTemplate } from './prompt-templates/recovery-strategy/index.js'

/** Categorical recovery strategy ratings. */
export enum RecoveryStrategyScore {
  Failure = 'Failure',
  Poor = 'Poor',
  Acceptable = 'Acceptable',
  Good = 'Good',
  Excellent = 'Excellent',
}

/** Structured output for recovery strategy evaluation. */
export const RecoveryStrategyRating = z.object({
  reasoning: z.string().describe('Step by step reasoning to derive the final score'),
  score: z.enum(RecoveryStrategyScore).describe('Categorical recovery strategy rating'),
})
export type RecoveryStrategyRating = z.infer<typeof RecoveryStrategyRating>

export interface RecoveryStrategyEvaluatorOptions {
  version?: string
  model?: Model | string | null
  systemPrompt?: string | null
  name?: string
}

const SCORE_MAPPING: Record<RecoveryStrategyScore, number> = {
  [RecoveryStrategyScore.Failure]: 0.0,
  [RecoveryStrategyScore.Poor]: 0.25,
  [RecoveryStrategyScore.Acceptable]: 0.5,
  [RecoveryStrategyScore.Good]: 0.75,
  [RecoveryStrategyScore.Excellent]: 1.0,
}

/** Evaluates appropriateness of agent's recovery strategy when handling failures. */
export class RecoveryStrategyEvaluator<Input = unknown, Output = unknown> extends Evaluator<Input, Output> {
  readonly version: string
  readonly systemPrompt: string
  readonly model: Model | string | null
  readonly scoreMapping = SCORE_MAPPING

  constructor(options: RecoveryStrategyEvaluatorOptions = {}) {
    super({ name: options.name, evaluationLevel: EvaluationLevel.Trace })
    this.version = options.version ?? 'v0'
    const defaultPrompt = getTemplate(this.version).SYSTEM_PROMPT
    this.systemPrompt = options.systemPrompt != null ? options.systemPrompt : defaultPrompt
    this.model = options.model ?? null
  }

  private buildOutput(rating: RecoveryStrategyRating): EvaluationOutput[] {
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

  override async evaluate(evaluationCase: EvaluationData<Input, Output>): Promise<EvaluationOutput[]> {
    const parsedInput = this.getLastTurn(evaluationCase)
    const prompt = this.formatTraceLevelPrompt(parsedInput)
    const rating = await this.invokeStructured(RecoveryStrategyRating, prompt, {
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
