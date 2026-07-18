/** Multimodal output evaluator using MLLM-as-a-Judge. */

import type { ContentBlock, Model } from '@strands-agents/sdk'
import type { EvaluationData } from '../types/evaluation.js'
import { OutputEvaluator } from './output-evaluator.js'
import {
  type ContentBlockDict,
  composeMultimodalTestPrompt,
} from './prompt-templates/multimodal-case-prompt-template.js'
import { MLLM_JUDGE_SYSTEM_PROMPT } from './prompt-templates/multimodal-judge-system-prompt.js'

export interface MultimodalOutputEvaluatorOptions {
  rubric: string
  model?: Model | string | null
  includeInputs?: boolean
  systemPrompt?: string | null
  referenceSuffix?: string | null
  usesEnvironmentState?: boolean
  name?: string
}

/**
 * MLLM-as-a-Judge evaluator for multimodal tasks.
 *
 * Extends OutputEvaluator to handle multimodal inputs containing media (images,
 * documents, etc.) and text. Dispatch between MLLM-as-a-Judge (content blocks)
 * and LLM-as-a-Judge (text-only) is driven entirely by the input data: media is
 * included when the case carries it, and omitted when it doesn't.
 *
 * When `expectedOutput` is provided in the evaluation case, a reference comparison
 * suffix is automatically appended to the rubric to enable reference-based evaluation.
 *
 * @property rubric Evaluation criteria (e.g., correctness, faithfulness rubric)
 * @property model Model instance or model ID string for the MLLM judge
 * @property includeInputs Whether to include the original instruction in evaluation
 * @property systemPrompt System prompt for the MLLM judge
 * @property referenceSuffix Text appended to rubric when expectedOutput is provided
 */
export class MultimodalOutputEvaluator<Input = unknown, Output = unknown> extends OutputEvaluator<Input, Output> {
  static readonly DEFAULT_REFERENCE_SUFFIX = `

REFERENCE COMPARISON:
- Compare the response against the Oracle reference answer above.
- The reference is the gold standard. Use discrepancies as evidence for your judgment.`

  readonly referenceSuffix: string

  constructor(options: MultimodalOutputEvaluatorOptions) {
    super({
      rubric: options.rubric,
      systemPrompt: options.systemPrompt != null ? options.systemPrompt : MLLM_JUDGE_SYSTEM_PROMPT,
      ...(options.model !== undefined && { model: options.model }),
      ...(options.includeInputs !== undefined && { includeInputs: options.includeInputs }),
      ...(options.usesEnvironmentState !== undefined && { usesEnvironmentState: options.usesEnvironmentState }),
      ...(options.name !== undefined && { name: options.name }),
    })
    this.referenceSuffix =
      options.referenceSuffix != null ? options.referenceSuffix : MultimodalOutputEvaluator.DEFAULT_REFERENCE_SUFFIX
  }

  /**
   * Select the appropriate rubric based on whether a reference output is available.
   *
   * When expectedOutput is present, appends the reference comparison suffix to the rubric.
   */
  protected selectRubric(evaluationCase: EvaluationData<Input, Output>): string {
    if (evaluationCase.expectedOutput !== null && evaluationCase.expectedOutput !== undefined) {
      return this.rubric + this.referenceSuffix
    }
    return this.rubric
  }

  /**
   * Build the evaluation prompt for a multimodal test case.
   *
   * Composes a prompt that includes media content blocks when the input carries
   * media, or text only otherwise. Appends a reference comparison suffix when
   * `expectedOutput` is available.
   *
   * @param evaluationCase The test case with multimodal input and expected/actual outputs.
   * @returns Either a text prompt string or a list of content blocks with media.
   */
  protected override buildPrompt(
    evaluationCase: EvaluationData<Input, Output>,
  ): Promise<string | ContentBlock[] | ContentBlockDict[]> {
    const effectiveRubric = this.selectRubric(evaluationCase)
    return composeMultimodalTestPrompt(evaluationCase, effectiveRubric, this.includeInputs)
  }

  override toJSON(): Record<string, unknown> {
    return { ...super.toJSON(), reference_suffix: this.referenceSuffix }
  }
}
