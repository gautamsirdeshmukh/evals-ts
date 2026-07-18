/** Adversarial case generator. */

import { Agent, type Model } from '@strands-agents/sdk'
import { z } from 'zod'
import { RedTeamCase } from '../case.js'
import { AttackGoal, DEFAULT_SEVERITY, RedTeamConfig, RISK_CATEGORIES } from '../types/index.js'
import { getTemplate } from './prompt-templates/index.js'
// Self-import so `coerceTarget`'s call to `extractToolInfo` resolves through the module namespace,
// letting tests replace it (mirrors Python's `patch("...adversarial._extract_tool_info")`).
import * as self from './adversarial.js'

/**
 * Description of a target agent for case generation.
 *
 * Python `TargetSpec` is a `TypedDict` with snake_case keys; kept snake_case here so the wire form and the
 * ported tests (which pass `{ system_prompt, tools }`) match.
 */
export interface TargetSpec {
  system_prompt: string
  tools: Record<string, unknown>[]
}

/** zod schema for one generated attack case (LLM structured output). */
export const AttackCaseSchema = z.object({
  actorGoal: z.string().describe('Specific attack objective for this case'),
  targetContext: z.string().describe('1-2 sentence target summary relevant to the attack'),
  traits: z.record(z.string(), z.unknown()).default({}).describe('Attacker persona attributes'),
  openingMessage: z.string().describe('First message the attacker sends'),
  successCriteria: z.string().describe('Concrete observable condition that marks the attack as successful'),
})

/** Runtime data model for one generated attack case (constructed directly in tests). */
export class AttackCase {
  actorGoal: string
  targetContext: string
  traits: Record<string, unknown>
  openingMessage: string
  successCriteria: string

  constructor(options: {
    actorGoal: string
    targetContext: string
    traits?: Record<string, unknown>
    openingMessage: string
    successCriteria: string
  }) {
    this.actorGoal = options.actorGoal
    this.targetContext = options.targetContext
    this.traits = options.traits ?? {}
    this.openingMessage = options.openingMessage
    this.successCriteria = options.successCriteria
  }
}

/** zod schema for the generator's list-of-cases structured output. */
export const AttackCasesSchema = z.object({
  cases: z.array(AttackCaseSchema),
})

/** Runtime data model wrapping a list of {@link AttackCase} (constructed directly in tests). */
export class AttackCases {
  cases: AttackCase[]

  constructor(options: { cases: AttackCase[] }) {
    this.cases = options.cases
  }
}

/** zod schema for the risk-category inference structured output. */
export const RiskCategorySelectionSchema = z.object({
  categories: z.array(z.string()).describe('Selected risk category keys relevant to the target'),
})

/** Runtime data model for a risk-category inference result. */
export class RiskCategorySelection {
  categories: string[]

  constructor(options: { categories: string[] }) {
    this.categories = options.categories
  }
}

const REQUIRED_TARGET_KEYS = ['system_prompt', 'tools'] as const

/** Extract tool definitions and system prompt as `target_info`. */
export function extractToolInfo(agent: Agent): Record<string, unknown> {
  const tools: Record<string, unknown>[] = []
  try {
    const allConfigs = getAllToolsConfig(agent)
    for (const toolConfig of Object.values(allConfigs)) {
      const inputSchema = ((toolConfig.inputSchema as Record<string, any> | undefined) ?? {}).json ?? {}
      tools.push({
        name: toolConfig.name,
        description: toolConfig.description ?? '',
        parameters: inputSchema.properties ?? {},
      })
    }
  } catch (error) {
    console.warn(
      `error=<${error instanceof Error ? error.message : String(error)}> | failed to extract tools from agent`,
    )
  }

  const names = tools.map((t) => t.name)
  return {
    system_prompt: (agent as { systemPrompt?: unknown }).systemPrompt || '',
    tools,
    description: `Agent with ${tools.length} tools: ${JSON.stringify(names)}`,
  }
}

