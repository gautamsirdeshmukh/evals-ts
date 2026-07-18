import * as adversarialV0 from './adversarial-v0.js'

/** An adversarial case-generation prompt template. */
export interface AdversarialTemplate {
  CATEGORY_INFERENCE_PROMPT: string
  CASE_GENERATION_PROMPT: string
}

export const VERSIONS: Record<string, AdversarialTemplate> = {
  v0: adversarialV0,
}

export const DEFAULT_VERSION = 'v0'

export function getTemplate(version: string = DEFAULT_VERSION): AdversarialTemplate {
  const template = VERSIONS[version]
  if (!template) throw new TypeError(`Unknown adversarial prompt version '${version}'`)
  return template
}

export { adversarialV0 }
