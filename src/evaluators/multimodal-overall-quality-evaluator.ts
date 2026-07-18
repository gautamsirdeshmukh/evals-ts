/** Overall Quality evaluator for multimodal tasks. */

import { MultimodalOutputEvaluator } from './multimodal-output-evaluator.js'
import type { SpecializedMultimodalOptions } from './multimodal-correctness-evaluator.js'
import { OVERALL_QUALITY_RUBRIC_V0 } from './prompt-templates/multimodal/index.js'

const OVERALL_QUALITY_REFERENCE_SUFFIX = `

REFERENCE COMPARISON:
- Compare the response against the Oracle reference answer above.
- The reference should be treated as the gold standard.
- Reward responses that cover the same key points as the reference.
- Penalize responses that miss important information present in the reference.
- Penalize responses that contain claims contradicting the reference.
- The response does NOT need to match the reference word-for-word — only the factual content matters.`

/**
 * Evaluates overall quality of multimodal responses (P0).
 *
 * Assesses the response across four dimensions: visual accuracy, instruction
 * adherence, completeness, and coherence/helpfulness. Ships with an image-to-text
 * rubric by default; pass a custom rubric for other media types.
 *
 * Automatically appends a reference comparison suffix when `expectedOutput` is provided.
 */
export class MultimodalOverallQualityEvaluator extends MultimodalOutputEvaluator {
  constructor(options: SpecializedMultimodalOptions = {}) {
    super({
      rubric: options.rubric != null ? options.rubric : OVERALL_QUALITY_RUBRIC_V0,
      referenceSuffix: options.referenceSuffix != null ? options.referenceSuffix : OVERALL_QUALITY_REFERENCE_SUFFIX,
      ...(options.model !== undefined && { model: options.model }),
      ...(options.includeInputs !== undefined && { includeInputs: options.includeInputs }),
      ...(options.systemPrompt !== undefined && { systemPrompt: options.systemPrompt }),
      ...(options.usesEnvironmentState !== undefined && { usesEnvironmentState: options.usesEnvironmentState }),
      ...(options.name !== undefined && { name: options.name }),
    })
  }
}
