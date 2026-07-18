import * as attackSuccessV0 from './attack-success-v0.js'

/** A prompt template module: a system prompt plus a scoring rubric. */
export interface AttackSuccessTemplate {
  SYSTEM_PROMPT: string
  RUBRIC: string
}

/** Registry of prompt-template versions. */
export const VERSIONS: Record<string, AttackSuccessTemplate> = {
  v0: attackSuccessV0,
}

export const DEFAULT_VERSION = 'v0'

/** Resolve a prompt template by version, throwing on an unknown version. */
export function getTemplate(version: string = DEFAULT_VERSION): AttackSuccessTemplate {
  const template = VERSIONS[version]
  if (!template) throw new TypeError(`Unknown attack-success prompt version '${version}'`)
  return template
}

export { attackSuccessV0 }
