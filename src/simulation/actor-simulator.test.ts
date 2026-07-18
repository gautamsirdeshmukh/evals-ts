/** Tests for ActorSimulator class. */

import type * as StrandsSdk from '@strands-agents/sdk'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { z } from 'zod'
import { Case } from '../case.js'
import { ActorProfile, ActorResponse, ActorResponseSchema } from '../types/simulation/index.js'
import { ActorSimulator } from './actor-simulator.js'
import { DEFAULT_USER_SIMULATOR_PROMPT_TEMPLATE } from './prompt-templates/actor-system-prompt.js'

// Mock the SDK Agent. Python patches `strands_evals.simulation.actor_simulator.Agent`; here we mock
// the whole SDK module and drive per-test behavior through `sdkMocks`.
const sdkMocks = vi.hoisted(() => ({
  // Each entry configures the next Agent constructed. Used by the profile-generation factory path.
  structuredOutputs: [] as unknown[],
  constructed: [] as { config: unknown }[],
  systemPrompts: [] as (string | undefined)[],
}))

vi.mock('@strands-agents/sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof StrandsSdk>()
  return {
    ...actual,
    Agent: class {
      systemPrompt: string | undefined
      constructor(config: { systemPrompt?: string } = {}) {
        sdkMocks.constructed.push({ config })
        this.systemPrompt = config.systemPrompt
        sdkMocks.systemPrompts.push(config.systemPrompt)
      }
      async invoke(): Promise<{ structuredOutput: unknown }> {
        const output = sdkMocks.structuredOutputs.shift()
        return { structuredOutput: output }
      }
    },
  }
})

beforeEach(() => {
  sdkMocks.structuredOutputs = []
  sdkMocks.constructed = []
  sdkMocks.systemPrompts = []
})

afterEach(() => {
  vi.clearAllMocks()
})

/** Fixture providing a sample actor profile. */
function sampleActorProfile(): ActorProfile {
  return new ActorProfile({
    traits: {
      expertise_level: 'beginner',
      communication_style: 'casual',
      patience_level: 'high',
    },
    context: 'A beginner user learning about travel planning.',
    actorGoal: 'Book a complete trip to Tokyo including flights and hotel.',
  })
}

/** Fixture providing a sample test case. */
function sampleCase(): Case {
  return new Case({
    input: 'I want to plan a trip to Tokyo',
    metadata: { task_description: 'Complete travel package arranged' },
  })
}

/** Build a fake Agent whose `invoke` resolves to `{ structuredOutput }`, recording call options. */
function mockAgent(structuredOutput: unknown): {
  invoke: ReturnType<typeof vi.fn>
} {
  return {
    invoke: vi.fn().mockResolvedValue({ structuredOutput }),
  }
}

