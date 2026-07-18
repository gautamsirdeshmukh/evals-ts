import { Agent, type AgentResult, type Model } from '@strands-agents/sdk'
import { z } from 'zod'
import type { Case } from '../case.js'
import type { ActorProfile } from '../types/simulation/index.js'
import { ActorProfileSchema, ActorResponseSchema } from '../types/simulation/index.js'
import { DEFAULT_USER_PROFILE_SCHEMA } from './profiles/actor-profile.js'
import { ACTOR_PROFILE_PROMPT_TEMPLATE } from './prompt-templates/actor-profile-extraction.js'
import { DEFAULT_USER_SIMULATOR_PROMPT_TEMPLATE } from './prompt-templates/actor-system-prompt.js'
import { getConversationGoalCompletion } from './tools/goal-completion.js'

/** A structured output schema for the actor simulator, requiring `message` and `stop` fields. */
export type ActorOutputSchema = z.ZodType

/** A conversation message in Strands format. */
interface ConversationMessage {
  role: 'user' | 'assistant'
  content: { text: string }[]
}

/**
 * Validate that an initial query is a `str` for v1.
 *
 * The signature accepts a broader type for forward compatibility with Strands,
 * but v1 only supports the `str` variant. Other variants raise so callers don't
 * silently get the wrong behavior.
 */
function requireStrInitialQuery(initialQuery: unknown): string {
  if (typeof initialQuery !== 'string') {
    throw new TypeError(
      `initial_query must be a str in v1; got ${typeof initialQuery}. ` +
        'The type is annotated as AgentInput for forward compatibility, but only ' +
        'str is supported today. Support for other AgentInput variants is planned.',
    )
  }
  return initialQuery
}

/** Validate that a structured output schema has the required `message` and `stop` fields. */
function validateOutputModel(model: z.ZodType): void {
  const jsonSchema = z.toJSONSchema(model) as { properties?: Record<string, unknown> }
  const properties = jsonSchema.properties ?? {}
  if (!('message' in properties)) {
    throw new Error("structured_output_model must have a 'message' field.")
  }
  if (!('stop' in properties)) {
    throw new Error("structured_output_model must have a 'stop' field.")
  }
}

export interface ActorSimulatorOptions {
  actorProfile: ActorProfile
  initialQuery: unknown
  systemPromptTemplate?: string | null
  tools?: unknown[] | null
  model?: Model | string | null
  maxTurns?: number
  structuredOutputModel?: z.ZodType | null
}

/**
 * Simulates an actor in multi-turn conversations for agent evaluation.
 *
 * ActorSimulator wraps a Strands Agent configured to behave as a specific actor
 * (typically a user) in conversation scenarios. It maintains conversation history,
 * generates contextually appropriate responses, and can assess goal completion.
 *
 * @property agent The underlying Strands Agent configured with actor behavior.
 * @property actorProfile The actor's profile containing traits, context, and goal.
 * @property initialQuery The actor's first query in the conversation.
 * @property conversationHistory List of conversation messages in Strands format.
 * @property modelId Model identifier for the underlying agent.
 */
export class ActorSimulator {
  static readonly INITIAL_GREETINGS = [
    'hi! how can I help you today?',
    'hello! what can I assist you with?',
    'hi there! how may I help you?',
    'good day! what can I do for you?',
    'hello! what would you like to know?',
  ]

  actorProfile: ActorProfile
  initialQuery: string
  conversationHistory: ConversationMessage[] = []
  modelId: Model | string | null
  stop = false
  agent: Agent
  private turnCount = 0
  private readonly maxTurns: number
  private readonly structuredOutputModel: z.ZodType

  /**
   * Create an ActorSimulator configured as a user simulator from a test case.
   *
   * Generates a realistic user profile and goal from case.input and optionally
   * case.metadata["task_description"], then configures the simulator with
   * user-specific defaults. If you already have a profile, use the constructor directly.
   */
  static async fromCaseForUserSimulator(
    evaluationCase: Case,
    options: {
      systemPromptTemplate?: string | null
      tools?: unknown[] | null
      model?: Model | string | null
      maxTurns?: number
    } = {},
  ): Promise<ActorSimulator> {
    requireStrInitialQuery(evaluationCase.input)
    const actorProfile = await ActorSimulator.generateProfileFromCase(evaluationCase)

    return new ActorSimulator({
      actorProfile,
      initialQuery: evaluationCase.input,
      systemPromptTemplate: options.systemPromptTemplate ?? null,
      tools: options.tools ?? null,
      model: options.model ?? null,
      maxTurns: options.maxTurns ?? 10,
    })
  }

