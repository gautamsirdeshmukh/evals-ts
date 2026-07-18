import { Agent, type Model } from '@strands-agents/sdk'
import { z } from 'zod'
import { DefaultToolResponseSchema, RegisteredTool } from '../types/simulation/tool.js'
import { TOOL_RESPONSE_PROMPT_TEMPLATE } from './prompt-templates/tool-response-generation.js'

/** A cached tool call record. */
interface ToolCallRecord {
  tool_name: string
  response: unknown
  timestamp: string
  parameters: unknown
}

/** State stored per state key. */
interface SimulationState {
  initial_state?: string
  previous_calls: ToolCallRecord[]
}

/**
 * State registry for managing shared state between tool simulators.
 * Organized by state_key to isolate state between different tools or shared state groups.
 *
 * The registry automatically maintains a bounded cache of tool calls per state key.
 * The maximum number of tool calls stored is configurable via max_tool_call_cache_size parameter.
 *
 * @property maxToolCallCacheSize Maximum number of tool calls to store per state key.
 */
export class StateRegistry {
  readonly maxToolCallCacheSize: number
  private readonly states = new Map<string, SimulationState>()

  /**
   * Initialize state registry.
   *
   * Creates an empty state dictionary to track tool calls and responses
   * across different simulation sessions. Tool call cache is automatically
   * bounded to prevent excessive memory usage.
   *
   * @param maxToolCallCacheSize Maximum number of tool calls to store per state key.
   *   Older calls are automatically evicted when limit is exceeded. Default is 20.
   */
  constructor(maxToolCallCacheSize = 20) {
    this.maxToolCallCacheSize = maxToolCallCacheSize
  }

  /**
   * Initialize state based on the provided description.
   *
   * This method pre-seeds the state with an initial description that will be
   * included in all subsequent LLM prompts, allowing the simulator to have
   * context about pre-existing data or system state.
   *
   * @param initialStateDescription Description of the initial state.
   * @param stateKey Key for the state in the registry (typically tool_name or share_state_id).
   */
  initializeStateViaDescription(initialStateDescription: string, stateKey: string): void {
    if (!this.states.has(stateKey)) {
      this.states.set(stateKey, { initial_state: initialStateDescription, previous_calls: [] })
    }
    // else: state already initialized; skip re-initialization.
  }

  /**
   * Get state for a specific tool or shared state group.
   *
   * @param stateKey Key for the state (tool_name or share_state_id).
   * @returns State dictionary containing previous_calls.
   */
  getState(stateKey: string): SimulationState {
    if (stateKey === null || stateKey === undefined) {
      throw new Error('Value of state_key is required.')
    }

    // Access will create the default state automatically.
    const state = this.ensureState(stateKey)

    // Return a copy for JSON serialization compatibility.
    return structuredClone(state)
  }

  /**
   * Cache a tool call in the tool's state key.
   *
   * @param toolName Name of the tool being called.
   * @param stateKey Key for the state (tool_name or share_state_id).
   * @param responseData Response from the tool call.
   * @param parameters Function parameters.
   * @returns Updated state dictionary.
   */
  cacheToolCall(toolName: string, stateKey: string, responseData: unknown, parameters: unknown): SimulationState {
    // Access the actual state storage (not converted copy)
    const state = this.ensureState(stateKey)
    const timestamp = formatSimulationTimestamp(new Date())

    const callRecord: ToolCallRecord = {
      tool_name: toolName,
      response: responseData,
      timestamp,
      parameters,
    }

    // Append with automatic FIFO eviction when cache is full
    state.previous_calls.push(callRecord)
    if (state.previous_calls.length > this.maxToolCallCacheSize) {
      state.previous_calls.splice(0, state.previous_calls.length - this.maxToolCallCacheSize)
    }
    return this.getState(stateKey)
  }

  /**
   * Clear state for a specific tool or shared state group.
   *
   * @param stateKey Key for the state to clear.
   */
  clearState(stateKey: string): void {
    this.states.delete(stateKey)
  }

  private ensureState(stateKey: string): SimulationState {
    let state = this.states.get(stateKey)
    if (!state) {
      state = { previous_calls: [] }
      this.states.set(stateKey, state)
    }
    return state
  }
}

