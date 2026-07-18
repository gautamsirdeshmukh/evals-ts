import { z } from 'zod'

/** Zod schema for {@link ActorProfile}, used as an LLM structured-output schema. */
export const ActorProfileSchema = z.object({
  traits: z.record(z.string(), z.unknown()).describe('Actor traits for simulation'),
  context: z.string().describe('Supplementary actor background details'),
  actorGoal: z
    .string()
    .describe(
      'What the actor ultimately wants to achieve in this interaction - ' +
        "should be specific, actionable, and written from the actor's perspective",
    ),
})

/**
 * Profile for actor simulation.
 *
 * @property traits Dictionary of actor characteristics and attributes.
 * @property context Supplementary background information about the actor.
 * @property actorGoal What the actor ultimately wants to achieve in the interaction.
 */
export class ActorProfile {
  traits: Record<string, unknown>
  context: string
  actorGoal: string

  static readonly schema = ActorProfileSchema

  constructor(options: { traits: Record<string, unknown>; context: string; actorGoal: string }) {
    this.traits = options.traits
    this.context = options.context
    this.actorGoal = options.actorGoal
  }

  /** Serialize to a snake_case dict, matching Pydantic's `model_dump`. */
  modelDump(): Record<string, unknown> {
    return { traits: this.traits, context: this.context, actor_goal: this.actorGoal }
  }
}

/**
 * Default structured response from the actor simulator.
 *
 * Used as the LLM structured-output schema for `ActorSimulator.act` when no
 * custom `structuredOutputModel` is provided. The LLM fills `reasoning`,
 * `stop`, and `message`. The simulator fills `stopReason` after the LLM call.
 *
 * @property reasoning Internal reasoning process for the response.
 * @property stop `true` when the actor signals the conversation should end.
 * @property message The actual message content from the actor. `null` when `stop=true`.
 * @property stopReason Why the conversation ended. One of `"goal_completed"`,
 *   `"max_turns"`, or `null` while ongoing. Populated by the simulator
 *   after the LLM call.
 */
export class ActorResponse {
  reasoning: string
  stop: boolean
  message: string | null
  stopReason: string | null

  constructor(options: {
    reasoning: string
    stop?: boolean
    message?: string | Record<string, unknown>[] | null
    stopReason?: string | null
  }) {
    this.reasoning = options.reasoning
    this.stop = options.stop ?? false
    // v1 only supports `str | None`; `list[ContentBlock]` raises so the structured-output retry
    // path can recover when an LLM emits a list.
    if (Array.isArray(options.message)) {
      throw new Error(
        'ActorResponse.message must be a str or None in v1; got list[ContentBlock]. ' +
          'The annotation includes list[ContentBlock] for forward compatibility, but multimodal ' +
          'simulator output is not yet supported.',
      )
    }
    this.message = options.message ?? null
    this.stopReason = options.stopReason ?? null
  }
}

/** Zod schema for {@link ActorResponse}, used as the default LLM structured-output schema. */
export const ActorResponseSchema = z.object({
  reasoning: z.string().describe("Reasoning for the actor's response"),
  stop: z
    .boolean()
    .default(false)
    .describe('Set to true when the conversation goal is met or the conversation should end.'),
  message: z
    .string()
    .nullable()
    .default(null)
    .describe("The actor's next message to the agent. Provide when stop=false; set to null when stop=true."),
  stopReason: z.string().nullable().default(null),
})