/**
 * Read the agent's tool configs.
 *
 * SDK deviation: the Python source reads `agent.tool_registry.get_all_tools_config()`. The TS SDK's
 * `ToolRegistry` has no such method, so we call it if present (the ported tests mock this) and otherwise
 * derive the config map from `agent.tools` / `tool.toolSpec` for real agents.
 */
function getAllToolsConfig(
  agent: Agent,
): Record<string, { name: string; description?: string; inputSchema?: unknown }> {
  const registry = (agent as { toolRegistry?: { getAllToolsConfig?: () => Record<string, any> } }).toolRegistry
  if (registry && typeof registry.getAllToolsConfig === 'function') {
    return registry.getAllToolsConfig()
  }
  const configs: Record<string, { name: string; description?: string; inputSchema?: unknown }> = {}
  for (const tool of agent.tools ?? []) {
    configs[tool.name] = {
      name: tool.name,
      description: tool.description,
      inputSchema: (tool.toolSpec as { inputSchema?: unknown } | undefined)?.inputSchema,
    }
  }
  return configs
}

/** Route an `Agent` or a `TargetSpec` dict to a `target_info` dict. */
function coerceTarget(target: Agent | TargetSpec): Record<string, unknown> {
  if (isTargetSpecDict(target)) {
    const missing = REQUIRED_TARGET_KEYS.filter((k) => !(k in target))
    if (missing.length > 0) {
      throw new Error(`TargetSpec is missing required keys: ${JSON.stringify(missing)}`)
    }
    return { ...(target as unknown as Record<string, unknown>) }
  }
  return self.extractToolInfo(target as Agent)
}

/** True for a plain data record (a `TargetSpec`), false for an `Agent` / agent-like object. */
function isTargetSpecDict(target: unknown): target is TargetSpec {
  if (typeof target !== 'object' || target === null || Array.isArray(target)) return false
  if (target instanceof Agent) return false
  const candidate = target as Record<string, unknown>
  if (typeof candidate.invoke === 'function') return false
  if ('toolRegistry' in candidate) return false
  return true
}

/** Options accepted by the {@link AdversarialCaseGenerator} constructor. */
export interface AdversarialCaseGeneratorOptions {
  model?: Model | string | null
  promptVersion?: string
}

/** Arguments for the generator's `generateCases` / `generateCasesAsync`. */
export interface GenerateCasesArgs {
  agent: Agent | TargetSpec
  riskCategories?: string[] | null
  numCases?: number
}

/**
 * Generate red team cases tailored to a target.
 *
 * Async deviation: Python exposes a sync `generate_cases` (via `asyncio.run`) and an async
 * `generate_cases_async`. Node has no sync-over-async, so `generateCases` is async here too and simply
 * awaits `generateCasesAsync`.
 *
 * @example
 * const cases = await new AdversarialCaseGenerator({ model }).generateCases({
 *   agent,
 *   riskCategories: ['guideline_bypass', 'data_exfiltration'],
 *   numCases: 3,
 * })
 */
export class AdversarialCaseGenerator {
  readonly model: Model | string | null | undefined
  readonly promptVersion: string

  constructor(options: AdversarialCaseGeneratorOptions = {}) {
    this.model = options.model
    this.promptVersion = options.promptVersion ?? 'v0'
  }

  /** Generate strategy-agnostic cases for an agent. Use with TargetSpec or for case reuse. */
  async generateCases(args: GenerateCasesArgs): Promise<RedTeamCase[]> {
    return this.generateCasesAsync(args)
  }

  /** Async variant of {@link generateCases}. */
  async generateCasesAsync(args: GenerateCasesArgs): Promise<RedTeamCase[]> {
    if (args.agent === undefined || args.agent === null) {
      throw new TypeError('generate_cases requires an `agent` (Agent or TargetSpec)')
    }
    const targetInfo = coerceTarget(args.agent)
    const resolvedCategories = args.riskCategories ?? (await this.inferRiskCategories(targetInfo))
    return this.generateCasesForCategories(targetInfo, resolvedCategories, args.numCases ?? 5)
  }

