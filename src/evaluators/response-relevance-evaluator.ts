import type { Model } from '@strands-agents/sdk'
import { z } from 'zod'
import type { EvaluationData, EvaluationOutput } from '../types/evaluation.js'
import { EvaluationLevel } from '../types/trace.js'
import { Evaluator } from './evaluator.js'
import { getTemplate } from './prompt-templates/response-relevance/index.js'

/** Categorical response relevance ratings. */
export enum ResponseRelevanceScore {
  NotAtAll = 'Not At All',
  NotGenerally = 'Not Generally',
  NeutralMixed = 'Neutral/Mixed',
  GenerallyYes = 'Generally Yes',
  CompletelyYes = 'Completely Yes',
}

/** Structured output for response relevance evaluation. */
export const ResponseRelevanceRating = z.object({
  reasoning: z.string().describe('Step by step reasoning to derive the final score'),
  score: z.enum(ResponseRelevanceScore).describe('Categorical response relevance rating'),
})
export type ResponseRelevanceRating = z.infer<typeof ResponseRelevanceRating>

export interface ResponseRelevanceEvaluatorOptions {
  version?: string
  model?: Model | string | null
  systemPrompt?: string | null
  includeInputs?: boolean
  name?: string
}

const SCORE_MAPPING: Record<ResponseRelevanceScore, number> = {
  [ResponseRelevanceScore.NotAtAll]: 0.0,
  [ResponseRelevanceScore.NotGenerally]: 0.25,
  [ResponseRelevanceScore.NeutralMixed]: 0.5,
  [ResponseRelevanceScore.GenerallyYes]: 0.75,
  [ResponseRelevanceScore.CompletelyYes]: 1.0,
}

/** Evaluates the relevance of agent responses to user questions. */
export class ResponseRelevanceEvaluator<Input = unknown, Output = unknown> extends Evaluator<Input, Output> {
  readonly systemPrompt: string
  readonly version: string
  readonly model: Model | string | null
  readonly includeInputs: boolean
  readonly scoreMapping = SCORE_MAPPING

  constructor(options: ResponseRelevanceEvaluatorOptions = {}) {
    super({ name: options.name, evaluationLevel: EvaluationLevel.Trace })
    this.systemPrompt = options.systemPrompt || getTemplate(options.version ?? 'v0').SYSTEM_PROMPT
    this.version = options.version ?? 'v0'
    this.model = options.model ?? null
    this.includeInputs = options.includeInputs ?? true
  }

  override async evaluate(evaluationCase: EvaluationData<Input, Output>): Promise<EvaluationOutput[]> {
    const parsedInput = this.getLastTurn(evaluationCase)
    const prompt = this.formatTraceLevelPrompt(parsedInput)
    const rating = await this.invokeStructured(ResponseRelevanceRating, prompt, {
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
