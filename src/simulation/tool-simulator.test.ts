/** Tests for ToolSimulator class. */

import type * as StrandsSdk from '@strands-agents/sdk'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { z } from 'zod'
import { StateRegistry, ToolSimulator } from './tool-simulator.js'

// The Proxy in ToolSimulator exposes registered tools as callable properties (Python __getattr__).
type DynamicSimulator = ToolSimulator & Record<string, (arg?: unknown) => Promise<unknown>>

// Mock the SDK Agent. Python monkeypatches `strands_evals.simulation.tool_simulator.Agent`.
const sdkMocks = vi.hoisted(() => ({
  // Queue of string responses; each constructed Agent's invoke returns the next one.
  responses: [] as string[],
  constructedConfigs: [] as Record<string, unknown>[],
}))

vi.mock('@strands-agents/sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof StrandsSdk>()
  return {
    ...actual,
    Agent: class {
      private readonly response: string
      constructor(config: Record<string, unknown> = {}) {
        sdkMocks.constructedConfigs.push(config)
        this.response = sdkMocks.responses.shift() ?? '{"result": "response"}'
      }
      // The simulator does String(await agent.invoke(prompt)); return an object whose toString is JSON.
      async invoke(): Promise<unknown> {
        const text = this.response
        return { toString: () => text }
      }
    },
  }
})

beforeEach(() => {
  sdkMocks.responses = []
  sdkMocks.constructedConfigs = []
})

afterEach(() => {
  vi.clearAllMocks()
})

// Common output schemas for testing
const GenericOutput = z.object({ result: z.string() })
const DictOutput = z.object({ x: z.number(), y: z.string() })
const BalanceOutput = z.object({ balance: z.number(), currency: z.string() })
const TransferOutput = z.object({ status: z.string(), message: z.string() })
const TransactionsOutput = z.object({ transactions: z.array(z.unknown()) })

