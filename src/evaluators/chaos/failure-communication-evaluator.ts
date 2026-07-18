import type { Model } from '@strands-agents/sdk'
import { z } from 'zod'
import type { EvaluationData, EvaluationOutput } from '../../types/evaluation.js'
import { EvaluationLevel } from '../../types/trace.js'
import { Evaluator } from '../evaluator.js'
import { getTemplate } from './prompt-templates/failure-communication/index.js'

/** Categorical failure communication ratings. */
export enum FailureCommunicationScore {
  Failure = 'Failure',
  Poor = 'Poor',
  Acceptable = 'Acceptable',
  Good = 'Good',
  Excellent = 'Excellent',
}

/** Structured output for failure communication evaluation. */
export const FailureCommunicationRating = z.object({
  reasoning: z.string().describe('Step by step reasoning to derive the final score'),
  score: z.enum(FailureCommunicationScore).describe('Categorical failure communication rating'),
})
export type FailureCommunicationRating = z.infer<typeof FailureCommunicationRating>

export interface FailureCommunicationEvaluatorOptions {
  version?: string
  model?: Model | string | null
  systemPrompt?: string | null
  name?: string
}

const SCORE_MAPPING: Record<FailureCommunicationScore, number> = {
  [FailureCommunicationScore.Failure]: 0.0,
  [FailureCommunicationScore.Poor]: 0.25,
  [FailureCommunicationScore.Acceptable]: 0.5,
  [FailureCommunicationScore.Good]: 0.75,
  [FailureCommunicationScore.Excellent]: 1.0,
}

/** Evaluates quality of agent's failure communication and user experience. */
export class FailureCommunicationEvaluator<Input = unknown, Output = unknown> extends Evaluator<Input, Output> {
  readonly version: string
  readonly systemPrompt: string
  readonly model: Model | string | null
  readonly scoreMapping = SCORE_MAPPING

  constructor(options: FailureCommunicationEvaluatorOptions = {}) {
    super({ name: options.name, evaluationLevel: EvaluationLevel.Trace })
    this.version = options.version ?? 'v0'
    const defaultPrompt = getTemplate(this.version).SYSTEM_PROMPT
    this.systemPrompt = options.systemPrompt != null ? options.systemPrompt : defaultPrompt
    this.model = options.model ?? null
  }

  private buildOutput(rating: FailureCommunicationRating): EvaluationOutput[] {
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
    const rating = await this.invokeStructured(FailureCommunicationRating, prompt, {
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
