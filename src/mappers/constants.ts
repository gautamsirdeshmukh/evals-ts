/**
 * Constants for OTEL trace mappers.
 *
 * Scope names identify which instrumentation library produced the spans.
 * Attribute keys and values are used for span type detection and data extraction.
 */

// --- Instrumentation scope names ---
export const SCOPE_LANGCHAIN_OTEL = 'opentelemetry.instrumentation.langchain'
export const SCOPE_OPENINFERENCE = 'openinference.instrumentation.langchain'
export const SCOPE_STRANDS = 'strands.telemetry.tracer'

// --- OTEL semantic convention attribute keys ---
export const ATTR_LLM_REQUEST_TYPE = 'llm.request.type'

// --- Traceloop/OpenLLMetry attribute keys ---
export const ATTR_TRACELOOP_SPAN_KIND = 'traceloop.span.kind'
export const ATTR_TRACELOOP_ENTITY_NAME = 'traceloop.entity.name'
export const ATTR_TRACELOOP_ENTITY_INPUT = 'traceloop.entity.input'
export const ATTR_TRACELOOP_ENTITY_OUTPUT = 'traceloop.entity.output'

// --- Traceloop/OpenLLMetry attribute values ---
export const KIND_WORKFLOW = 'workflow'
export const KIND_TOOL = 'tool'
export const LLM_TYPE_CHAT = 'chat'

// --- ADOT body field values (LangChain serialization) ---
export const ADOT_ROLE_UNKNOWN = 'unknown'
export const ADOT_LANGGRAPH_NAME = 'LangGraph'
export const ADOT_TOOL_CALL_WITH_CONTEXT = 'tool_call_with_context'
export const ADOT_INPUT_STR_KEY = 'input_str'
