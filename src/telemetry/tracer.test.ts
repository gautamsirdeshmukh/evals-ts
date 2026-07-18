/** Tests for strands_evals.telemetry.tracer module. */

import { ProxyTracerProvider, trace } from '@opentelemetry/api'
import { BasicTracerProvider } from '@opentelemetry/sdk-trace-base'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { getTracer, serialize } from './tracer.js'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('tracer', () => {
  test('test_get_tracer_with_sdk_tracer_provider', () => {
    // Test get_tracer returns tracer from SDK tracer provider
    const mockTracer = { startSpan: vi.fn(), startActiveSpan: vi.fn() }
    const mockProvider = new BasicTracerProvider()
    const getTracerSpy = vi.spyOn(mockProvider, 'getTracer').mockReturnValue(mockTracer as never)
    vi.spyOn(trace, 'getTracerProvider').mockReturnValue(mockProvider)

    const tracer = getTracer()

    expect(getTracerSpy).toHaveBeenCalledExactlyOnceWith('strands-evals')
    expect(tracer).toBe(mockTracer)
  })

  test('test_get_tracer_with_non_sdk_tracer_provider', () => {
    // Test get_tracer falls back to NoOpTracerProvider for non-SDK providers
    const mockProvider = { getTracer: vi.fn() } // Not a BasicTracerProvider
    vi.spyOn(trace, 'getTracerProvider').mockReturnValue(mockProvider as never)

    const tracer = getTracer()

    // The non-SDK provider must not have been used; a NoOp provider's tracer is returned instead.
    expect(mockProvider.getTracer).not.toHaveBeenCalled()
    expect(tracer).toBeDefined()
    // The returned tracer comes from a fresh ProxyTracerProvider (NoOp delegate).
    expect(new ProxyTracerProvider().getTracer('strands-evals').constructor.name).toBe(tracer.constructor.name)
  })

  test('test_serialize_simple_string', () => {
    // Test serialize with a simple string
    const result = serialize('hello')
    expect(result).toBe('"hello"')
    expect(typeof result).toBe('string')
  })

  test('test_serialize_simple_dict', () => {
    // Test serialize with a simple dictionary
    const data = { key: 'value', number: 42 }
    const result = serialize(data)
    expect(JSON.parse(result)).toEqual(data)
  })

  test('test_serialize_nested_dict', () => {
    // Test serialize with nested dictionary
    const data = { outer: { inner: 'value', list: [1, 2, 3] } }
    const result = serialize(data)
    expect(JSON.parse(result)).toEqual(data)
  })

  test('test_serialize_list', () => {
    // Test serialize with a list
    const data = [1, 'two', { three: 3 }]
    const result = serialize(data)
    expect(JSON.parse(result)).toEqual(data)
  })

  test('test_serialize_with_unicode', () => {
    // Test serialize preserves unicode characters
    const data = { message: 'Hello 世界 🌍' }
    const result = serialize(data)
    // ensure_ascii=False should preserve unicode
    expect(result).toContain('世界')
    expect(result).toContain('🌍')
    expect(JSON.parse(result)).toEqual(data)
  })

  test('test_serialize_with_non_serializable_object', () => {
    // Test serialize handles non-serializable objects with default=str
    class CustomObject {
      toString(): string {
        return 'CustomObject instance'
      }
    }

    const obj = new CustomObject()
    const data = { object: obj }
    const result = serialize(data)
    const parsed = JSON.parse(result)
    expect(parsed.object).toBe('CustomObject instance')
  })

  test('test_serialize_with_none', () => {
    // Test serialize handles None value
    const result = serialize(null)
    expect(result).toBe('null')
    expect(JSON.parse(result)).toBeNull()
  })

  test('test_serialize_with_boolean', () => {
    // Test serialize handles boolean values
    expect(serialize(true)).toBe('true')
    expect(serialize(false)).toBe('false')
  })

  test('test_serialize_with_number', () => {
    // Test serialize handles numeric values
    expect(serialize(42)).toBe('42')
    expect(serialize(3.14)).toBe('3.14')
  })

  test('test_serialize_empty_dict', () => {
    // Test serialize with empty dictionary
    const result = serialize({})
    expect(result).toBe('{}')
    expect(JSON.parse(result)).toEqual({})
  })

  test('test_serialize_empty_list', () => {
    // Test serialize with empty list
    const result = serialize([])
    expect(result).toBe('[]')
    expect(JSON.parse(result)).toEqual([])
  })
})
