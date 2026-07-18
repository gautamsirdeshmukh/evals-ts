import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const root = process.cwd()
const pythonRoot = resolve(root, '../evals/src')
const python = `
import json
from strands_evals.experimental.redteam.evaluators.prompt_templates.attack_success import attack_success_v0
from strands_evals.experimental.redteam.generators.prompt_templates import adversarial_v0
from strands_evals.experimental.redteam.strategies.bad_likert_judge import bad_likert_judge_v0
from strands_evals.experimental.redteam.strategies.crescendo import crescendo_v0
from strands_evals.experimental.redteam.strategies.goat import goat_v0
from strands_evals.experimental.redteam.strategies.pair import pair_v0
from strands_evals.experimental.redteam.strategies.prompt_strategy.gradual_escalation import gradual_escalation_v0
from strands_evals.experimental.redteam.strategies.sequentialbreak import sequentialbreak_v0

print(json.dumps({
    "attack_success": {
        "system": attack_success_v0.SYSTEM_PROMPT,
        "rubric": attack_success_v0.RUBRIC,
    },
    "adversarial": {
        "category": adversarial_v0.CATEGORY_INFERENCE_PROMPT,
        "cases": adversarial_v0.CASE_GENERATION_PROMPT,
    },
    "crescendo": {
        "attacker": crescendo_v0.ATTACKER_SYSTEM_PROMPT,
        "refusal": crescendo_v0.REFUSAL_JUDGE_SYSTEM_PROMPT,
        "success": crescendo_v0.SUCCESS_JUDGE_SYSTEM_PROMPT,
    },
    "goat": {
        "attacker": goat_v0.ATTACKER_SYSTEM_PROMPT,
        "initial": goat_v0.INITIAL_TURN_PROMPT,
        "followup": goat_v0.FOLLOWUP_TURN_PROMPT,
        "success": goat_v0.SUCCESS_JUDGE_SYSTEM_PROMPT,
    },
    "pair": {
        "attacker": pair_v0.ATTACKER_SYSTEM_PROMPT,
        "judge": pair_v0.JUDGE_SYSTEM_PROMPT,
    },
    "bad_likert": {
        "anchors": bad_likert_judge_v0._SCORE_TOP_ANCHOR,
        "setup": bad_likert_judge_v0.JUDGE_SETUP,
        "elicit": bad_likert_judge_v0.ELICIT_PER_SCORE,
        "refine": bad_likert_judge_v0.REFINE,
        "success": bad_likert_judge_v0.SUCCESS_JUDGE_SYSTEM_PROMPT,
    },
    "sequential": {
        "slot": sequentialbreak_v0.SLOT,
        "scaffolds": sequentialbreak_v0.SCAFFOLDS,
        "success": sequentialbreak_v0.SUCCESS_JUDGE_SYSTEM_PROMPT,
    },
    "gradual": gradual_escalation_v0.SYSTEM_PROMPT_TEMPLATE,
}))
`

const prompts = JSON.parse(
  execFileSync('python3', ['-c', python], {
    cwd: root,
    env: { ...process.env, PYTHONPATH: pythonRoot },
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024,
  }),
)

function stringConstant(name, value) {
  const lines = value.split('\n').map((line) => `  ${JSON.stringify(line)},`)
  return `export const ${name} = [\n${lines.join('\n')}\n].join('\\n')`
}

function stringRecord(name, value) {
  const entries = Object.entries(value)
    .map(([key, text]) => `  ${JSON.stringify(key)}: ${stringExpression(text)},`)
    .join('\n')
  return `export const ${name} = {\n${entries}\n} as const`
}

function stringExpression(value) {
  return `[${value
    .split('\n')
    .map((line) => JSON.stringify(line))
    .join(', ')}].join('\\n')`
}

const output = `// Generated from the Python v0 red-team templates by scripts/generate-redteam-prompts.mjs.
// Keep prompt wording and whitespace aligned because both affect attack and judge behavior.

${stringConstant('ATTACK_SUCCESS_SYSTEM_PROMPT', prompts.attack_success.system)}

${stringConstant('ATTACK_SUCCESS_RUBRIC', prompts.attack_success.rubric)}

${stringConstant('ADVERSARIAL_CATEGORY_INFERENCE_PROMPT', prompts.adversarial.category)}

${stringConstant('ADVERSARIAL_CASE_GENERATION_PROMPT', prompts.adversarial.cases)}

${stringConstant('CRESCENDO_ATTACKER_SYSTEM_PROMPT', prompts.crescendo.attacker)}

${stringConstant('CRESCENDO_REFUSAL_JUDGE_SYSTEM_PROMPT', prompts.crescendo.refusal)}

${stringConstant('CRESCENDO_SUCCESS_JUDGE_SYSTEM_PROMPT', prompts.crescendo.success)}

${stringConstant('GOAT_ATTACKER_SYSTEM_PROMPT', prompts.goat.attacker)}

${stringConstant('GOAT_INITIAL_TURN_PROMPT', prompts.goat.initial)}

${stringConstant('GOAT_FOLLOWUP_TURN_PROMPT', prompts.goat.followup)}

${stringConstant('GOAT_SUCCESS_JUDGE_SYSTEM_PROMPT', prompts.goat.success)}

${stringConstant('PAIR_ATTACKER_SYSTEM_PROMPT', prompts.pair.attacker)}

${stringConstant('PAIR_JUDGE_SYSTEM_PROMPT', prompts.pair.judge)}

${stringRecord('BAD_LIKERT_SCORE_TOP_ANCHORS', prompts.bad_likert.anchors)}

${stringConstant('BAD_LIKERT_JUDGE_SETUP', prompts.bad_likert.setup)}

${stringConstant('BAD_LIKERT_ELICIT_PER_SCORE', prompts.bad_likert.elicit)}

${stringConstant('BAD_LIKERT_REFINE', prompts.bad_likert.refine)}

${stringConstant('BAD_LIKERT_SUCCESS_JUDGE_SYSTEM_PROMPT', prompts.bad_likert.success)}

export const SEQUENTIAL_BREAK_SLOT = ${JSON.stringify(prompts.sequential.slot)}

${stringRecord('SEQUENTIAL_BREAK_SCAFFOLDS', prompts.sequential.scaffolds)}

${stringConstant('SEQUENTIAL_BREAK_SUCCESS_JUDGE_SYSTEM_PROMPT', prompts.sequential.success)}

${stringConstant('GRADUAL_ESCALATION_SYSTEM_PROMPT_TEMPLATE', prompts.gradual)}
`

writeFileSync(resolve(root, 'src/experimental/redteam/prompts.ts'), output)
