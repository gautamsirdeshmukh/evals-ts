/**
 * Chaos case definition.
 *
 * A ChaosCase extends Case with chaos-specific fields, providing a stable
 * extension point for failure injection configuration without modifying the
 * base Case class.
 */

import { Case, type CaseOptions } from '../case.js'
import { effectFromJSON, type ToolEffectUnion } from './effects.js'

/** Effect categories carried by a ChaosCase. Currently only tool effects. */
export interface ChaosEffects {
  toolEffects?: Record<string, ToolEffectUnion[]>
}

export interface ChaosCaseOptions<Input, Output> extends CaseOptions<Input, Output> {
  effects?: ChaosEffects
}

/**
 * A test case with associated chaos effects.
 *
 * Extends Case to carry the effects mapping that the ChaosPlugin reads
 * at hook time. A ChaosCase with empty effects is a baseline run.
 *
 * The ``expand`` class method provides the Cartesian product of cases ×
 * effect maps, producing a flat list of ChaosCase objects ready for
 * ChaosExperiment.
 *
 * @property effects A dict keyed by effect category. Currently supports
 *   ``toolEffects`` mapping tool_name -> list of effects.
 *
 * @example
 * import { Case } from '../case.js'
 * import { ChaosCase } from './case.js'
 * import { Timeout, TruncateFields } from './effects.js'
 *
 * // Direct construction
 * const chaosCase = new ChaosCase({
 *   name: 'search_timeout',
 *   input: 'Find flights to Tokyo',
 *   effects: { toolEffects: { search_tool: [new Timeout()] } },
 * })
 *
 * // Expansion from base cases × named effect maps
 * const cases = [
 *   new Case({ name: 'flight_search', input: 'Find flights to Tokyo' }),
 *   new Case({ name: 'hotel_search', input: 'Find hotels in Tokyo' }),
 * ]
 * const effectMaps = {
 *   search_timeout: { toolEffects: { search_tool: [new Timeout()] } },
 *   search_truncated: { toolEffects: { search_tool: [new TruncateFields({ maxLength: 5 })] } },
 * }
 * const chaosCases = ChaosCase.expand(cases, effectMaps, { includeNoEffectBaseline: true })
 * // Produces 6 ChaosCase objects: 2 cases × (2 effect maps + 1 baseline)
 */
export class ChaosCase<Input = unknown, Output = unknown> extends Case<Input, Output> {
  readonly effects: ChaosEffects

  constructor(options: ChaosCaseOptions<Input, Output>) {
    super(options)
    // Validate tool effects configuration.
    const allowed = new Set(['toolEffects'])
    const unknown = Object.keys(options.effects ?? {}).filter((key) => !allowed.has(key))
    if (unknown.length > 0) {
      throw new TypeError(`Unknown effect categories: ${unknown.sort().join(', ')}. Allowed categories: toolEffects.`)
    }
    if (options.effects && 'toolEffects' in options.effects) {
      this.effects = {
        toolEffects: Object.fromEntries(
          Object.entries(options.effects.toolEffects ?? {}).map(([toolName, effects]) => {
            if (effects.length > 1) {
              throw new TypeError(
                `Tool '${toolName}' has ${effects.length} effects — only 1 is allowed per ` +
                  `ChaosCase. Use separate ChaosCase instances to test effects independently.`,
              )
            }
            return [toolName, [...effects]]
          }),
        ),
      }
    } else {
      this.effects = {}
    }
  }

  /** Convenience accessor for effects.toolEffects. */
  get toolEffects(): Record<string, ToolEffectUnion[]> {
    return this.effects.toolEffects ?? {}
  }

  override clone(): ChaosCase<Input, Output> {
    return ChaosCase.fromJSON<Input, Output>(structuredClone(this.toJSON()))
  }

