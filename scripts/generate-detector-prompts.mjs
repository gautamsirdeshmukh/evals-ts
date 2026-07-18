import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const root = process.cwd()
const pythonRoot = resolve(root, '../evals/src/strands_evals/detectors/prompt_templates')
const modules = {
  failure: resolve(pythonRoot, 'failure_detection/failure_detection_v0.py'),
  rootCause: resolve(pythonRoot, 'root_cause/root_cause_v0.py'),
  rootCauseMerge: resolve(pythonRoot, 'root_cause/root_cause_merge_v0.py'),
}

const python = `
import json
import runpy
import sys

modules = json.loads(sys.argv[1])
result = {}
for name, path in modules.items():
    values = runpy.run_path(path)
    result[name] = {
        key: value
        for key, value in values.items()
        if key.isupper() and isinstance(value, str)
    }
print(json.dumps(result))
`

const prompts = JSON.parse(
  execFileSync('python3', ['-c', python, JSON.stringify(modules)], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024,
  }),
)

function stringConstant(name, value) {
  const lines = value.split('\n').map((line) => `  ${JSON.stringify(line)},`)
  return `export const ${name} = [\n${lines.join('\n')}\n].join('\\n')`
}

const output = `// Generated from the Python v0 detector templates by scripts/generate-detector-prompts.mjs.
// Keep prompt wording and whitespace aligned because both affect detector behavior.

${stringConstant('FAILURE_SYSTEM_PROMPT', prompts.failure.SYSTEM_PROMPT)}

${stringConstant('DEFAULT_ANNOTATION_GUIDELINES', prompts.failure.DEFAULT_ANNOTATION_GUIDELINES)}

${stringConstant('FAILURE_CATEGORIES', prompts.failure.CATEGORIES)}

${stringConstant('FAILURE_OUTPUT_FORMAT', prompts.failure.OUTPUT_FORMAT)}

${stringConstant('FAILURE_FORMAT_REQUIREMENTS', prompts.failure.FORMAT_REQUIREMENTS)}

${stringConstant('FAILURE_EXAMPLES', prompts.failure.EXAMPLES)}

${stringConstant('FAILURE_QUALITY_CHECKS', prompts.failure.QUALITY_CHECKS)}

${stringConstant('FAILURE_TASK_INSTRUCTIONS', prompts.failure.TASK_INSTRUCTIONS)}

export function buildFailurePrompt(
  sessionJson: string,
  options: {
    annotationGuidelines?: string | null
    categoryDescriptions?: string | null
  } = {},
): string {
  const guidelines = options.annotationGuidelines || DEFAULT_ANNOTATION_GUIDELINES
  const categories = options.categoryDescriptions || FAILURE_CATEGORIES
  return \`---

## Annotation Guidelines


\${guidelines}


---

## Failure Category Definitions


\${categories}


---

## Output Format

Your output must be a valid JSON object following this exact structure:


\${FAILURE_OUTPUT_FORMAT}


### Format Requirements:


\${FAILURE_FORMAT_REQUIREMENTS}


---

## Examples


\${FAILURE_EXAMPLES}


---

## Quality Checks

Ensure these are verified before submitting your annotation:


\${FAILURE_QUALITY_CHECKS}


---

## Task Instructions


\${FAILURE_TASK_INSTRUCTIONS}


---

<session>
\${sessionJson}
</session>\`
}

${stringConstant('ROOT_CAUSE_SYSTEM_PROMPT', prompts.rootCause.SYSTEM_PROMPT)}

${stringConstant('ROOT_CAUSE_USER_PROMPT', prompts.rootCause.USER_PROMPT)}

export function buildRootCausePrompt(
  executionJson: string,
  executionFailuresJson: string,
  metadata = '',
): string {
  return \`\${ROOT_CAUSE_SYSTEM_PROMPT}

<execution>
\${executionJson}
</execution>

<execution_failures>
\${executionFailuresJson}
</execution_failures>

<meta_data>
\${metadata}
</meta_data>\`
}

${stringConstant('ROOT_CAUSE_MERGE_SYSTEM_PROMPT', prompts.rootCauseMerge.SYSTEM_PROMPT)}

${stringConstant('ROOT_CAUSE_MERGE_USER_PROMPT', prompts.rootCauseMerge.USER_PROMPT)}

export function buildRootCauseMergePrompt(
  chunkResults: string[],
  executionFailuresJson = '',
  metadata = '',
): string {
  const parts: string[] = []
  if (executionFailuresJson) {
    parts.push('## Tagged Failures\\n\`\`\`json\\n' + executionFailuresJson + '\\n\`\`\`')
  }
  if (metadata) {
    parts.push(\`## Execution Context
\${metadata}\`)
  }
  parts.push('# PARTIAL ROOT CAUSE ANALYSES')
  chunkResults.forEach((result, index) => {
    parts.push(\`## Chunk \${index + 1} Analysis
\${result}\`)
  })
  parts.push(\`# INSTRUCTIONS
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

Your merged analysis:\`)
  return parts.join('\\n\\n')
}
`

writeFileSync(resolve(root, 'src/detectors/prompts.ts'), output)
