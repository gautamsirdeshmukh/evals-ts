import * as failureCommunicationV0 from './failure-communication-v0.js'

export const VERSIONS: Record<string, { SYSTEM_PROMPT: string }> = {
  v0: failureCommunicationV0,
}

export const DEFAULT_VERSION = 'v0'

export function getTemplate(version: string = DEFAULT_VERSION): { SYSTEM_PROMPT: string } {
  const template = VERSIONS[version]
  if (!template) throw new Error(`Unknown template version: ${version}`)
  return template
}
