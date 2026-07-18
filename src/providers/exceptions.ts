/** Exceptions for trace providers. */

/** Base exception for trace provider errors. */
export class TraceProviderError extends Error {}

/** No traces found for the given session ID. */
export class SessionNotFoundError extends TraceProviderError {}

/** Provider is unreachable or returned an error. */
export class ProviderError extends TraceProviderError {}