describe('ToolSimulator', () => {
  test('test_tool_simulator_init', () => {
    // Test ToolSimulator initialization with all parameters.
    const customRegistry = new StateRegistry()

    const simulator = new ToolSimulator({ stateRegistry: customRegistry, model: null })

    expect(simulator.stateRegistry).toBe(customRegistry)
    expect(simulator.model).toBeNull() // model is now used for LLM inference
  })

  test('test_tool_decorator_registration', () => {
    // Test tool decorator registration.
    const simulator = new ToolSimulator()

    function testFunction(_x: number, _y: string): Record<string, unknown> {
      return {}
    }
    Object.defineProperty(testFunction, 'name', { value: 'test_function' })
    const registered = simulator.tool({ outputSchema: DictOutput })(testFunction as never)

    expect(simulator._registered_tools.has('test_function')).toBe(true)
    const registeredTool = simulator._registered_tools.get('test_function')!
    expect(registeredTool.name).toBe('test_function')
    expect(registeredTool.function).toBe(registered)
  })

  test('test_tool_decorator_with_name', () => {
    // Test tool decorator with custom name.
    const simulator = new ToolSimulator()

    const SingleIntOutput = z.object({ x: z.number() })

    function testFunction(_x: number): Record<string, unknown> {
      return {}
    }
    const registered = simulator.tool({ outputSchema: SingleIntOutput, name: 'custom_name' })(testFunction as never)

    expect(simulator._registered_tools.has('custom_name')).toBe(true)
    const registeredTool = simulator._registered_tools.get('custom_name')!
    expect(registeredTool.name).toBe('custom_name')
    expect(registeredTool.function).toBe(registered)
  })

  test('test_tool_simulation', async () => {
    // Test tool simulation.
    const simulator = new ToolSimulator({ model: {} as never }) as unknown as DynamicSimulator

    function testFunc(_message: string): Record<string, unknown> {
      return {}
    }
    Object.defineProperty(testFunc, 'name', { value: 'test_func' })
    simulator.tool({ outputSchema: GenericOutput })(testFunc as never)

    sdkMocks.responses = ['{"result": "simulated response"}']

    const result = await simulator.test_func!('Hello, world!')

    expect(result).toEqual({ result: 'simulated response' })
    expect(sdkMocks.constructedConfigs.length).toBeGreaterThan(0)
  })

  test('test_list_tools', () => {
    // Test listing registered tools.
    const simulator = new ToolSimulator()

    function func1(): void {}
    function func2(): void {}
    simulator.tool({ outputSchema: GenericOutput })(func1 as never)
    simulator.tool({ outputSchema: GenericOutput })(func2 as never)

    const tools = simulator.listTools()

    expect(new Set(tools)).toEqual(new Set(['func1', 'func2']))
  })

  test('test_sharedstate_registry', async () => {
    // Test that tools can share the same state registry.
    const sharedStateId = 'shared_banking_state'
    const initialState = 'Initial banking system state with account balances'

    const simulator = new ToolSimulator({ model: {} as never }) as unknown as DynamicSimulator

    function checkBalance(_accountId: string): void {}
    Object.defineProperty(checkBalance, 'name', { value: 'check_balance' })
    simulator.tool({ outputSchema: BalanceOutput, shareStateId: sharedStateId, initialStateDescription: initialState })(
      checkBalance as never,
    )

    function transferFunds(_from: string, _to: string): void {}
    Object.defineProperty(transferFunds, 'name', { value: 'transfer_funds' })
    simulator.tool({
      outputSchema: TransferOutput,
      shareStateId: sharedStateId,
      initialStateDescription: initialState,
    })(transferFunds as never)

    function getTransactions(_accountId: string): void {}
    Object.defineProperty(getTransactions, 'name', { value: 'get_transactions' })
    simulator.tool({
      outputSchema: TransactionsOutput,
      shareStateId: sharedStateId,
      initialStateDescription: initialState,
    })(getTransactions as never)

    sdkMocks.responses = [
      JSON.stringify({ balance: 1000, currency: 'USD' }),
      JSON.stringify({ status: 'success', message: 'Transfer completed' }),
      JSON.stringify({ transactions: [] }),
    ]

    const balanceResult = await simulator.check_balance!('12345')
    const transferResult = await simulator.transfer_funds!(['12345', '67890'])
    const transactionsResult = await simulator.get_transactions!('12345')

    expect(balanceResult).toEqual({ balance: 1000, currency: 'USD' })
    expect(transferResult).toEqual({ status: 'success', message: 'Transfer completed' })
    expect(transactionsResult).toEqual({ transactions: [] })

    expect(sdkMocks.constructedConfigs).toHaveLength(3)

    // Verify all tools accessed the same shared state
    const sharedState = simulator.stateRegistry.getState(sharedStateId)
    expect('initial_state' in sharedState).toBe(true)
    expect(sharedState.initial_state).toBe(initialState)
    expect('previous_calls' in sharedState).toBe(true)
    expect(sharedState.previous_calls).toHaveLength(3)

    const toolNames = sharedState.previous_calls.map((call) => call.tool_name)
    expect(toolNames).toContain('check_balance')
    expect(toolNames).toContain('transfer_funds')
    expect(toolNames).toContain('get_transactions')

    for (const call of sharedState.previous_calls) {
      expect('parameters' in call).toBe(true)
    }
  })

  test('test_cache_tool_call_function', () => {
    // Test recording function call in state registry.
    const registry = new StateRegistry()

    registry.cacheToolCall('test_tool', 'test_state', { result: 'success' }, { param: 'value' })

    const state = registry.getState('test_state')
    expect('previous_calls' in state).toBe(true)
    expect(state.previous_calls).toHaveLength(1)
    const call = state.previous_calls[0]!
    expect(call.tool_name).toBe('test_tool')
    expect(call.parameters).toEqual({ param: 'value' })
    expect(call.response).toEqual({ result: 'success' })
  })

  test('test_tool_not_found_raises_error', () => {
    // Test that accessing non-existent tools raises an error.
    const simulator = new ToolSimulator()

    // Accessing a non-existent tool via the __getattr__-style Proxy raises.
    expect(() => (simulator as unknown as Record<string, unknown>).nonexistent_tool).toThrow(
      /not found in registered tools/,
    )
  })

  test('test_clear_tools', () => {
    // Test clearing tool registry for a specific simulator instance.
    const simulator = new ToolSimulator()

    function testFunc(): void {}
    simulator.tool({ outputSchema: GenericOutput })(testFunc as never)

    expect(simulator._registered_tools.size).toBe(1)

    simulator.clearTools()

    expect(simulator._registered_tools.size).toBe(0)
  })

  test('test_attaching_tool_simulator_to_strands_agent', () => {
    // Test getting a tool wrapper for attachment to an agent.
    const simulator = new ToolSimulator()

    function testTool(_inputValue: string): Record<string, unknown> {
      return {}
    }
    Object.defineProperty(testTool, 'name', { value: 'test_tool' })
    simulator.tool({ outputSchema: GenericOutput })(testTool as never)

    // Get the tool wrapper
    const toolWrapper = simulator.getTool('test_tool')

    expect(toolWrapper).not.toBeNull()
    expect(typeof toolWrapper).toBe('function')
  })

  test('test_get_state_method', () => {
    // Test the get_state method for direct state access.
    const simulator = new ToolSimulator()

    function testTool(): void {}
    Object.defineProperty(testTool, 'name', { value: 'test_tool' })
    simulator.tool({
      outputSchema: GenericOutput,
      shareStateId: 'test_state',
      initialStateDescription: 'Test initial state',
    })(testTool as never)

    const state = simulator.getState('test_state')
    expect('initial_state' in state).toBe(true)
    expect(state.initial_state).toBe('Test initial state')
    expect('previous_calls' in state).toBe(true)
  })

  test('test_output_schema_parameter', () => {
    // Test that output_schema parameter is accepted and stored.
    const CustomOutput = z.object({ result: z.string(), count: z.number() })

    const simulator = new ToolSimulator()

    function testToolWithSchema(): void {}
    Object.defineProperty(testToolWithSchema, 'name', { value: 'test_tool_with_schema' })
    simulator.tool({ outputSchema: CustomOutput })(testToolWithSchema as never)

    const registeredTool = simulator._registered_tools.get('test_tool_with_schema')!
    expect(registeredTool.outputSchema).toBe(CustomOutput)
  })

  test('test_automatic_input_model_as_output_schema', () => {
    // Test that explicit output_schema is required and properly stored.
    const ParametersOutput = z.object({ name: z.string(), age: z.number(), active: z.boolean().default(true) })

    const simulator = new ToolSimulator()

    function testToolWithParameters(_name: string, _age: number, _active = true): Record<string, unknown> {
      return {}
    }
    Object.defineProperty(testToolWithParameters, 'name', { value: 'test_tool_with_parameters' })
    simulator.tool({ outputSchema: ParametersOutput })(testToolWithParameters as never)

    expect(simulator._registered_tools.has('test_tool_with_parameters')).toBe(true)
    const registeredTool = simulator._registered_tools.get('test_tool_with_parameters')!

    expect(registeredTool.outputSchema).not.toBeNull()

    const schema = z.toJSONSchema(registeredTool.outputSchema!) as { properties?: Record<string, unknown> }
    const properties = schema.properties ?? {}
    expect('name' in properties).toBe(true)
    expect('age' in properties).toBe(true)
    expect('active' in properties).toBe(true)
  })

  test('test_explicit_output_schema_override', () => {
    // Test that explicit output_schema takes precedence over automatic input_model.
    const simulator = new ToolSimulator()

    const CustomOutput = z.object({ result: z.string(), count: z.number() })

    function testToolWithExplicitSchema(_name: string, _age: number): Record<string, unknown> {
      return {}
    }
    Object.defineProperty(testToolWithExplicitSchema, 'name', { value: 'test_tool_with_explicit_schema' })
    simulator.tool({ outputSchema: CustomOutput })(testToolWithExplicitSchema as never)

    expect(simulator._registered_tools.has('test_tool_with_explicit_schema')).toBe(true)
    const registeredTool = simulator._registered_tools.get('test_tool_with_explicit_schema')!

    expect(registeredTool.outputSchema).toBe(CustomOutput)
  })

  test('test_no_parameters_tool_input_model', () => {
    // Test tool with no parameters and simple output schema.
    const EmptyOutput = z.object({})

    const simulator = new ToolSimulator()

    function testToolNoParams(): Record<string, unknown> {
      return {}
    }
    Object.defineProperty(testToolNoParams, 'name', { value: 'test_tool_no_params' })
    simulator.tool({ outputSchema: EmptyOutput })(testToolNoParams as never)

    expect(simulator._registered_tools.has('test_tool_no_params')).toBe(true)
    const registeredTool = simulator._registered_tools.get('test_tool_no_params')!

    expect(registeredTool.outputSchema).not.toBeNull()

    const schema = z.toJSONSchema(registeredTool.outputSchema!) as { properties?: Record<string, unknown> }
    const properties = schema.properties ?? {}
    expect(Object.keys(properties)).toHaveLength(0)
  })

  test('test_tool_simulator_init_default_tools', () => {
    // Test ToolSimulator initializes with empty tools list by default.
    const simulator = new ToolSimulator()
    expect(simulator.tools).toEqual([])
  })

  test('test_tool_simulator_init_with_tools', () => {
    // Test ToolSimulator stores provided tools.
    const mockTool = {} as never
    const simulator = new ToolSimulator({ tools: [mockTool] })
    expect(simulator.tools).toEqual([mockTool])
  })

  test('test_tool_simulator_init_tools_none_becomes_empty_list', () => {
    // Test ToolSimulator converts null tools to empty list.
    const simulator = new ToolSimulator({ tools: null })
    expect(simulator.tools).toEqual([])
  })

  test('test_simulate_tool_call_passes_tools_to_agent', async () => {
    // Test that tools are passed through to the internal Agent.
    const mockTool = {} as never
    const simulator = new ToolSimulator({ model: {} as never, tools: [mockTool] }) as unknown as DynamicSimulator

    function testFunc(_message: string): Record<string, unknown> {
      return {}
    }
    Object.defineProperty(testFunc, 'name', { value: 'test_func' })
    simulator.tool({ outputSchema: GenericOutput })(testFunc as never)

    sdkMocks.responses = ['{"result": "response"}']
    await simulator.test_func!('hello')

    expect(sdkMocks.constructedConfigs[0]!.tools).toEqual([mockTool])
  })

  test('test_simulate_tool_call_default_empty_tools', async () => {
    // Test that default simulator passes empty tools list to Agent.
    const simulator = new ToolSimulator({ model: {} as never }) as unknown as DynamicSimulator

    function testFunc(_message: string): Record<string, unknown> {
      return {}
    }
    Object.defineProperty(testFunc, 'name', { value: 'test_func' })
    simulator.tool({ outputSchema: GenericOutput })(testFunc as never)

    sdkMocks.responses = ['{"result": "response"}']
    await simulator.test_func!('hello')

    expect(sdkMocks.constructedConfigs[0]!.tools).toEqual([])
  })
})
