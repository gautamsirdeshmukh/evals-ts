import * as goalSuccessRateV0 from './goal-success-rate-v0.js'
import * as goalSuccessRateWithAssertionsV0 from './goal-success-rate-with-assertions-v0.js'

export const VERSIONS: Record<string, { SYSTEM_PROMPT: string }> = {
  v0: goalSuccessRateV0,
}

export const ASSERTION_VERSIONS: Record<string, { SYSTEM_PROMPT: string }> = {
  v0: goalSuccessRateWithAssertionsV0,
}

export const DEFAULT_VERSION = 'v0'

export function getTemplate(version: string = DEFAULT_VERSION): { SYSTEM_PROMPT: string } {
  const template = VERSIONS[version]
  if (!template) throw new Error(`Unknown template version: ${version}`)
  return template
}

export function getAssertionTemplate(version: string = DEFAULT_VERSION): { SYSTEM_PROMPT: string } {
  const template = ASSERTION_VERSIONS[version]
  if (!template) throw new Error(`Unknown assertion template version: ${version}`)
  return template
}
