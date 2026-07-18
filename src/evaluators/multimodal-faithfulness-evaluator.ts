/** Faithfulness evaluator for multimodal tasks. */

import { MultimodalOutputEvaluator } from './multimodal-output-evaluator.js'
import type { SpecializedMultimodalOptions } from './multimodal-correctness-evaluator.js'
import { FAITHFULNESS_RUBRIC_V0 } from './prompt-templates/multimodal/index.js'

/**
 * Evaluates faithfulness of multimodal responses (P1).
 *
 * Assesses whether the response is grounded in the media content without hallucinations.
 * Ships with an image-to-text rubric by default; pass a custom rubric for other media types.
 *
 * Automatically appends a reference comparison suffix when `expectedOutput` is provided.
 */
export class MultimodalFaithfulnessEvaluator extends MultimodalOutputEvaluator {
  constructor(options: SpecializedMultimodalOptions = {}) {
    super({
      rubric: options.rubric != null ? options.rubric : FAITHFULNESS_RUBRIC_V0,
      ...(options.model !== undefined && { model: options.model }),
      ...(options.includeInputs !== undefined && { includeInputs: options.includeInputs }),
      ...(options.systemPrompt !== undefined && { systemPrompt: options.systemPrompt }),
      ...(options.referenceSuffix !== undefined && { referenceSuffix: options.referenceSuffix }),
      ...(options.usesEnvironmentState !== undefined && { usesEnvironmentState: options.usesEnvironmentState }),
      ...(options.name !== undefined && { name: options.name }),
    })
  }
}
