import type { Model } from '@strands-agents/sdk'
import { z } from 'zod'
import type { EvaluationData, EvaluationOutput } from '../types/evaluation.js'
import { EvaluationLevel, type SessionLevelInput } from '../types/trace.js'
import { Evaluator } from './evaluator.js'
import { getAssertionTemplate, getTemplate } from './prompt-templates/goal-success-rate/index.js'

/** Binary goal success ratings. */
export enum GoalSuccessScore {
  Yes = 'Yes',
  No = 'No',
}

/** Structured output for goal success evaluation. */
export const GoalSuccessRating = z.object({
  reasoning: z.string().describe('Step by step reasoning to derive the final score'),
  score: z.enum(GoalSuccessScore).describe("Score should be one of 'Yes' or 'No'"),
})
export type GoalSuccessRating = z.infer<typeof GoalSuccessRating>

/** Binary assertion-based goal success ratings. */
export enum GoalSuccessAssertionScore {
  Success = 'SUCCESS',
  Failure = 'FAILURE',
}

/** Structured output for assertion-based goal success evaluation. */
export const GoalSuccessAssertionRating = z.object({
  reasoning: z.string().describe('Brief explanation of the evaluation'),
  verdict: z.enum(GoalSuccessAssertionScore).describe("Verdict should be one of 'SUCCESS' or 'FAILURE'"),
})
export type GoalSuccessAssertionRating = z.infer<typeof GoalSuccessAssertionRating>

export interface GoalSuccessRateEvaluatorOptions {
  version?: string
  model?: Model | string | null
  systemPrompt?: string | null
  assertionSystemPrompt?: string | null
  name?: string
}

const SCORE_MAPPING: Record<GoalSuccessScore, number> = {
  [GoalSuccessScore.Yes]: 1.0,
  [GoalSuccessScore.No]: 0.0,
}

const ASSERTION_SCORE_MAPPING: Record<GoalSuccessAssertionScore, number> = {
  [GoalSuccessAssertionScore.Success]: 1.0,
  [GoalSuccessAssertionScore.Failure]: 0.0,
}

/**
 * Evaluates whether all user goals were successfully achieved in a conversation.
 *
 * Supports two modes:
 * - **Basic mode**: Evaluates goal success based on conversation analysis alone.
 *   The judge LLM infers user goals from the conversation and checks whether they were met.
 *   Uses a Yes/No scoring rubric (Yes=1.0, No=0.0).
 * - **Assertion mode**: When `expectedAssertion` is provided on the evaluation case,
 *   evaluates whether the agent's behavior satisfies the specified success assertions —
 *   human-authored statements describing expected agent actions, responses, or behaviors.
 *   Unlike basic mode, assertion mode judges against explicit criteria defined upfront
 *   rather than inferring goals from the conversation.
 *   Uses a SUCCESS/FAILURE scoring rubric (SUCCESS=1.0, FAILURE=0.0).
 */
export class GoalSuccessRateEvaluator<Input = unknown, Output = unknown> extends Evaluator<Input, Output> {
  readonly systemPrompt: string
  readonly assertionSystemPrompt: string
  readonly version: string
  readonly model: Model | string | null

  constructor(options: GoalSuccessRateEvaluatorOptions = {}) {
    super({ name: options.name, evaluationLevel: EvaluationLevel.Session })
    this.systemPrompt =
      options.systemPrompt != null ? options.systemPrompt : getTemplate(options.version ?? 'v0').SYSTEM_PROMPT
    this.assertionSystemPrompt =
      options.assertionSystemPrompt != null
        ? options.assertionSystemPrompt
        : getAssertionTemplate(options.version ?? 'v0').SYSTEM_PROMPT
    this.version = options.version ?? 'v0'
    this.model = options.model ?? null
  }

  /** Check if the evaluation case contains expectedAssertion for assertion mode. */
  protected hasAssertion(evaluationCase: EvaluationData<Input, Output>): boolean {
    return Boolean(evaluationCase.expectedAssertion)
  }

  override async evaluate(evaluationCase: EvaluationData<Input, Output>): Promise<EvaluationOutput[]> {
    const sessionInput = this.parseTrajectory(evaluationCase) as SessionLevelInput

    if (this.hasAssertion(evaluationCase)) {
      return this.evaluateWithAssertion(sessionInput, evaluationCase)
    }

    return this.evaluateBasic(sessionInput)
  }

  /** Evaluate goal success using the basic prompt (no criteria). */
  private async evaluateBasic(sessionInput: SessionLevelInput): Promise<EvaluationOutput[]> {
    const prompt = this.formatPrompt(sessionInput)
    const rating = await this.invokeStructured(GoalSuccessRating, prompt, {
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

  /** Evaluate goal success using assertion-based prompt. */
  private async evaluateWithAssertion(
    sessionInput: SessionLevelInput,
    evaluationCase: EvaluationData<Input, Output>,
  ): Promise<EvaluationOutput[]> {
    const prompt = this.formatAssertionPrompt(sessionInput, evaluationCase)
    const rating = await this.invokeStructured(GoalSuccessAssertionRating, prompt, {
      model: this.model,
      systemPrompt: this.assertionSystemPrompt,
    })
    const normalizedScore = ASSERTION_SCORE_MAPPING[rating.verdict]
    return [
      {
        score: normalizedScore,
        testPass: normalizedScore >= 1.0,
        reason: rating.reasoning,
        label: rating.verdict,
      },
    ]
  }

  /** Format evaluation prompt from session-level input. */
  protected formatPrompt(sessionInput: SessionLevelInput): string {
    const parts: string[] = []

    if (sessionInput.availableTools?.length) {
      parts.push(`# Available tools\n${this.formatTools(sessionInput.availableTools)}`)
    }

    if (sessionInput.sessionHistory.length > 0) {
      parts.push(`# Conversation record\n${this.formatSessionHistory(sessionInput)}`)
    }

    return parts.join('\n\n')
  }

  /** Format evaluation prompt for assertion-based evaluation. */
  protected formatAssertionPrompt(
    sessionInput: SessionLevelInput,
    evaluationCase: EvaluationData<Input, Output>,
  ): string {
    const assertions = evaluationCase.expectedAssertion || ''
    const parts: string[] = []

    if (sessionInput.sessionHistory.length > 0) {
      parts.push(`CONVERSATION RECORD:\n${this.formatSessionHistory(sessionInput)}`)
    }

    parts.push(`SUCCESS ASSERTIONS:\n${assertions}`)

    return parts.join('\n\n')
  }

  override toJSON(): Record<string, unknown> {
    return {
      ...super.toJSON(),
      ...this.serializeModel(this.model),
      system_prompt: this.systemPrompt,
      assertion_system_prompt: this.assertionSystemPrompt,
      ...(this.version !== 'v0' && { version: this.version }),
    }
  }
}
