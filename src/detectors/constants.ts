/** Shared constants for detectors. */

// Default model for all detectors
export const DEFAULT_DETECTOR_MODEL = 'global.anthropic.claude-sonnet-4-6'

// Token estimation and context window
export const CHARS_PER_TOKEN = 3
export const DEFAULT_MAX_INPUT_TOKENS = 200_000

export const PREFLIGHT_SAFETY_MARGIN = 0.65
export const CHUNK_SAFETY_MARGIN = 0.5

// Failure detector chunking
export const CHUNK_OVERLAP_SPANS = 5
export const CHUNK_MIN_NEW_CONTENT_RATIO = 0.5
export const MIN_CHUNK_SIZE = 2

// Map the LLM's categorical confidence strings to numeric values.
export const CONFIDENCE_MAP: Record<string, number> = { low: 0.5, medium: 0.75, high: 0.9 }

// RCA pruning and chunking
export const RCA_MAX_DESCENDANTS = 10
export const RCA_WINDOW_SPLIT_FACTOR = 3
export const RCA_MIN_WINDOW_SIZE = 5
