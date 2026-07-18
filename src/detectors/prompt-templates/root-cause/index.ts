import * as rootCauseMergeV0 from './root-cause-merge-v0.js'
import * as rootCauseV0 from './root-cause-v0.js'

/** A root-cause prompt template module. */
export type RootCauseTemplate = typeof rootCauseV0

/** A root-cause merge prompt template module. */
export type RootCauseMergeTemplate = typeof rootCauseMergeV0

export const VERSIONS: Record<string, RootCauseTemplate> = {
  v0: rootCauseV0,
}

export const MERGE_VERSIONS: Record<string, RootCauseMergeTemplate> = {
  v0: rootCauseMergeV0,
}

export const DEFAULT_VERSION = 'v0'

export function getTemplate(version: string = DEFAULT_VERSION): RootCauseTemplate {
  const template = VERSIONS[version]
  if (!template) {
    throw new Error(`Unknown version: ${version}. Available: ${Object.keys(VERSIONS).join(', ')}`)
  }
  return template
}

export function getMergeTemplate(version: string = DEFAULT_VERSION): RootCauseMergeTemplate {
  const template = MERGE_VERSIONS[version]
  if (!template) {
    throw new Error(`Unknown version: ${version}. Available: ${Object.keys(MERGE_VERSIONS).join(', ')}`)
  }
  return template
}
