/**
 * OpenTelemetry tracing for strands_evals.
 *
 * This module provides a simple way to get the OpenTelemetry tracer
 * for evaluation workflows.
 */

import { ProxyTracerProvider, type Tracer, type TracerProvider, trace } from '@opentelemetry/api'
import { BasicTracerProvider } from '@opentelemetry/sdk-trace-base'

/**
 * Get the OpenTelemetry tracer for strands_evals.
 *
 * @returns OpenTelemetry Tracer instance from the global tracer provider
 */
export function getTracer(): Tracer {
  let tracerProvider: TracerProvider = trace.getTracerProvider()
  // The OpenTelemetry JS API returns a ProxyTracerProvider that delegates to whatever provider was
  // registered globally; unwrap it so we can check whether an SDK provider is actually installed.
  if (tracerProvider instanceof ProxyTracerProvider) {
    tracerProvider = tracerProvider.getDelegate()
  }
  if (!(tracerProvider instanceof BasicTracerProvider)) {
    // Python falls back to a NoOpTracerProvider when the global provider is not an SDK provider.
    tracerProvider = new ProxyTracerProvider()
  }
  return tracerProvider.getTracer('strands-evals')
}

/**
 * Serialize an object to JSON string.
 *
 * @param obj The object to serialize
 * @returns JSON string representation
 */
export function serialize(obj: unknown): string {
  const seen = new WeakSet<object>()
  return JSON.stringify(obj, (_key, item: unknown) => {
    if (typeof item === 'bigint') return item.toString()
    if (typeof item === 'object' && item !== null) {
      if (seen.has(item)) return String(item)
      seen.add(item)
    }
    // Mirror Python's `default=str`: values that JSON cannot represent natively are stringified.
    if (
      typeof item === 'function' ||
      typeof item === 'symbol' ||
      (typeof item === 'object' &&
        item !== null &&
        !Array.isArray(item) &&
        Object.getPrototypeOf(item) !== Object.prototype)
    ) {
      return String(item)
    }
    return item
  })
}
