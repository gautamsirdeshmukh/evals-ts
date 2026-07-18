/**
 * Chaos effect definitions.
 *
 * Effects are first-class parameterized classes organized in a hierarchy:
 *     ChaosEffect → ToolEffect → concrete effects (Timeout, NetworkError, etc.)
 *
 * Each concrete effect carries only the parameters meaningful to it.
 * The `hook` field indicates whether the effect fires pre-tool-call
 * (error effects) or post-tool-call (corruption effects).
 *
 * Each concrete effect has an `effectType` discriminator field for
 * discriminated-union serialization, ensuring full round-trip fidelity.
 */

/** Whether an effect fires pre-call ("pre") or post-call ("post"). */
export type ChaosHook = 'pre' | 'post'

/**
 * Base for all chaos effects.
 *
 * @property hook Whether this effect fires pre-call ("pre") or post-call ("post").
 */
export abstract class ChaosEffect {
  abstract readonly hook: ChaosHook
  abstract readonly effectType: string
  /** Apply the chaos effect to the given context and return the result. */
  abstract apply(value?: unknown): unknown
  abstract toJSON(): Record<string, unknown>
}

/**
 * Effect that operates at the tool invocation boundary.
 *
 * This intermediate class enables type-based dispatch so the plugin can
 * distinguish tool-level effects from other planned effect categories
 * (e.g., upcoming ``ModelEffect`` for LLM input and output chaos injection).
 */
export abstract class ToolEffect extends ChaosEffect {}

/** Shared base for the pre-hook error effects (all cancel the tool call). */
abstract class ErrorEffect extends ToolEffect {
  override readonly hook = 'pre' as const
  abstract override readonly effectType: string
  readonly errorMessage: string

  protected constructor(errorMessage: string) {
    super()
    this.errorMessage = errorMessage
  }

  /** Return the error message to cancel the tool call with. */
  apply(): string {
    return this.errorMessage
  }

  toJSON(): Record<string, unknown> {
    return { effect_type: this.effectType, error_message: this.errorMessage }
  }
}

// ---------------------------------------------------------------------------
// Pre-hook effects: cancel the tool call before execution
// ---------------------------------------------------------------------------

/**
 * Simulates a tool call timeout.
 *
 * The tool call is cancelled before execution with a timeout error message.
 */
export class Timeout extends ErrorEffect {
  readonly effectType = 'timeout'

  constructor(options: { errorMessage?: string } = {}) {
    super(options.errorMessage ?? 'Tool call timed out')
  }
}

/**
 * Simulates a network error during tool invocation.
 *
 * The tool call is cancelled before execution with a network error message.
 */
export class NetworkError extends ErrorEffect {
  readonly effectType = 'network_error'

  constructor(options: { errorMessage?: string } = {}) {
    super(options.errorMessage ?? 'Network unreachable')
  }
}

/**
 * Simulates a tool execution failure.
 *
 * The tool call is cancelled before execution with an execution error message.
 */
export class ExecutionError extends ErrorEffect {
  readonly effectType = 'execution_error'

  constructor(options: { errorMessage?: string } = {}) {
    super(options.errorMessage ?? 'Tool execution failed')
  }
}

/**
 * Simulates a tool input validation failure.
 *
 * The tool call is cancelled before execution with a validation error message.
 */
export class ValidationError extends ErrorEffect {
  readonly effectType = 'validation_error'

  constructor(options: { errorMessage?: string } = {}) {
    super(options.errorMessage ?? 'Tool input validation failed')
  }
}

// ---------------------------------------------------------------------------
// Post-hook effects: corrupt the tool response after execution
// ---------------------------------------------------------------------------

/**
 * Truncates string values in the tool response.
 *
 * The tool executes normally, but string fields in the response are
 * truncated to at most `maxLength` characters.
 */
export class TruncateFields extends ToolEffect {
  readonly hook = 'post' as const
  readonly effectType = 'truncate_fields'
  readonly maxLength: number

  constructor(options: { maxLength?: number } = {}) {
    super()
    this.maxLength = options.maxLength ?? 10
    if (!Number.isInteger(this.maxLength) || this.maxLength < 0) {
      throw new RangeError('maxLength must be a non-negative integer')
    }
  }

  /** Truncate string values to maxLength. */
  apply(value?: unknown): unknown {
    if (!isPlainObject(value)) return value
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        typeof item === 'string' ? item.slice(0, this.maxLength) : isPlainObject(item) ? this.apply(item) : item,
      ]),
    )
  }

  toJSON(): Record<string, unknown> {
    return { effect_type: this.effectType, max_length: this.maxLength }
  }
}

/**
 * Removes a fraction of fields from the tool response.
 *
 * The tool executes normally, but a portion of the response fields
 * are deleted. Always removes at least 1 field when called.
 */
