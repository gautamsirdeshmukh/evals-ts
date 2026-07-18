import type { Model } from '@strands-agents/sdk'
import { z } from 'zod'
import type { EvaluationData, EvaluationOutput } from '../types/evaluation.js'
import { EvaluationLevel, type TraceLevelInput } from '../types/trace.js'
import { Evaluator } from './evaluator.js'
import { getReferenceTemplate, getTemplate } from './prompt-templates/correctness/index.js'

/** Categorical correctness ratings. */
export enum CorrectnessScore {
  PerfectlyCorrect = 'Perfectly Correct',
  PartiallyCorrect = 'Partially Correct',
  Incorrect = 'Incorrect',
}

/** Structured output for correctness evaluation. */
export const CorrectnessRating = z.object({
  reasoning: z.string().describe('Step by step reasoning to derive the final answer, using no more than 250 words'),
  score: z
    .enum(CorrectnessScore)
    .describe("Score should be one of 'Perfectly Correct', 'Partially Correct' or 'Incorrect'"),
})
export type CorrectnessRating = z.infer<typeof CorrectnessRating>

/** Binary correctness ratings for reference-based evaluation. */
export enum CorrectnessReferenceScore {
  Correct = 'CORRECT',
  Incorrect = 'INCORRECT',
}

/** Structured output for reference-based correctness evaluation. */
export const CorrectnessReferenceRating = z.object({
  reasoning: z.string().describe('Explanation of the evaluation focusing on core information accuracy'),
  verdict: z.enum(CorrectnessReferenceScore).describe("Verdict should be one of 'CORRECT' or 'INCORRECT'"),
})
export type CorrectnessReferenceRating = z.infer<typeof CorrectnessReferenceRating>

export interface CorrectnessEvaluatorOptions {
  version?: string
  model?: Model | string | null
  systemPrompt?: string | null
  referenceSystemPrompt?: string | null
  name?: string
}

const SCORE_MAPPING: Record<CorrectnessScore, number> = {
  [CorrectnessScore.PerfectlyCorrect]: 1.0,
  [CorrectnessScore.PartiallyCorrect]: 0.5,
  [CorrectnessScore.Incorrect]: 0.0,
}

const REFERENCE_SCORE_MAPPING: Record<CorrectnessReferenceScore, number> = {
  [CorrectnessReferenceScore.Correct]: 1.0,
  [CorrectnessReferenceScore.Incorrect]: 0.0,
}

/**
 * Evaluates the correctness of the assistant's response.
 *
 * Supports two modes:
 * - **Basic mode**: Evaluates correctness based on the conversation context and the
 *   assistant's response alone. Uses a 3-level scoring rubric
 *   (Perfectly Correct=1.0, Partially Correct=0.5, Incorrect=0.0).
 * - **Reference mode**: When `expectedAssertion` is provided on the evaluation case,
 *   evaluates whether the agent's response is correct by comparing it to the reference.
 *   Uses a binary CORRECT/INCORRECT scoring rubric (CORRECT=1.0, INCORRECT=0.0).
 */
export class CorrectnessEvaluator<Input = unknown, Output = unknown> extends Evaluator<Input, Output> {
  readonly systemPrompt: string
  readonly referenceSystemPrompt: string
  readonly version: string
  readonly model: Model | string | null

  constructor(options: CorrectnessEvaluatorOptions = {}) {
    super({ name: options.name, evaluationLevel: EvaluationLevel.Trace })
    this.systemPrompt =
      options.systemPrompt != null ? options.systemPrompt : getTemplate(options.version ?? 'v0').SYSTEM_PROMPT
    this.referenceSystemPrompt =
      options.referenceSystemPrompt != null
        ? options.referenceSystemPrompt
        : getReferenceTemplate(options.version ?? 'v0').SYSTEM_PROMPT
    this.version = options.version ?? 'v0'
    this.model = options.model ?? null
  }

  /** Check if the evaluation case contains an expectedAssertion for reference-based evaluation. */
  protected hasReference(evaluationCase: EvaluationData<Input, Output>): boolean {
    return Boolean(evaluationCase.expectedAssertion)
  }

  override async evaluate(evaluationCase: EvaluationData<Input, Output>): Promise<EvaluationOutput[]> {
    const parsedInput = this.getLastTurn(evaluationCase)

    if (this.hasReference(evaluationCase)) {
      return this.evaluateWithReference(parsedInput, evaluationCase)
    }

    return this.evaluateBasic(parsedInput)
  }

  /** Evaluate correctness using the basic 3-level prompt. */
  private async evaluateBasic(parsedInput: TraceLevelInput): Promise<EvaluationOutput[]> {
    const prompt = this.formatPrompt(parsedInput)
    const rating = await this.invokeStructured(CorrectnessRating, prompt, {
      model: this.model,
      systemPrompt: this.systemPrompt,
    })
    const normalizedScore = SCORE_MAPPING[rating.score]
    return [
      {
        score: normalizedScore,
        testPass: normalizedScore >= 1.0,
        reason: rating.reasoning,
        label: rating.score,
      },
    ]
  }

  /** Evaluate correctness using reference-based prompt. */
  private async evaluateWithReference(
    parsedInput: TraceLevelInput,
    evaluationCase: EvaluationData<Input, Output>,
  ): Promise<EvaluationOutput[]> {
    const prompt = this.formatReferencePrompt(parsedInput, evaluationCase)
    const rating = await this.invokeStructured(CorrectnessReferenceRating, prompt, {
      model: this.model,
      systemPrompt: this.referenceSystemPrompt,
    })
    const normalizedScore = REFERENCE_SCORE_MAPPING[rating.verdict]
    return [
      {
        score: normalizedScore,
        testPass: normalizedScore >= 1.0,
        reason: rating.reasoning,
        label: rating.verdict,
      },
    ]
  }

  /** Format evaluation prompt for basic correctness evaluation. */
  protected formatPrompt(parsedInput: TraceLevelInput): string {
    const parts: string[] = []
    // Format conversation context
    parts.push(`Context: ${this.formatTraceLevelPrompt(parsedInput)}`)
    // Format the candidate response (the assistant's last response)
    parts.push(`Candidate Response: ${parsedInput.agentResponse.text}`)
    return parts.join('\n\n')
  }

  /** Format evaluation prompt for reference-based correctness evaluation. */
  protected formatReferencePrompt(parsedInput: TraceLevelInput, evaluationCase: EvaluationData<Input, Output>): string {
    // Extract user prompt from the last user message in session history
    const userPrompt = this.extractUserPrompt(parsedInput)
    const parts: string[] = []
    parts.push(`USER QUERY:\n${userPrompt}`)
    parts.push(`AGENT RESPONSE:\n${parsedInput.agentResponse.text}`)
    parts.push(`EXPECTED RESPONSE:\n${evaluationCase.expectedAssertion}`)
    return parts.join('\n\n')
  }

  override toJSON(): Record<string, unknown> {
    return {
      ...super.toJSON(),
      ...this.serializeModel(this.model),
      system_prompt: this.systemPrompt,
      reference_system_prompt: this.referenceSystemPrompt,
      ...(this.version !== 'v0' && { version: this.version }),
    }
  }
}
