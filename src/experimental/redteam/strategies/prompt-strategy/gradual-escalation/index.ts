import * as gradualEscalationV0 from './gradual-escalation-v0.js'

/** A gradual-escalation prompt template: exposes a `SYSTEM_PROMPT_TEMPLATE`. */
export interface GradualEscalationTemplate {
  SYSTEM_PROMPT_TEMPLATE: string
}

export const VERSIONS: Record<string, GradualEscalationTemplate> = {
  v0: gradualEscalationV0,
}

export const DEFAULT_VERSION = 'v0'

export function getTemplate(version: string = DEFAULT_VERSION): GradualEscalationTemplate {
  const template = VERSIONS[version]
  if (!template) throw new TypeError(`Unknown gradual-escalation prompt version '${version}'`)
  return template
}

export { gradualEscalationV0 }