export class RemoveFields extends ToolEffect {
  readonly hook = 'post' as const
  readonly effectType = 'remove_fields'
  readonly removeRatio: number

  constructor(options: { removeRatio?: number } = {}) {
    super()
    this.removeRatio = options.removeRatio ?? 0.5
    assertRatio(this.removeRatio, 'removeRatio')
  }

  /** Remove a fraction of fields from the response. */
  apply(value?: unknown): unknown {
    if (!isPlainObject(value)) return value
    const keys = Object.keys(value)
    if (keys.length === 0) return value
    const removeCount = Math.max(1, Math.ceil(keys.length * this.removeRatio))
    shuffle(keys)
    const removed = new Set(keys.slice(0, removeCount))
    return Object.fromEntries(Object.entries(value).filter(([key]) => !removed.has(key)))
  }

  toJSON(): Record<string, unknown> {
    return { effect_type: this.effectType, remove_ratio: this.removeRatio }
  }
}

/**
 * Replaces a fraction of values with garbage data.
 *
 * The tool executes normally, but a portion of the response values
 * are replaced with wrong types or nonsense data. Always corrupts at
 * least 1 field when called.
 */
export class CorruptValues extends ToolEffect {
  static readonly corruptions: unknown[] = [null, 99999, '', true, [], 'CORRUPTED_DATA']
  readonly hook = 'post' as const
  readonly effectType = 'corrupt_values'
  readonly corruptRatio: number

  constructor(options: { corruptRatio?: number } = {}) {
    super()
    this.corruptRatio = options.corruptRatio ?? 0.5
    assertRatio(this.corruptRatio, 'corruptRatio')
  }

  /** Replace a fraction of values with wrong types or garbage data. */
  apply(value?: unknown): unknown {
    if (!isPlainObject(value)) return value
    const keys = Object.keys(value)
    if (keys.length === 0) return value
    const corruptCount = Math.max(1, Math.ceil(keys.length * this.corruptRatio))
    shuffle(keys)
    const corrupted = new Set(keys.slice(0, corruptCount))
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => {
        if (!corrupted.has(key)) return [key, isPlainObject(item) ? this.apply(item) : item]
        const candidates = CorruptValues.corruptions.filter(
          (candidate) => JSON.stringify(candidate) !== JSON.stringify(item),
        )
        return [key, candidates[Math.floor(Math.random() * candidates.length)] ?? 'CORRUPTED_DATA']
      }),
    )
  }

  toJSON(): Record<string, unknown> {
    return { effect_type: this.effectType, corrupt_ratio: this.corruptRatio }
  }
}

// ---------------------------------------------------------------------------
// Discriminated union type for serialization
// ---------------------------------------------------------------------------

/**
 * Discriminated union of all concrete tool effects.
 *
 * Used in ChaosCase.effects to ensure full round-trip serialization fidelity
 * with toJSON() / effectFromJSON().
 */
export type ToolEffectUnion =
  Timeout | NetworkError | ExecutionError | ValidationError | TruncateFields | RemoveFields | CorruptValues

/**
 * Reconstruct a concrete tool effect from its serialized form.
 *
 * Mirrors Pydantic's discriminated-union `model_validate`: dispatches on the
 * `effect_type` discriminator. Tolerates both snake_case (wire format) and
 * camelCase keys.
 */
export function effectFromJSON(value: Record<string, any>): ToolEffectUnion {
  switch (value.effectType ?? value.effect_type) {
    case 'timeout':
      return new Timeout({ errorMessage: value.errorMessage ?? value.error_message })
    case 'network_error':
      return new NetworkError({ errorMessage: value.errorMessage ?? value.error_message })
    case 'execution_error':
      return new ExecutionError({ errorMessage: value.errorMessage ?? value.error_message })
    case 'validation_error':
      return new ValidationError({ errorMessage: value.errorMessage ?? value.error_message })
    case 'truncate_fields':
      return new TruncateFields({ maxLength: value.maxLength ?? value.max_length })
    case 'remove_fields':
      return new RemoveFields({ removeRatio: value.removeRatio ?? value.remove_ratio })
    case 'corrupt_values':
      return new CorruptValues({ corruptRatio: value.corruptRatio ?? value.corrupt_ratio })
    default:
      throw new TypeError(`Unknown tool effect type '${String(value.effectType ?? value.effect_type)}'`)
  }
}

export function isPlainObject(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function assertRatio(value: number, name: string): void {
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new RangeError(`${name} must be between 0 and 1`)
  }
}

function shuffle(values: string[]): void {
  for (let index = values.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(Math.random() * (index + 1))
    ;[values[index], values[swap]] = [values[swap]!, values[index]!]
  }
}
