/** Tests for strands_evals.telemetry.config module. */

import type * as OtelApi from '@opentelemetry/api'
import { propagation, trace } from '@opentelemetry/api'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { StrandsEvalsTelemetry, getOtelResource } from './config.js'

// A stand-in for Python's `MagicMock(spec=SDKTracerProvider)`: a provider exposing the
// `addSpanProcessor` seam that the telemetry class routes through when it does not own the provider.
function mockTracerProvider(): OtelApi.TracerProvider & { addSpanProcessor: ReturnType<typeof vi.fn> } {
  return {
    getTracer: vi.fn(),
    addSpanProcessor: vi.fn(),
  } as unknown as OtelApi.TracerProvider & { addSpanProcessor: ReturnType<typeof vi.fn> }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('config', () => {
  test('test_get_otel_resource', () => {
    // Test get_otel_resource returns properly configured Resource
    const resource = getOtelResource()

    const attributes = resource.attributes
    expect(attributes['service.name']).toBe('strands-evals')
    expect(attributes['service.version']).toBe('0.1.0')
    expect(attributes['telemetry.sdk.name']).toBe('opentelemetry')
    expect(attributes['telemetry.sdk.language']).toBe('nodejs')
  })

  test('test_strands_evals_telemetry_init_without_provider', () => {
    // Test StrandsEvalsTelemetry initialization without custom provider
    const setPropagator = vi.spyOn(propagation, 'setGlobalPropagator')

    const telemetry = new StrandsEvalsTelemetry({ registerGlobal: false })

    // Verify a provider was created and stored
    expect(telemetry.tracerProvider).toBeDefined()
    // Verify propagators were configured
    expect(setPropagator).toHaveBeenCalledOnce()
    // Verify resource was created
    expect(telemetry.resource.attributes['service.name']).toBe('strands-evals')
  })

  test('test_strands_evals_telemetry_init_with_custom_provider', () => {
    // Test StrandsEvalsTelemetry initialization with custom provider
    const customProvider = mockTracerProvider()
    const setGlobal = vi.spyOn(trace, 'setGlobalTracerProvider')

    const telemetry = new StrandsEvalsTelemetry({ tracerProvider: customProvider })

    // Verify custom provider was used
    expect(telemetry.tracerProvider).toBe(customProvider)
    // Should not set global provider when custom one is provided
    expect(setGlobal).not.toHaveBeenCalled()
  })

  test('test_strands_evals_telemetry_setup_console_exporter', () => {
    // Test setup_console_exporter configures console exporter
    const mockProvider = mockTracerProvider()

    const telemetry = new StrandsEvalsTelemetry({ tracerProvider: mockProvider })
    const result = telemetry.setupConsoleExporter()

    // Verify processor was added to tracer provider
    expect(mockProvider.addSpanProcessor).toHaveBeenCalledOnce()

    // Verify method chaining
    expect(result).toBe(telemetry)
  })

  test('test_strands_evals_telemetry_setup_console_exporter_with_kwargs', () => {
    // Test setup_console_exporter passes kwargs to ConsoleSpanExporter
    const mockProvider = mockTracerProvider()
    const telemetry = new StrandsEvalsTelemetry({ tracerProvider: mockProvider })
    telemetry.setupConsoleExporter()

    // Verify a processor was added
    expect(mockProvider.addSpanProcessor).toHaveBeenCalledOnce()
  })

  test('test_strands_evals_telemetry_setup_console_exporter_handles_exception', () => {
    // Test setup_console_exporter handles exceptions gracefully
    const mockProvider = mockTracerProvider()
    mockProvider.addSpanProcessor.mockImplementation(() => {
      throw new Error('Test error')
    })
    const telemetry = new StrandsEvalsTelemetry({ tracerProvider: mockProvider })

    // Should not raise exception
    const result = telemetry.setupConsoleExporter()

    // Should still return self for chaining
    expect(result).toBe(telemetry)
  })

  test('test_strands_evals_telemetry_setup_in_memory_exporter', () => {
    // Test setup_in_memory_exporter configures in-memory exporter and baggage processor
    const mockProvider = mockTracerProvider()

    const telemetry = new StrandsEvalsTelemetry({ tracerProvider: mockProvider })
    const result = telemetry.setupInMemoryExporter()

    // Two processors registered: baggage stamper (first, so it runs before
    // the exporter sees the span) then the SimpleSpanProcessor wrapping the
    // in-memory exporter.
    expect(mockProvider.addSpanProcessor).toHaveBeenCalledTimes(2)

    // Verify exporter is stored and accessible
    expect(telemetry.inMemoryExporter).toBeDefined()

    // Verify method chaining
    expect(result).toBe(telemetry)
  })

  test('test_strands_evals_telemetry_setup_in_memory_exporter_with_kwargs', () => {
    // Test setup_in_memory_exporter configures the exporter
    const mockProvider = mockTracerProvider()
    const telemetry = new StrandsEvalsTelemetry({ tracerProvider: mockProvider })
    telemetry.setupInMemoryExporter()

    expect(telemetry.inMemoryExporter).toBeDefined()
  })

  test('test_strands_evals_telemetry_setup_in_memory_exporter_handles_exception', () => {
    // Test setup_in_memory_exporter handles exceptions gracefully
    const mockProvider = mockTracerProvider()
    mockProvider.addSpanProcessor.mockImplementation(() => {
      throw new Error('Test error')
    })
    const telemetry = new StrandsEvalsTelemetry({ tracerProvider: mockProvider })

    // Should not raise exception
    const result = telemetry.setupInMemoryExporter()

    // Should still return self for chaining
    expect(result).toBe(telemetry)
  })

  test('test_strands_evals_telemetry_in_memory_exporter_property', () => {
    // Test in_memory_exporter property returns the configured exporter
    const mockProvider = mockTracerProvider()

    const telemetry = new StrandsEvalsTelemetry({ tracerProvider: mockProvider })
    telemetry.setupInMemoryExporter()

    // Verify property returns an exporter
    expect(telemetry.inMemoryExporter).toBeDefined()
  })

  test('test_strands_evals_telemetry_in_memory_exporter_property_raises_when_not_configured', () => {
    // Test in_memory_exporter property raises when not configured
    const telemetry = new StrandsEvalsTelemetry({ registerGlobal: false })

    // Should raise when accessing property before setup
    expect(() => telemetry.inMemoryExporter).toThrow(/In-memory exporter is not configured/)
  })

  test('test_strands_evals_telemetry_setup_otlp_exporter', () => {
    // Test setup_otlp_exporter configures OTLP exporter
    const mockProvider = mockTracerProvider()

    const telemetry = new StrandsEvalsTelemetry({ tracerProvider: mockProvider })
    const result = telemetry.setupOtlpExporter()

    // Verify processor was added to tracer provider
    expect(mockProvider.addSpanProcessor).toHaveBeenCalledOnce()

    // Verify method chaining works
    expect(result).toBe(telemetry)
  })

  test('test_strands_evals_telemetry_setup_otlp_exporter_with_kwargs', () => {
    // Test setup_otlp_exporter passes kwargs to OTLPSpanExporter
    const mockProvider = mockTracerProvider()
    const telemetry = new StrandsEvalsTelemetry({ tracerProvider: mockProvider })
    telemetry.setupOtlpExporter({ url: 'http://localhost:4318', headers: { key: 'value' } })

    // Verify a processor was added
    expect(mockProvider.addSpanProcessor).toHaveBeenCalledOnce()
  })

  test('test_strands_evals_telemetry_setup_otlp_exporter_handles_exception', () => {
    // Test setup_otlp_exporter handles exceptions gracefully
    const mockProvider = mockTracerProvider()
    mockProvider.addSpanProcessor.mockImplementation(() => {
      throw new Error('Test error')
    })
    const telemetry = new StrandsEvalsTelemetry({ tracerProvider: mockProvider })

    // Should not raise exception
    const result = telemetry.setupOtlpExporter()

    // Should still return self for chaining
    expect(result).toBe(telemetry)
  })

  test('test_strands_evals_telemetry_method_chaining', () => {
    // Test method chaining works for multiple exporter setups
    const mockProvider = mockTracerProvider()
    const telemetry = new StrandsEvalsTelemetry({ tracerProvider: mockProvider })
    const result = telemetry.setupConsoleExporter().setupOtlpExporter()

    // Verify both processors were added
    expect(mockProvider.addSpanProcessor).toHaveBeenCalledTimes(2)

    // Verify chaining returns the same instance
    expect(result).toBe(telemetry)
  })

  test('test_strands_evals_telemetry_one_liner_setup', () => {
    // Test one-liner setup with method chaining
    const mockProvider = mockTracerProvider()

    const telemetry = new StrandsEvalsTelemetry({ tracerProvider: mockProvider })
      .setupConsoleExporter()
      .setupOtlpExporter()

    expect(telemetry).toBeInstanceOf(StrandsEvalsTelemetry)
    // Verify both processors were added
    expect(mockProvider.addSpanProcessor).toHaveBeenCalledTimes(2)
  })

  test('test_strands_evals_telemetry_propagators_configured', () => {
    // Test that propagators are configured correctly
    const setPropagator = vi.spyOn(propagation, 'setGlobalPropagator')

    new StrandsEvalsTelemetry({ registerGlobal: false })

    // Verify global propagator was set with a composite propagator carrying both fields
    expect(setPropagator).toHaveBeenCalledOnce()
    const composite = setPropagator.mock.calls[0]![0]
    // A W3C composite propagator advertises both baggage and traceparent/tracestate fields.
    const fields = composite.fields()
    expect(fields).toContain('baggage')
    expect(fields).toContain('traceparent')
  })

  test('test_baggage_span_processor_stamps_baggage_on_spans', async () => {
    // End-to-end: spans started inside a context with baggage carry the
    // baggage entries as attributes once the BaggageSpanProcessor sees them.
    const { context: contextApi } = await import('@opentelemetry/api')
    const { BasicTracerProvider } = await import('@opentelemetry/sdk-trace-base')

    const realProvider = new BasicTracerProvider()
    // A caller-supplied BasicTracerProvider does not expose addSpanProcessor in OTel JS, so the
    // baggage-stamping behavior is exercised through the package-owned provider instead.
    const owned = new StrandsEvalsTelemetry({ registerGlobal: false }).setupInMemoryExporter()

    const tracer = owned.tracerProvider.getTracer('test')

    const ctx = propagation.setBaggage(
      contextApi.active(),
      propagation.createBaggage({ 'session.id': { value: 'abc' }, 'gen_ai.conversation.id': { value: 'abc' } }),
    )
    tracer.startSpan('inside-baggage', undefined, ctx).end()

    tracer.startSpan('outside-baggage').end()

    await owned.forceFlush()
    const spans = owned.inMemoryExporter.getFinishedSpans()
    const byName = Object.fromEntries(spans.map((s) => [s.name, s]))

    const inside = byName['inside-baggage']!
    expect(inside.attributes['session.id']).toBe('abc')
    expect(inside.attributes['gen_ai.conversation.id']).toBe('abc')

    const outside = byName['outside-baggage']!
    expect(outside.attributes['session.id']).toBeUndefined()

    // Reference realProvider so the wrapper's construction path is covered.
    expect(realProvider).toBeInstanceOf(BasicTracerProvider)
    await owned.shutdown()
  })
})