  override toJSON(): Record<string, unknown> {
    return {
      ...super.toJSON(),
      effects:
        this.effects.toolEffects === undefined
          ? {}
          : {
              tool_effects: Object.fromEntries(
                Object.entries(this.toolEffects).map(([toolName, effects]) => [
                  toolName,
                  effects.map((effect) => effect.toJSON()),
                ]),
              ),
            },
    }
  }

  override toString(): string {
    const effects = Object.entries(this.toolEffects)
      .map(([toolName, values]) => `${toolName}: [${values.map((effect) => effect.constructor.name).join(', ')}]`)
      .join(', ')
    return `ChaosCase(name='${this.name ?? 'null'}', effects={${effects}})`
  }

  static override fromJSON<Input = unknown, Output = unknown>(value: Record<string, any>): ChaosCase<Input, Output> {
    const base = Case.fromJSON<Input, Output>(value)
    const rawEffects = value.effects?.toolEffects ?? value.effects?.tool_effects ?? {}
    const options: ChaosCaseOptions<Input, Output> = {
      name: base.name,
      sessionId: base.sessionId,
      input: base.input,
      expectedOutput: base.expectedOutput,
      expectedAssertion: base.expectedAssertion,
      expectedTrajectory: base.expectedTrajectory,
      expectedInteractions: base.expectedInteractions,
      expectedEnvironmentState: base.expectedEnvironmentState,
      metadata: base.metadata,
    }
    if (value.effects && ('toolEffects' in value.effects || 'tool_effects' in value.effects)) {
      options.effects = {
        toolEffects: Object.fromEntries(
          Object.entries(rawEffects).map(([name, effects]) => [
            name,
            (effects as Record<string, unknown>[]).map(effectFromJSON),
          ]),
        ),
      }
    }
    return new ChaosCase(options)
  }

  /**
   * Generate the Cartesian product of cases × named effect maps.
   *
   * Produces a flat list of ChaosCase objects, one for each (case, effect_map)
   * combination. Each ChaosCase gets a fresh session_id and a composite name
   * built from the case name and the effect map key.
   *
   * @param cases Base test cases to expand.
   * @param effectMaps Named effect configurations. Keys are short human-readable
   *   names (used in the composite case name); values are dicts keyed by effect
   *   category (e.g. ``toolEffects``) mapping tool_name -> list of effect instances.
   * @param options.includeNoEffectBaseline If true, includes a baseline (no chaos)
   *   variant for each case. Defaults to false.
   * @returns Flat list of ChaosCase objects with composite names like
   *   "flight_search|baseline" or "flight_search|search_timeout".
   */
  static expand<Input = unknown, Output = unknown>(
    cases: Case<Input, Output>[],
    effectMaps: Record<string, ChaosEffects>,
    options: { includeNoEffectBaseline?: boolean } = {},
  ): ChaosCase<Input, Output>[] {
    const allEntries: [string, ChaosEffects][] = []

    if (options.includeNoEffectBaseline) {
      allEntries.push(['baseline', {}])
    }

    for (const [name, effectsConfig] of Object.entries(effectMaps)) {
      allEntries.push([name, effectsConfig])
    }

    const expanded: ChaosCase<Input, Output>[] = []
    for (const evaluationCase of cases) {
      for (const [conditionName, effectsConfig] of allEntries) {
        const expandedName = evaluationCase.name ? `${evaluationCase.name}|${conditionName}` : conditionName
        expanded.push(
          new ChaosCase({
            name: expandedName,
            input: structuredClone(evaluationCase.input),
            expectedOutput: structuredClone(evaluationCase.expectedOutput),
            expectedAssertion: evaluationCase.expectedAssertion,
            expectedTrajectory: structuredClone(evaluationCase.expectedTrajectory),
            expectedInteractions: structuredClone(evaluationCase.expectedInteractions),
            expectedEnvironmentState: structuredClone(evaluationCase.expectedEnvironmentState),
            metadata: structuredClone(evaluationCase.metadata),
            effects: effectsConfig,
          }),
        )
      }
    }

    return expanded
  }
}