  /**
   * Generate user profile from case.
   *
   * Uses case.input and optionally case.metadata["task_description"] if present.
   */
  static async generateProfileFromCase(evaluationCase: Case): Promise<ActorProfile> {
    const initialQuery = evaluationCase.input
    const taskDescription = evaluationCase.metadata
      ? String(
          (evaluationCase.metadata as Record<string, unknown>).taskDescription ??
            (evaluationCase.metadata as Record<string, unknown>).task_description ??
            '',
        )
      : ''

    const profilePrompt = ACTOR_PROFILE_PROMPT_TEMPLATE.replace('{initial_query}', String(initialQuery))
      .replace('{task_description}', taskDescription)
      .replace('{example}', JSON.stringify(DEFAULT_USER_PROFILE_SCHEMA, null, 2))
    const profileAgent = new Agent({ printer: false } as never)
    const result = await profileAgent.invoke(profilePrompt, { structuredOutputSchema: ActorProfileSchema } as never)
    return result.structuredOutput as unknown as ActorProfile
  }

  constructor(options: ActorSimulatorOptions) {
    this.actorProfile = options.actorProfile
    this.initialQuery = requireStrInitialQuery(options.initialQuery)
    this.conversationHistory = []
    this.modelId = options.model ?? null
    this.stop = false
    this.turnCount = 0
    this.maxTurns = options.maxTurns ?? 10
    this.structuredOutputModel = options.structuredOutputModel ?? ActorResponseSchema

    if (options.structuredOutputModel != null) {
      validateOutputModel(options.structuredOutputModel)
    }

    let systemPromptTemplate = options.systemPromptTemplate ?? null
    if (systemPromptTemplate === null) {
      systemPromptTemplate = DEFAULT_USER_SIMULATOR_PROMPT_TEMPLATE
    }

    let systemPrompt: string
    if (systemPromptTemplate.includes('{actor_profile}')) {
      systemPrompt = systemPromptTemplate.replace('{actor_profile}', pythonReprDict(this.actorProfile.modelDump()))
    } else {
      systemPrompt = systemPromptTemplate
    }

    const allTools: unknown[] = [getConversationGoalCompletion]
    if (options.tools) {
      allTools.push(...options.tools)
    }

    this.initializeConversation()

    this.agent = new Agent({
      systemPrompt,
      messages: this.conversationHistory,
      tools: allTools,
      model: this.modelId ?? undefined,
      printer: false,
    } as never)
  }

  /** Initialize the conversation history with a greeting and initial query. */
  private initializeConversation(): void {
    const selectedGreeting =
      ActorSimulator.INITIAL_GREETINGS[Math.floor(Math.random() * ActorSimulator.INITIAL_GREETINGS.length)]!
    this.conversationHistory.push({ role: 'user', content: [{ text: selectedGreeting }] })
    this.conversationHistory.push({ role: 'assistant', content: [{ text: this.initialQuery.trim() }] })
  }

  /**
   * Generate the next actor message in the conversation.
   *
   * Processes the agent's message and generates a contextually appropriate
   * response from the actor's perspective. The response is returned as an
   * `AgentResult` whose `structuredOutput` is an `ActorResponse` (or the
   * caller-provided `structuredOutputModel`).
   *
   * The provided model must have `message` and `stop` fields.
   * An error is raised if either is missing.
   */
  async act(agentMessage: string, options: { structuredOutputModel?: z.ZodType } = {}): Promise<AgentResult> {
    const model = options.structuredOutputModel ?? this.structuredOutputModel
    validateOutputModel(model)

    const response = await this.agent.invoke(agentMessage.trim(), { structuredOutputSchema: model } as never)
    this.turnCount += 1

    const result = response.structuredOutput as {
      stop?: boolean
      stopReason?: string | null
    }

    if (result.stop) {
      this.stop = true
      if ('stopReason' in result) result.stopReason = 'goal_completed'
    } else if (this.turnCount >= this.maxTurns) {
      result.stop = true
      this.stop = true
      if ('stopReason' in result) result.stopReason = 'max_turns'
    }

    return response
  }

  /**
   * Check if the conversation should continue.
   *
   * Returns false if the actor signalled stop or if the maximum number of
   * turns has been reached.
   */
  hasNext(): boolean {
    return !this.stop
  }
}

/** Alias for backward compatibility. */
export { ActorSimulator as UserSimulator }

/**
 * Render a dict the way Python's `str(dict)` does, so the rendered system prompt matches the Python
 * simulator byte-for-byte (single quotes, `True`/`False`/`None`).
 */
function pythonReprDict(value: unknown): string {
  if (value === null || value === undefined) return 'None'
  if (typeof value === 'boolean') return value ? 'True' : 'False'
  if (typeof value === 'number') return String(value)
  if (typeof value === 'string') return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`
  if (Array.isArray(value)) return `[${value.map(pythonReprDict).join(', ')}]`
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).map(
      ([key, item]) => `${pythonReprDict(key)}: ${pythonReprDict(item)}`,
    )
    return `{${entries.join(', ')}}`
  }
  return String(value)
}
