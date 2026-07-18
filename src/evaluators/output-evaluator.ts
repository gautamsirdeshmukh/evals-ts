import type { ContentBlock, Model } from '@strands-agents/sdk'
import { z } from 'zod'
import type { EvaluationData, EvaluationOutput } from '../types/evaluation.js'
import { Evaluator } from './evaluator.js'
import { composeTestPrompt } from './prompt-templates/case-prompt-template.js'
import { judgeOutputTemplate as SYSTEM_PROMPT } from './prompt-templates/prompt-templates.js'
import type { ContentBlockDict } from './prompt-templates/multimodal-case-prompt-template.js'

/** Zod schema mirroring the `EvaluationOutput` structured-output model for LLM judges. */
export const evaluationOutputSchema = z.object({
  score: z.number(),
  testPass: z.boolean(),
  reason: z.string().nullable().optional(),
  label: z.string().nullable().optional(),
})

export interface OutputEvaluatorOptions {
  rubric: string
  model?: Model | string | null
  systemPrompt?: string
  includeInputs?: boolean
  usesEnvironmentState?: boolean
  name?: string
}

/**
 * An evaluator that is LLM-based.
 *
 * @property rubric The user-specified criteria for evaluating a collection of test cases.
 * @property model A string representing the model-id for Bedrock to use, or a Model instance.
 *   Defaults to the default Bedrock model if null.
 * @property systemPrompt System prompt to guide model behavior.
 *   If not provided, the evaluator will use the default template.
 * @property includeInputs Whether to include inputs to the task in the evaluation or not.
 */
export class OutputEvaluator<Input = unknown, Output = unknown> extends Evaluator<Input, Output> {
  readonly rubric: string
  readonly model: Model | string | null
  readonly includeInputs: boolean
  readonly systemPrompt: string
  readonly usesEnvironmentState: boolean

  constructor(options: OutputEvaluatorOptions) {
    super({ name: options.name })
    this.rubric = options.rubric
    this.model = options.model ?? null
    this.includeInputs = options.includeInputs ?? true
    this.systemPrompt = options.systemPrompt ?? SYSTEM_PROMPT
    this.usesEnvironmentState = options.usesEnvironmentState ?? false
  }

  /**
   * Build the evaluation prompt for a test case.
   *
   * Override in subclasses to customize prompt construction (e.g., for multimodal inputs).
   *
   * @param evaluationCase The test case with all of the necessary context to be evaluated.
   * @returns Either a text prompt string or a list of content blocks.
   */
  protected buildPrompt(
    evaluationCase: EvaluationData<Input, Output>,
  ): string | ContentBlock[] | ContentBlockDict[] | Promise<string | ContentBlock[] | ContentBlockDict[]> {
    return composeTestPrompt(evaluationCase, this.rubric, this.includeInputs, false, null, this.usesEnvironmentState)
  }

  /**
   * Evaluate the performance of the task on the given test case.
   *
   * @param evaluationCase The test case with all of the necessary context to be evaluated.
   * @returns The results of the evaluation as EvaluationOutput.
   */
  override async evaluate(evaluationCase: EvaluationData<Input, Output>): Promise<EvaluationOutput[]> {
    const evaluationPrompt = await this.buildPrompt(evaluationCase)
    const output = await this.invokeStructured(evaluationOutputSchema, evaluationPrompt as string | ContentBlock[], {
      model: this.model,
      systemPrompt: this.systemPrompt,
    })
    return [output]
  }

  override toJSON(): Record<string, unknown> {
    return {
      ...super.toJSON(),
      rubric: this.rubric,
      ...this.serializeModel(this.model),
      ...(this.systemPrompt !== SYSTEM_PROMPT && { system_prompt: this.systemPrompt }),
      ...(this.includeInputs !== true && { include_inputs: this.includeInputs }),
      ...(this.usesEnvironmentState && { uses_environment_state: true }),
    }
  }
}
