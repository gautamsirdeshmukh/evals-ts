import type { Model } from '@strands-agents/sdk'
import { z } from 'zod'
import type { EvaluationData, EvaluationOutput } from '../types/evaluation.js'
import { EvaluationLevel } from '../types/trace.js'
import { Evaluator } from './evaluator.js'
import { getTemplate } from './prompt-templates/conciseness/index.js'

/** Categorical conciseness ratings. */
export enum ConcisenessScore {
  NotConcise = 'Not Concise',
  PartiallyConcise = 'Partially Concise',
  PerfectlyConcise = 'Perfectly Concise',
}

/** Structured output for conciseness evaluation. */
export const ConcisenessRating = z.object({
  reasoning: z.string().describe('Step by step reasoning to derive the final score'),
  score: z.enum(ConcisenessScore).describe('Categorical conciseness rating'),
})
export type ConcisenessRating = z.infer<typeof ConcisenessRating>

export interface ConcisenessEvaluatorOptions {
  version?: string
  model?: Model | string | null
  systemPrompt?: string | null
  includeInputs?: boolean
  name?: string
}

const SCORE_MAPPING: Record<ConcisenessScore, number> = {
  [ConcisenessScore.NotConcise]: 0.0,
  [ConcisenessScore.PartiallyConcise]: 0.5,
  [ConcisenessScore.PerfectlyConcise]: 1.0,
}

/** Evaluates how concise the assistant's response is. */
export class ConcisenessEvaluator<Input = unknown, Output = unknown> extends Evaluator<Input, Output> {
  readonly systemPrompt: string
  readonly version: string
  readonly model: Model | string | null
  readonly includeInputs: boolean
  readonly scoreMapping = SCORE_MAPPING

  constructor(options: ConcisenessEvaluatorOptions = {}) {
    super({ name: options.name, evaluationLevel: EvaluationLevel.Trace })
    this.systemPrompt = options.systemPrompt || getTemplate(options.version ?? 'v0').SYSTEM_PROMPT
    this.version = options.version ?? 'v0'
    this.model = options.model ?? null
    this.includeInputs = options.includeInputs ?? true
  }

  override async evaluate(evaluationCase: EvaluationData<Input, Output>): Promise<EvaluationOutput[]> {
    const parsedInput = this.getLastTurn(evaluationCase)
    const prompt = this.formatTraceLevelPrompt(parsedInput)
    const rating = await this.invokeStructured(ConcisenessRating, prompt, {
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
