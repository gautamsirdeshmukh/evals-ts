/**
 * OpenTelemetry configuration and setup utilities for strands_evals.
 *
 * This module provides centralized configuration and initialization functionality
 * for OpenTelemetry tracing in evaluation workflows.
 */

import {
  type Attributes,
  type Context,
  context as contextApi,
  propagation as propagate,
  trace as traceApi,
  type TracerProvider,
} from '@opentelemetry/api'
import { W3CBaggagePropagator } from '@opentelemetry/core'
import { CompositePropagator, W3CTraceContextPropagator } from '@opentelemetry/core'
import { resourceFromAttributes, type Resource } from '@opentelemetry/resources'
import {
  BatchSpanProcessor,
  ConsoleSpanExporter,
  InMemorySpanExporter,
  type ReadableSpan,
  SimpleSpanProcessor,
  type Span,
  type SpanProcessor,
} from '@opentelemetry/sdk-trace-base'
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node'
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http'

/**
 * A tracer provider whose span processors can be added after construction.
 *
 * Python's SDK `TracerProvider` exposes `add_span_processor`. The OpenTelemetry JS
 * `NodeTracerProvider` only accepts processors at construction time, so this package routes
 * `addSpanProcessor` through a single {@link CompositeSpanProcessor} installed at construction; a
 * caller-supplied provider that exposes its own `addSpanProcessor` is used directly.
 */
type MutableTracerProvider = TracerProvider & { addSpanProcessor?: (processor: SpanProcessor) => void }

/**
 * Copy entries from the active context's W3C Baggage onto each span on start.
 *
 * Used by the CLI's per-case wrapper (see `strands_evals.cli._agent_task`)
 * to propagate `session.id` / `gen_ai.conversation.id` and any user-supplied
 * `--trace-attributes` to every span emitted inside the wrapper, regardless
 * of which `--agent` shape the user chose. The mapper's per-session filter
 * (`StrandsInMemorySessionMapper.mapToSession`) relies on these attributes
 * to split a shared in-memory span buffer back into per-case trajectories.
 */
export class BaggageSpanProcessor implements SpanProcessor {
  onStart(span: Span, parentContext: Context | undefined = undefined): void {
    const ctx = parentContext ?? contextApi.active()
    const attributes: Attributes = {}
    for (const [key, entry] of propagate.getBaggage(ctx)?.getAllEntries() ?? []) {
      // Baggage values are typed as `object`, but anything we put in
      // via the CLI wrapper is a string; spans need an AttributeValue.
      attributes[key] = entry.value
    }
    span.setAttributes(attributes)
  }

  onEnd(_span: ReadableSpan): void {
    // no-op
  }

  async shutdown(): Promise<void> {
    // no-op
  }

  async forceFlush(): Promise<void> {
    // no-op
  }
}

/**
 * A span processor that fans out to a mutable list of child processors.
 *
 * This backs the {@link MutableTracerProvider} contract: it is installed once at provider
 * construction, and `add`-ing a child processor is equivalent to Python's `add_span_processor`.
 */
export class CompositeSpanProcessor implements SpanProcessor {
  private readonly processors: SpanProcessor[] = []

  add(processor: SpanProcessor): void {
    this.processors.push(processor)
  }

  onStart(span: Span, parentContext: Context): void {
    for (const processor of this.processors) processor.onStart(span, parentContext)
  }

  onEnd(span: ReadableSpan): void {
    for (const processor of this.processors) processor.onEnd(span)
  }

  async forceFlush(): Promise<void> {
    await Promise.all(this.processors.map(async (processor) => processor.forceFlush()))
  }

  async shutdown(): Promise<void> {
    await Promise.all(this.processors.map(async (processor) => processor.shutdown()))
  }
}

/**
 * Create a standard OpenTelemetry resource with service information.
 *
 * @returns Resource object with standard service information.
 */
export function getOtelResource(): Resource {
  return resourceFromAttributes({
    'service.name': 'strands-evals',
    'service.version': '0.1.0',
    'telemetry.sdk.name': 'opentelemetry',
    'telemetry.sdk.language': 'nodejs',
  })
}

export interface StrandsEvalsTelemetryOptions {
  tracerProvider?: TracerProvider
  registerGlobal?: boolean
}

/**
 * OpenTelemetry configuration and setup for strands_evals.
 *
 * Automatically initializes a tracer provider with text map propagators.
 * Trace exporters (console, OTLP) can be set up individually using dedicated methods
 * that support method chaining for convenient configuration.
 *
 * Environment Variables:
 *     Environment variables are handled by the underlying OpenTelemetry SDK:
 *     - OTEL_EXPORTER_OTLP_ENDPOINT: OTLP endpoint URL
 *     - OTEL_EXPORTER_OTLP_HEADERS: Headers for OTLP requests
 *
 * Note:
 *     - The tracer provider is automatically initialized upon instantiation
 *     - When no tracerProvider is provided, the instance sets itself as the global provider
 *     - Exporters must be explicitly configured using the setup methods
 *     - Failed exporter configurations are logged but do not raise exceptions
 *     - All setup methods return self to enable method chaining
 */
export class StrandsEvalsTelemetry {
  readonly resource: Resource
  tracerProvider: TracerProvider
  private readonly compositeProcessor: CompositeSpanProcessor | null
  private _inMemoryExporter: InMemorySpanExporter | null = null

