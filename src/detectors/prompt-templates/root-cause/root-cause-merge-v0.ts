/**
 * Root cause merge prompt template v0.
 *
 * Uses template-literal rendering for prompt assembly (mirrors the Python
 * f-string rendering).
 */

export const SYSTEM_PROMPT = [
  '# ROLE',
  'You are an expert at synthesizing multiple partial root cause analyses into a comprehensive whole.',
  '',
  '# TASK',
  'You are provided with root cause analyses from different segments of a long agent execution trace. Your task is to merge these analyses into a single, coherent root cause analysis that captures all failures while eliminating duplicates.',
].join('\n')

export const USER_PROMPT = 'Merge and deduplicate the root causes from all chunks into a single comprehensive analysis'

/**
 * Build the merge prompt from chunk results.
 *
 * @param chunkResults List of JSON strings from per-chunk RCA.
 * @param executionFailuresJson Serialized failure list for reference.
 * @param metaData Optional execution context/summary.
 */
export function buildPrompt(chunkResults: string[], executionFailuresJson = '', metaData = ''): string {
  const parts: string[] = []

  if (executionFailuresJson) {
    parts.push(`## Tagged Failures
\`\`\`json
${executionFailuresJson}
\`\`\``)
  }

  if (metaData) {
    parts.push(`## Execution Context
${metaData}`)
  }

  parts.push('# PARTIAL ROOT CAUSE ANALYSES')
  chunkResults.forEach((result, index) => {
    parts.push(`## Chunk ${index + 1} Analysis
${result}`)
  })

  parts.push(`# INSTRUCTIONS
1. Parse each chunk's root cause analysis (JSON format)
2. Identify duplicate failures across chunks (same Failure Span ID or same root cause)
3. For duplicates, keep the most complete analysis (including Fix Recommendation)
4. Merge all unique failures into a single JSON array
5. Maintain the original output format and attribute definitions
6. Ensure causality relationships are consistent across the merged result
7. Preserve all Failure Span ID and Location references exactly as they appear
8. Preserve Fix Recommendation objects from the chunk analyses
9. CRITICAL: Ensure each Failure Span ID appears exactly once in the merged output (1:1 mapping)

# DEDUPLICATION RULES
- If the same Failure Span ID appears in multiple chunks, keep only one entry (prefer the most detailed)
- If different Failure Span IDs describe the same root cause, keep both entries (do not merge)
- Maintain chronological ordering by span occurrence when possible
- CRITICAL: The output must maintain 1:1 mapping between Failure Span ID and root cause entries

# OUTPUT FORMAT
Generate ONLY valid JSON as an array of root cause objects:
[
    {
      "Failure Span ID": "span_id_from_execution_failures",
      "Location": "span_id_where_root_cause_occurred",
      "Failure Causality": "PRIMARY_FAILURE|SECONDARY_FAILURE|TERTIARY_FAILURE|UNCLEAR",
      "Failure Propagation Impact": ["TASK_TERMINATION|QUALITY_DEGRADATION|INCORRECT_PATH|STATE_CORRUPTION|NO_PROPAGATION|UNCLEAR"],
      "Failure Detection Timing": "IMMEDIATELY_AT_OCCURRENCE|SEVERAL_STEPS_LATER|ONLY_AT_TASK_END|SILENT_UNDETECTED",
      "Completion Status": "COMPLETE_SUCCESS|PARTIAL_SUCCESS|COMPLETE_FAILURE",
      "Root Cause Explanation": "...",
      "Fix Recommendation": {
        "Fix Type": "SYSTEM_PROMPT_FIX|TOOL_DESCRIPTION_FIX|OTHERS",
        "Recommendation": "..."
      }
    }
]

CRITICAL:
- Output ONLY the JSON array, no markdown formatting, no additional text
- Ensure all Failure Span IDs are preserved exactly as they appear in the chunks
- Ensure all Location span_ids are preserved exactly as they appear in the chunks
- Maintain consistency in causality classifications
- Eliminate true duplicates (same Failure Span ID) but preserve distinct failures
- Preserve Fix Recommendation objects with their Fix Type and Recommendation fields
- Each Failure Span ID must appear exactly once in the output (1:1 mapping)

Your merged analysis:`)

  return parts.join('\n\n')
}