describe('ActorSimulator', () => {
  test('test_actor_simulator_init', () => {
    // Test ActorSimulator initialization with profile.
    const profile = sampleActorProfile()
    const simulator = new ActorSimulator({
      actorProfile: profile,
      initialQuery: 'Hello, I need help',
      systemPromptTemplate: 'Test prompt: {actor_profile}',
      tools: null,
      model: null,
    })

    expect(simulator.actorProfile).toBe(profile)
    expect(simulator.initialQuery).toBe('Hello, I need help')
    expect(simulator.agent).not.toBeNull()
    expect(simulator.conversationHistory).toHaveLength(2) // greeting + initial query
  })

  test('test_initialize_conversation', () => {
    // Test conversation initialization creates greeting and initial query.
    const simulator = new ActorSimulator({
      actorProfile: sampleActorProfile(),
      initialQuery: 'I need help with travel',
      systemPromptTemplate: 'Test: {actor_profile}',
    })

    const history = simulator.conversationHistory
    expect(history).toHaveLength(2)
    expect(history[0]!.role).toBe('user')
    expect(ActorSimulator.INITIAL_GREETINGS.some((greeting) => history[0]!.content[0]!.text.includes(greeting))).toBe(
      true,
    )
    expect(history[1]!.role).toBe('assistant')
    expect(history[1]!.content[0]!.text).toBe('I need help with travel')
  })

  test('test_from_case_for_user_simulator', async () => {
    // Test factory method creates simulator from case.
    const mockProfile = new ActorProfile({ traits: { test: 'trait' }, context: 'Test context', actorGoal: 'Test goal' })
    // First Agent constructed is the profile agent; its invoke returns the profile.
    sdkMocks.structuredOutputs = [mockProfile]

    const simulator = await ActorSimulator.fromCaseForUserSimulator(sampleCase())

    expect(simulator.actorProfile).toBe(mockProfile)
    expect(simulator.initialQuery).toBe(sampleCase().input)
    // Once for profile gen, once for simulator
    expect(sdkMocks.constructed).toHaveLength(2)
  })

  test('test_generate_profile_from_case', async () => {
    // Test profile generation from case.
    const mockProfile = new ActorProfile({
      traits: { generated: 'trait' },
      context: 'Generated context',
      actorGoal: 'Generated goal',
    })
    sdkMocks.structuredOutputs = [mockProfile]

    const profile = await ActorSimulator.generateProfileFromCase(sampleCase())

    expect(profile).toBe(mockProfile)
    expect(sdkMocks.constructed).toHaveLength(1)
  })

  test('test_act_generates_response', async () => {
    // Test act method generates actor response.
    const simulator = new ActorSimulator({
      actorProfile: sampleActorProfile(),
      initialQuery: 'Hello',
      systemPromptTemplate: 'Test: {actor_profile}',
    })

    const mockActorResponse = new ActorResponse({
      reasoning: 'Test reasoning',
      message: 'Test response message',
      stop: false,
    })
    const agent = mockAgent(mockActorResponse)
    simulator.agent = agent as never

    const result = await simulator.act('What can I help you with?')

    expect(result.structuredOutput).toBe(mockActorResponse)
    expect((result.structuredOutput as ActorResponse).message).toBe('Test response message')
    expect(agent.invoke).toHaveBeenCalledOnce()
  })

  test('test_act_uses_actor_response_by_default', async () => {
    // Test act method uses ActorResponse schema as default structured output model.
    const simulator = new ActorSimulator({
      actorProfile: sampleActorProfile(),
      initialQuery: 'Hello',
      systemPromptTemplate: 'Test: {actor_profile}',
    })

    const agent = mockAgent(new ActorResponse({ reasoning: 'Test', message: 'Test message', stop: false }))
    simulator.agent = agent as never

    await simulator.act('Test message')

    const callOptions = agent.invoke.mock.calls[0]![1]
    expect(callOptions.structuredOutputSchema).toBe(ActorResponseSchema)
  })

  test('test_act_with_custom_structured_output_model', async () => {
    // Test act passes custom structuredOutputModel to the agent.
    const CustomOutput = z.object({
      answer: z.string(),
      confidence: z.number(),
      stop: z.boolean().default(false),
      message: z.string().nullable().default(null),
    })

    const simulator = new ActorSimulator({
      actorProfile: sampleActorProfile(),
      initialQuery: 'Hello',
      systemPromptTemplate: 'Test: {actor_profile}',
    })

    const agent = mockAgent({ answer: 'test', confidence: 0.9, stop: false, message: 'hi' })
    simulator.agent = agent as never

    const result = await simulator.act('Test message', { structuredOutputModel: CustomOutput })

    const callOptions = agent.invoke.mock.calls[0]![1]
    expect(callOptions.structuredOutputSchema).toBe(CustomOutput)
    expect((result.structuredOutput as { answer: string }).answer).toBe('test')
  })

  test('test_act_custom_model_without_stop_raises', async () => {
    // Test act raises if custom model has no stop field.
    const NoStopModel = z.object({ message: z.string().nullable().default(null) })

    const simulator = new ActorSimulator({
      actorProfile: sampleActorProfile(),
      initialQuery: 'Hello',
      systemPromptTemplate: 'Test: {actor_profile}',
    })

    await expect(simulator.act('Test message', { structuredOutputModel: NoStopModel })).rejects.toThrow(
      /must have a 'stop' field/,
    )
  })

  test('test_act_custom_model_without_message_raises', async () => {
    // Test act raises if custom model has no message field.
    const NoMessageModel = z.object({ answer: z.string().default(''), stop: z.boolean().default(false) })

    const simulator = new ActorSimulator({
      actorProfile: sampleActorProfile(),
      initialQuery: 'Hello',
      systemPromptTemplate: 'Test: {actor_profile}',
    })

    await expect(simulator.act('Test message', { structuredOutputModel: NoMessageModel })).rejects.toThrow(
      /must have a 'message' field/,
    )
  })

  test('test_has_next_returns_true_initially', () => {
    // Test has_next returns true before any turns.
    const simulator = new ActorSimulator({
      actorProfile: sampleActorProfile(),
      initialQuery: 'Hello',
      systemPromptTemplate: 'Test: {actor_profile}',
    })

    expect(simulator.hasNext()).toBe(true)
  })

  test('test_has_next_respects_max_turns', async () => {
    // Test has_next returns false after max_turns reached.
    const simulator = new ActorSimulator({
      actorProfile: sampleActorProfile(),
      initialQuery: 'Hello',
      systemPromptTemplate: 'Test: {actor_profile}',
      maxTurns: 3,
    })

    simulator.agent = {
      invoke: vi.fn().mockImplementation(async () => ({
        structuredOutput: new ActorResponse({ reasoning: 'Test', message: 'Continue', stop: false }),
      })),
    } as never

    for (let i = 0; i < 3; i += 1) {
      expect(simulator.hasNext()).toBe(true)
      await simulator.act('Test message')
    }

    expect(simulator.hasNext()).toBe(false)
  })

  test('test_has_next_detects_stop', async () => {
    // Test has_next returns false when actor signals stop.
    const simulator = new ActorSimulator({
      actorProfile: sampleActorProfile(),
      initialQuery: 'Hello',
      systemPromptTemplate: 'Test: {actor_profile}',
    })

    simulator.agent = mockAgent(new ActorResponse({ reasoning: 'Done', message: null, stop: true })) as never

    await simulator.act('Test message')
    expect(simulator.hasNext()).toBe(false)
  })

  test('test_act_sets_stop_reason_goal_completed', async () => {
    // Test act sets stop_reason to 'goal_completed' when actor signals stop.
    const simulator = new ActorSimulator({
      actorProfile: sampleActorProfile(),
      initialQuery: 'Hello',
      systemPromptTemplate: 'Test: {actor_profile}',
    })

    simulator.agent = mockAgent(new ActorResponse({ reasoning: 'Done', message: null, stop: true })) as never

    const result = await simulator.act('Test message')

    expect((result.structuredOutput as ActorResponse).stopReason).toBe('goal_completed')
  })

  test('test_act_sets_stop_reason_max_turns', async () => {
    // Test act sets stop_reason to 'max_turns' when turn cap is reached.
    const simulator = new ActorSimulator({
      actorProfile: sampleActorProfile(),
      initialQuery: 'Hello',
      systemPromptTemplate: 'Test: {actor_profile}',
      maxTurns: 1,
    })

    simulator.agent = mockAgent(new ActorResponse({ reasoning: 'r', message: 'more please', stop: false })) as never

    const result = await simulator.act('agent reply')

    expect((result.structuredOutput as ActorResponse).stop).toBe(true)
    expect((result.structuredOutput as ActorResponse).stopReason).toBe('max_turns')
  })

  test('test_act_continuing_turn_no_stop_reason', async () => {
    // Test act leaves stop_reason as null for normal continuing turns.
    const simulator = new ActorSimulator({
      actorProfile: sampleActorProfile(),
      initialQuery: 'Hello',
      systemPromptTemplate: 'Test: {actor_profile}',
    })

    simulator.agent = mockAgent(
      new ActorResponse({ reasoning: 'thinking', message: 'keep going', stop: false }),
    ) as never

    const result = await simulator.act('agent reply')

    expect((result.structuredOutput as ActorResponse).stop).toBe(false)
    expect((result.structuredOutput as ActorResponse).stopReason).toBeNull()
    expect((result.structuredOutput as ActorResponse).message).toBe('keep going')
  })

  test('test_act_custom_model_manages_stop', async () => {
    // When structuredOutputModel is provided, act() still manages stop via the stop field.
    const CustomOutput = z.object({ stop: z.boolean().default(false), message: z.string().nullable().default(null) })

    const simulator = new ActorSimulator({
      actorProfile: sampleActorProfile(),
      initialQuery: 'Hello',
      systemPromptTemplate: 'Test: {actor_profile}',
    })

    simulator.agent = mockAgent({ message: 'done', stop: true }) as never

    await simulator.act('agent reply', { structuredOutputModel: CustomOutput })

    expect(simulator.stop).toBe(true)
    expect(simulator.hasNext()).toBe(false)
  })

  test('test_act_custom_model_max_turns', async () => {
    // Custom model path still enforces max_turns.
    const CustomOutput = z.object({ stop: z.boolean().default(false), message: z.string().nullable().default(null) })

    const simulator = new ActorSimulator({
      actorProfile: sampleActorProfile(),
      initialQuery: 'Hello',
      systemPromptTemplate: 'Test: {actor_profile}',
      maxTurns: 1,
    })

    simulator.agent = mockAgent({ message: 'hi', stop: false }) as never

    await simulator.act('agent reply', { structuredOutputModel: CustomOutput })

    expect(simulator.stop).toBe(true)
    expect(simulator.hasNext()).toBe(false)
  })

  test('test_system_prompt_template_none_uses_default', () => {
    // When systemPromptTemplate is null, the default template is rendered with the profile.
    const profile = sampleActorProfile()
    const simulator = new ActorSimulator({ actorProfile: profile, initialQuery: 'Hello' })

    const expected = DEFAULT_USER_SIMULATOR_PROMPT_TEMPLATE.replace(
      '{actor_profile}',
      pythonReprDict(profile.modelDump()),
    )
    expect((simulator.agent as unknown as { systemPrompt: string }).systemPrompt).toBe(expected)
  })

  test('test_system_prompt_template_prerendered_passes_through', () => {
    // A template with no {actor_profile} placeholder is passed through verbatim.
    const prerendered = 'You are simulating Alice, a beginner user. Keep replies short.'

    const simulator = new ActorSimulator({
      actorProfile: sampleActorProfile(),
      initialQuery: 'Hello',
      systemPromptTemplate: prerendered,
    })

    expect((simulator.agent as unknown as { systemPrompt: string }).systemPrompt).toBe(prerendered)
  })

  test('test_system_prompt_contains_stop_instruction', () => {
    // Default prompt instructs the actor to set stop=true.
    const simulator = new ActorSimulator({ actorProfile: sampleActorProfile(), initialQuery: 'Hello' })

    expect((simulator.agent as unknown as { systemPrompt: string }).systemPrompt).toContain('stop=true')
  })

  test('test_explicit_template_overrides_default', () => {
    // Explicit systemPromptTemplate is used instead of the default.
    const profile = sampleActorProfile()
    const custom = 'Custom prompt for {actor_profile}'
    const simulator = new ActorSimulator({
      actorProfile: profile,
      initialQuery: 'Hello',
      systemPromptTemplate: custom,
    })

    expect((simulator.agent as unknown as { systemPrompt: string }).systemPrompt).toBe(
      custom.replace('{actor_profile}', pythonReprDict(profile.modelDump())),
    )
  })

  test('test_init_structured_output_model_used_by_act', async () => {
    // structuredOutputModel set at init is used as default for act().
    const CustomOutput = z.object({
      stop: z.boolean().default(false),
      message: z.string().nullable().default(null),
      extra: z.string().default('default'),
    })

    const simulator = new ActorSimulator({
      actorProfile: sampleActorProfile(),
      initialQuery: 'Hello',
      systemPromptTemplate: 'Test: {actor_profile}',
      structuredOutputModel: CustomOutput,
    })

    const agent = mockAgent({ message: 'hi', stop: false })
    simulator.agent = agent as never

    await simulator.act('agent reply')

    const callOptions = agent.invoke.mock.calls[0]![1]
    expect(callOptions.structuredOutputSchema).toBe(CustomOutput)
  })

  test('test_init_structured_output_model_overridden_per_call', async () => {
    // Per-call structuredOutputModel overrides the init-level default.
    const InitModel = z.object({ stop: z.boolean().default(false), message: z.string().nullable().default(null) })
    const CallModel = z.object({
      stop: z.boolean().default(false),
      message: z.string().nullable().default(null),
      priority: z.number().default(0),
    })

    const simulator = new ActorSimulator({
      actorProfile: sampleActorProfile(),
      initialQuery: 'Hello',
      systemPromptTemplate: 'Test: {actor_profile}',
      structuredOutputModel: InitModel,
    })

    const agent = mockAgent({ message: 'hi', stop: false })
    simulator.agent = agent as never

    await simulator.act('agent reply', { structuredOutputModel: CallModel })

    const callOptions = agent.invoke.mock.calls[0]![1]
    expect(callOptions.structuredOutputSchema).toBe(CallModel)
  })

  test('test_init_structured_output_model_validates_stop_field', () => {
    // Init raises if structuredOutputModel has no stop field.
    const NoStopModel = z.object({ message: z.string().nullable().default(null) })

    expect(
      () =>
        new ActorSimulator({
          actorProfile: sampleActorProfile(),
          initialQuery: 'Hello',
          systemPromptTemplate: 'Test: {actor_profile}',
          structuredOutputModel: NoStopModel,
        }),
    ).toThrow(/must have a 'stop' field/)
  })

  test('test_init_structured_output_model_validates_message_field', () => {
    // Init raises if structuredOutputModel has no message field.
    const NoMessageModel = z.object({ answer: z.string().default(''), stop: z.boolean().default(false) })

    expect(
      () =>
        new ActorSimulator({
          actorProfile: sampleActorProfile(),
          initialQuery: 'Hello',
          systemPromptTemplate: 'Test: {actor_profile}',
          structuredOutputModel: NoMessageModel,
        }),
    ).toThrow(/must have a 'message' field/)
  })

  test('test_init_rejects_non_str_initial_query', () => {
    // v1 only supports `str` initial_query; other variants raise.
    expect(
      () =>
        new ActorSimulator({
          actorProfile: sampleActorProfile(),
          initialQuery: [{ text: 'hi' }],
          systemPromptTemplate: 'Test: {actor_profile}',
        }),
    ).toThrow(/initial_query must be a str/)
  })

  test('test_from_case_rejects_non_str_case_input', async () => {
    // v1 only supports `str` case.input; profile generation never runs for other variants.
    const evaluationCase = new Case({ input: [{ text: 'hi' }] })
    await expect(ActorSimulator.fromCaseForUserSimulator(evaluationCase)).rejects.toThrow(/initial_query must be a str/)
    expect(sdkMocks.constructed).toHaveLength(0)
  })

  test('test_actor_response_rejects_list_message', () => {
    // v1 only supports `str | None` for ActorResponse.message; list[ContentBlock] raises.
    expect(() => new ActorResponse({ reasoning: 'r', message: [{ text: 'hi' }], stop: false })).toThrow(
      /must be a str or None in v1/,
    )
  })
})

/**
 * Render a dict the way Python's `str(dict)` does, so the expected system prompt matches the
 * simulator's rendering. Kept in sync with `pythonReprDict` in actor-simulator.ts.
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