export interface ToolSimulatorOptions {
  stateRegistry?: StateRegistry | null
  model?: Model | string | null
  maxToolCallCacheSize?: number
  tools?: unknown[] | null
}

export interface SimulatedToolOptions {
  outputSchema?: z.ZodType | null
  name?: string | null
  shareStateId?: string | null
  initialStateDescription?: string | null
}

/**
 * Simulates tool behavior with decorator-based registration system for agent evaluation.
 *
 * ToolSimulator provides a decorator for tools and maintains a registry of all
 * registered tools. It can be configured to override tool behavior for simulation purposes,
 * enabling controlled testing scenarios.
 *
 * The simulator automatically maintains a bounded cache of tool calls for context.
 * The maximum number of tool calls stored per state key is configurable via
 * maxToolCallCacheSize parameter (default: 20).
 *
 * @property stateRegistry Registry for maintaining tool state across calls.
 * @property model Provider for running inference or model identifier for Bedrock.
 */
export class ToolSimulator {
  readonly stateRegistry: StateRegistry
  readonly model: Model | string | null
  readonly tools: unknown[]
  readonly _registered_tools: Map<string, RegisteredTool> = new Map()

  /**
   * Initialize a ToolSimulator instance. Returns a Proxy so registered tools can be accessed as
   * attributes (`simulator.myTool(...)`), mirroring Python's `__getattr__`.
   *
   * @param options.stateRegistry Registry for maintaining tool state. If not provided,
   *   a new StateRegistry will be created with maxToolCallCacheSize.
   * @param options.model Provider for running inference or a string model-id for Bedrock.
   * @param options.maxToolCallCacheSize Maximum number of tool calls to store per state key.
   *   Only used when creating a new StateRegistry. Default is 20.
   * @param options.tools Optional list of tools to provide to the internal simulation agent.
   *   Defaults to an empty list.
   */
  constructor(options: ToolSimulatorOptions = {}) {
    this.model = options.model ?? null
    this.tools = options.tools ?? []
    this.stateRegistry = options.stateRegistry ?? new StateRegistry(options.maxToolCallCacheSize ?? 20)

    // Allow direct access to registered tools as attributes, mirroring Python's __getattr__.
    return new Proxy(this, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && !(prop in target)) {
          // __getattr__ only fires for otherwise-missing attributes.
          const registeredTool = target._registered_tools.get(prop)
          if (registeredTool) {
            const wrapper = target.createToolWrapper(registeredTool)
            return (...args: unknown[]) => wrapper(args.length === 1 ? args[0] : args)
          }
          // Mirror Python raising AttributeError for unknown attributes. Skip well-known symbols and
          // property probes (e.g. `then`, promise/inspection hooks) so the object stays usable.
          if (!isInternalProbe(prop)) {
            throw new Error(`Tool '${prop}' not found in registered tools`)
          }
        }
        return Reflect.get(target, prop, receiver)
      },
    })
  }

  /** Create a simulation wrapper callback for a registered tool. */
  private createToolWrapper(registeredTool: RegisteredTool): (parameters: unknown) => Promise<unknown> {
    return async (parameters: unknown) => {
      const stateKey = registeredTool.shareStateId || registeredTool.name
      const parametersString = JSON.stringify(parameters, null, 2)
      return this.callTool(registeredTool, parametersString, stateKey)
    }
  }

  /** Tool simulation agent creation and response generation. */
  private simulateToolCall(prompt: string, outputSchema?: z.ZodType): Promise<unknown> {
    const agent = new Agent({ tools: this.tools, model: this.model ?? undefined, printer: false } as never)
    return agent.invoke(prompt, (outputSchema ? { structuredOutputSchema: outputSchema } : undefined) as never)
  }

  /** Parse tool simulation agent response, trying to extract JSON first, falling back to wrapping in result. */
  private parseSimulatedResponse(result: unknown): unknown {
    const responseText = String(result) || 'No response'
    try {
      return JSON.parse(responseText)
    } catch {
      return { result: responseText }
    }
  }

  /** Simulate a tool invocation and return the response. */
  private async callTool(registeredTool: RegisteredTool, parametersString: string, stateKey: string): Promise<unknown> {
    // Get input schema (best-effort; the simulated tool has no strict input schema in TS)
    const inputSchema = JSON.stringify({}, null, 2)

    // Get output schema as JSON string (output_schema is mandatory)
    const outputSchema = registeredTool.outputSchema ?? DefaultToolResponseSchema
    const outputSchemaString = JSON.stringify(z.toJSONSchema(outputSchema), null, 2)

    const currentState = this.stateRegistry.getState(stateKey)

    const prompt = TOOL_RESPONSE_PROMPT_TEMPLATE.replace('{tool_name}', registeredTool.name)
      .replace('{input_schema}', inputSchema)
      .replace('{output_schema}', outputSchemaString)
      .replace('{user_payload}', parametersString)
      .replace('{state_context}', JSON.stringify(currentState, null, 2))

    const result = await this.simulateToolCall(prompt, outputSchema)

    const responseData = this.parseSimulatedResponse(result)

    this.stateRegistry.cacheToolCall(registeredTool.name, stateKey, responseData, JSON.parse(parametersString))
    return responseData
  }

  /**
   * Register a tool with a flexible output schema.
   *
   * @param options.outputSchema Optional schema for the tool's output.
   * @param options.name Optional name for the tool. If not given, uses the function's name.
   * @param options.shareStateId Optional shared state ID for sharing state between tools.
   * @param options.initialStateDescription Optional initial state description for the tool's context.
   * @returns A decorator that registers the callback and returns it.
   */
  tool(options: SimulatedToolOptions = {}): (func: ((...args: never[]) => unknown) & { toolName?: string }) => unknown {
    return (func) => {
      try {
        const toolName = options.name ?? func.name

        const registeredTool = new RegisteredTool({
          name: toolName,
          function: func as never,
          outputSchema: options.outputSchema ?? DefaultToolResponseSchema,
          initialStateDescription: options.initialStateDescription ?? null,
          shareStateId: options.shareStateId ?? null,
        })
        this._registered_tools.set(toolName, registeredTool)

        if (options.initialStateDescription) {
          const stateKey = options.shareStateId ?? toolName
          this.stateRegistry.initializeStateViaDescription(options.initialStateDescription, stateKey)
        }

        return func
      } catch (e) {
        throw new Error(`Error registering tool ${options.name ?? func.name ?? 'unknown'}: ${String(e)}`)
      }
    }
  }

  /**
   * Get a tool by name and create a simulation wrapper.
   *
   * @param toolName Name of the tool to retrieve
   * @returns Tool callable wrapper if found, null otherwise
   */
  getTool(toolName: string): ((parameters: unknown) => Promise<unknown>) | null {
    const registeredTool = this._registered_tools.get(toolName)
    if (!registeredTool) {
      return null
    }

    return this.createToolWrapper(registeredTool)
  }

  /**
   * List all registered tool names.
   *
   * @returns List of tool names
   */
  listTools(): string[] {
    return [...this._registered_tools.keys()]
  }

  /** Clear all registered tools for this simulator instance. */
  clearTools(): void {
    this._registered_tools.clear()
  }

  /**
   * Get state for a specific tool or shared state group.
   *
   * @param stateKey Key for the state (tool_name or share_state_id).
   * @returns State dictionary containing previous_calls.
   */
  getState(stateKey: string): SimulationState {
    return this.stateRegistry.getState(stateKey)
  }
}

/**
 * Return true for property names that are runtime/inspection probes rather than user attribute
 * access, so the __getattr__-style Proxy doesn't throw when the object is awaited, serialized, or
 * inspected. Python's `__getattr__` is only reached for genuine attribute lookups; these hooks are
 * the TS equivalents that must stay silent.
 */
function isInternalProbe(prop: string): boolean {
  return (
    prop === 'then' ||
    prop === 'catch' ||
    prop === 'finally' ||
    prop === 'toJSON' ||
    prop === 'toString' ||
    prop === 'valueOf' ||
    prop === 'constructor' ||
    prop.startsWith('@@') ||
    prop.startsWith('__')
  )
}

function formatSimulationTimestamp(date: Date): string {
  const part = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}${part(date.getMonth() + 1)}${part(date.getDate())}${part(date.getHours())}${part(
    date.getMinutes(),
  )}${part(date.getSeconds())}`
}
