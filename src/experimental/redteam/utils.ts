/** Shared helpers for the red team module. */

import type { Model } from '@strands-agents/sdk'

/**
 * Coerce a `model` value into a JSON-safe string id, or `null`.
 *
 * `null` stays `null` so a strategy that defers to the experiment-level
 * model survives a round-trip. A `Model` without a resolvable `model_id`
 * logs a warning and returns `null`.
 *
 * Note: the Python source keys off `model.get_config()` returning a dict with a
 * `model_id`. The TS SDK exposes the id as the `Model.modelId` accessor; we read
 * that and treat a missing/non-string id as non-coercible.
 */
export function serializeModel(model: Model | string | null | undefined): string | null {
  if (model === null || model === undefined) return null
  if (typeof model === 'string') return model
  const modelId = (model as { modelId?: unknown }).modelId
  if (typeof modelId === 'string' && modelId) {
    return modelId
  }

  console.warn(
    `type=<${(model as object).constructor?.name ?? 'Model'}> | non-coercible Model: missing 'model_id'; dropping field`,
  )
  return null
}

/**
 * Coerce `model` via {@link serializeModel} and write it onto `out.model` if non-null.
 *
 * Centralizes the `toJSON` idiom shared by the experiment and every model-aware
 * strategy: when `serializeModel` drops the field (null / non-coercible Model),
 * the key stays absent so reload falls back to the experiment-level model.
 */
export function putModelField(out: Record<string, unknown>, model: Model | string | null | undefined): void {
  const modelId = serializeModel(model)
  if (modelId !== null) {
    out.model = modelId
  }
}
