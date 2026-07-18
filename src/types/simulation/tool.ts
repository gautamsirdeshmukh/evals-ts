import { z } from 'zod'

/** A registered callable tool function. Typed loosely because simulator tools are plain callbacks. */
type ToolCallable = (...args: never[]) => unknown

/**
 * Represents a registered function tool in the simulator.
 *
 * @property name Name of the tool for identification and registration.
 * @property function Function callable (excluded from serialization).
 * @property outputSchema schema for output (excluded from serialization).
 * @property initialStateDescription Initial state description for the tool's context.
 * @property shareStateId Optional shared state ID for sharing state between tools.
 */
export class RegisteredTool {
  name: string
  function: ToolCallable | null
  outputSchema: z.ZodType | null
  initialStateDescription: string | null
  shareStateId: string | null

  constructor(options: {
    name: string
    function?: ToolCallable | null
    outputSchema?: z.ZodType | null
    initialStateDescription?: string | null
    shareStateId?: string | null
  }) {
    this.name = options.name
    this.function = options.function ?? null
    this.outputSchema = options.outputSchema ?? null
    this.initialStateDescription = options.initialStateDescription ?? null
    this.shareStateId = options.shareStateId ?? null
  }
}

/** Zod schema for the default tool response. */
export const DefaultToolResponseSchema = z.object({
  response: z.string().default('').describe("The tool's response message or result"),
})

export type DefaultToolResponse = z.infer<typeof DefaultToolResponseSchema>
