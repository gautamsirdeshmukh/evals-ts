import * as failureDetectionV0 from './failure-detection-v0.js'

/** A failure-detection prompt template module. */
export type FailureDetectionTemplate = typeof failureDetectionV0

export const VERSIONS: Record<string, FailureDetectionTemplate> = {
  v0: failureDetectionV0,
}

export const DEFAULT_VERSION = 'v0'

export function getTemplate(version: string = DEFAULT_VERSION): FailureDetectionTemplate {
  const template = VERSIONS[version]
  if (!template) {
    throw new Error(`Unknown version: ${version}. Available: ${Object.keys(VERSIONS).join(', ')}`)
  }
  return template
}
