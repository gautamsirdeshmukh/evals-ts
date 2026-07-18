/** Instruction Following evaluator for multimodal tasks. */

import { MultimodalOutputEvaluator } from './multimodal-output-evaluator.js'
import type { SpecializedMultimodalOptions } from './multimodal-correctness-evaluator.js'
import { INSTRUCTION_FOLLOWING_RUBRIC_V0 } from './prompt-templates/multimodal/index.js'

/**
 * Evaluates instruction following in multimodal responses (P1).
 *
 * Assesses whether the response addresses the query's requirements and constraints.
 * Ships with an image-to-text rubric by default; pass a custom rubric for other media types.
 *
 * Automatically appends a reference comparison suffix when `expectedOutput` is provided.
 */
export class MultimodalInstructionFollowingEvaluator extends MultimodalOutputEvaluator {
  constructor(options: SpecializedMultimodalOptions = {}) {
    super({
      rubric: options.rubric != null ? options.rubric : INSTRUCTION_FOLLOWING_RUBRIC_V0,
      ...(options.model !== undefined && { model: options.model }),
      ...(options.includeInputs !== undefined && { includeInputs: options.includeInputs }),
      ...(options.systemPrompt !== undefined && { systemPrompt: options.systemPrompt }),
      ...(options.referenceSuffix !== undefined && { referenceSuffix: options.referenceSuffix }),
      ...(options.usesEnvironmentState !== undefined && { usesEnvironmentState: options.usesEnvironmentState }),
      ...(options.name !== undefined && { name: options.name }),
    })
  }
}