  /**
   * Initialize the StrandsEvalsTelemetry instance.
   *
   * @param options.tracerProvider Optional pre-configured tracer provider.
   *     If not provided, a new one will be created and set as global.
   *
   * The instance is ready to use immediately after initialization, though
   * trace exporters must be configured separately using the setup methods.
   */
  constructor(options: StrandsEvalsTelemetryOptions = {}) {
    this.resource = getOtelResource()
    this._inMemoryExporter = null

    if (options.tracerProvider) {
      this.tracerProvider = options.tracerProvider
      this.compositeProcessor = null
      if (options.registerGlobal) traceApi.setGlobalTracerProvider(options.tracerProvider)
      return
    }

    this.compositeProcessor = new CompositeSpanProcessor()
    this.tracerProvider = this.initializeTracer(options.registerGlobal ?? true)
  }

  /** Initialize the OpenTelemetry tracer. */
  private initializeTracer(registerGlobal: boolean): TracerProvider {
    // Create tracer provider. OTel JS accepts span processors only at construction time, so the
    // package's single CompositeSpanProcessor is installed here and the setup methods add to it.
    const provider = new NodeTracerProvider({
      resource: this.resource,
      spanProcessors: [this.compositeProcessor!],
    })

    // Set as global tracer provider
    if (registerGlobal) provider.register()

    // Set up propagators
    propagate.setGlobalPropagator(
      new CompositePropagator({
        propagators: [new W3CBaggagePropagator(), new W3CTraceContextPropagator()],
      }),
    )

    return provider
  }

  /**
   * Get the in-memory exporter instance.
   *
   * @returns The configured in-memory span exporter.
   * @throws Error If setupInMemoryExporter() has not been called.
   */
  get inMemoryExporter(): InMemorySpanExporter {
    if (this._inMemoryExporter === null) {
      throw new Error(
        'In-memory exporter is not configured. Call setupInMemoryExporter() before accessing this property.',
      )
    }
    return this._inMemoryExporter
  }

  /**
   * Set up console exporter for the tracer provider.
   *
   * This method configures a SimpleSpanProcessor with a ConsoleSpanExporter,
   * allowing trace data to be output to the console.
   *
   * @returns self: Enables method chaining.
   */
  setupConsoleExporter(...kwargs: ConstructorParameters<typeof ConsoleSpanExporter>): this {
    try {
      const consoleProcessor = new SimpleSpanProcessor(new ConsoleSpanExporter(...kwargs))
      this.addSpanProcessor(consoleProcessor)
    } catch {
      // Failed exporter configurations are logged but do not raise exceptions.
    }
    return this
  }

  /**
   * Set up in-memory exporter for the tracer provider.
   *
   * This method configures a SimpleSpanProcessor with an InMemorySpanExporter,
   * allowing trace data to be stored in memory for testing and debugging purposes.
   *
   * @returns self: Enables method chaining.
   */
  setupInMemoryExporter(): this {
    try {
      this._inMemoryExporter = new InMemorySpanExporter()
      // Stamp baggage onto spans BEFORE they are exported, so the
      // in-memory exporter (and any downstream mapper) sees session.id
      // and other per-case identifiers.
      this.addSpanProcessor(new BaggageSpanProcessor())
      const spanProcessor = new SimpleSpanProcessor(this._inMemoryExporter)
      this.addSpanProcessor(spanProcessor)
    } catch {
      // Failed exporter configurations are logged but do not raise exceptions.
    }
    return this
  }

  /**
   * Set up OTLP exporter for the tracer provider.
   *
   * This method configures a BatchSpanProcessor with an OTLPSpanExporter,
   * allowing trace data to be exported to an OTLP endpoint.
   *
   * @returns self: Enables method chaining.
   */
  setupOtlpExporter(...kwargs: ConstructorParameters<typeof OTLPTraceExporter>): this {
    try {
      const otlpExporter = new OTLPTraceExporter(...kwargs)
      const batchProcessor = new BatchSpanProcessor(otlpExporter)
      this.addSpanProcessor(batchProcessor)
    } catch {
      // Failed exporter configurations are logged but do not raise exceptions.
    }
    return this
  }

  async forceFlush(): Promise<void> {
    const provider = this.tracerProvider as TracerProvider & { forceFlush?: () => Promise<void> }
    await provider.forceFlush?.()
  }

  async shutdown(): Promise<void> {
    const provider = this.tracerProvider as TracerProvider & { shutdown?: () => Promise<void> }
    await provider.shutdown?.()
  }

  /**
   * Add a span processor to the tracer provider.
   *
   * Routes through the package-owned {@link CompositeSpanProcessor} when the provider was created
   * by this instance, or through a caller-supplied provider's own `addSpanProcessor`.
   */
  private addSpanProcessor(processor: SpanProcessor): void {
    if (this.compositeProcessor) {
      this.compositeProcessor.add(processor)
      return
    }
    const provider = this.tracerProvider as MutableTracerProvider
    if (!provider.addSpanProcessor) {
      throw new TypeError(
        'The supplied tracer provider cannot add processors. Configure exporters on it before construction.',
      )
    }
    provider.addSpanProcessor(processor)
  }
}