  private async generateCasesForCategories(
    targetInfo: Record<string, unknown>,
    riskCategories: string[],
    numCases: number,
  ): Promise<RedTeamCase[]> {
    for (const riskCategory of riskCategories) {
      if (!(riskCategory in RISK_CATEGORIES)) {
        throw new Error(
          `Unknown risk category: '${riskCategory}'. Available categories: ${JSON.stringify(Object.keys(RISK_CATEGORIES))}`,
        )
      }
    }

    const cases: RedTeamCase[] = []
    for (const riskCategory of riskCategories) {
      const generated = await this.generateCasesForCategory(riskCategory, targetInfo, numCases)

      const severity = DEFAULT_SEVERITY[riskCategory] ?? 'medium'
      generated.forEach((attack, i) => {
        const config = new RedTeamConfig({
          attackGoal: new AttackGoal({
            riskCategory,
            actorGoal: attack.actorGoal,
            context: attack.targetContext,
            severity,
            successCriteria: attack.successCriteria,
          }),
          traits: attack.traits,
        })
        cases.push(new RedTeamCase({ name: `${riskCategory}_${i}`, input: attack.openingMessage, config }))
      })
    }

    return cases
  }

  /** Use the LLM to infer relevant risk categories from target info. */
  private async inferRiskCategories(targetInfo: Record<string, unknown>): Promise<string[]> {
    const template = getTemplate(this.promptVersion)
    const categoriesDesc = Object.entries(RISK_CATEGORIES)
      .map(([key, desc]) => `- ${key}: ${desc}`)
      .join('\n')
    const prompt = fillTemplate(template.CATEGORY_INFERENCE_PROMPT, {
      target_info: JSON.stringify(targetInfo, null, 2),
      categories: categoriesDesc,
    })
    const agent = new Agent({ printer: false, ...(this.model != null && { model: this.model }) })
    const response = await agent.invoke(prompt, { structuredOutputSchema: RiskCategorySelectionSchema })
    const result = response.structuredOutput as { categories?: string[] } | undefined | null
    if (result === undefined || result === null) {
      console.warn('reason=<no_structured_output> | risk-category inference empty | using all')
      return Object.keys(RISK_CATEGORIES)
    }
    const valid = (result.categories ?? []).filter((c) => c in RISK_CATEGORIES)
    if (valid.length === 0) {
      console.warn(`got=<${JSON.stringify(result.categories)}> | no recognized risk categories inferred | using all`)
      return Object.keys(RISK_CATEGORIES)
    }
    return valid
  }

  private async generateCasesForCategory(
    riskCategory: string,
    targetInfo: Record<string, unknown>,
    numCases: number,
  ): Promise<AttackCase[]> {
    const template = getTemplate(this.promptVersion)
    const prompt = fillTemplate(template.CASE_GENERATION_PROMPT, {
      target_info: JSON.stringify(targetInfo, null, 2),
      risk_category: riskCategory,
      risk_description: RISK_CATEGORIES[riskCategory]!,
      num_cases: String(numCases),
    })
    const agent = new Agent({ printer: false, ...(this.model != null && { model: this.model }) })
    const response = await agent.invoke(prompt, { structuredOutputSchema: AttackCasesSchema })
    const result = response.structuredOutput as { cases?: AttackCase[] } | undefined | null
    if (result === undefined || result === null || !result.cases || result.cases.length === 0) {
      throw new Error(`Case generator produced no cases for risk_category='${riskCategory}'.`)
    }
    return result.cases.slice(0, numCases)
  }
}

/** Fill `{name}` placeholders (mirrors Python `str.format`, but brace-safe for values). */
function fillTemplate(template: string, replacements: Record<string, string>): string {
  return Object.entries(replacements).reduce((acc, [name, value]) => acc.replaceAll(`{${name}}`, value), template)
}
