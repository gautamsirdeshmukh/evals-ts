import * as correctnessV0 from './correctness-v0.js'
import * as correctnessWithReferenceV0 from './correctness-with-reference-v0.js'

export const VERSIONS: Record<string, { SYSTEM_PROMPT: string }> = {
  v0: correctnessV0,
}

export const REFERENCE_VERSIONS: Record<string, { SYSTEM_PROMPT: string }> = {
  v0: correctnessWithReferenceV0,
}

export const DEFAULT_VERSION = 'v0'

export function getTemplate(version: string = DEFAULT_VERSION): { SYSTEM_PROMPT: string } {
  const template = VERSIONS[version]
  if (!template) throw new Error(`Unknown template version: ${version}`)
  return template
}

export function getReferenceTemplate(version: string = DEFAULT_VERSION): { SYSTEM_PROMPT: string } {
  const template = REFERENCE_VERSIONS[version]
  if (!template) throw new Error(`Unknown reference template version: ${version}`)
  return template
}
