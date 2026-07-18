/**
 * Chaos testing module for Strands Evals.
 *
 * Provides deterministic fault injection for evaluating agent resilience
 * under tool failures and response corruption scenarios.
 */

// Core classes
export { ChaosCase, type ChaosCaseOptions, type ChaosEffects } from './case.js'
export { ChaosExperiment } from './experiment.js'
export { ChaosPlugin } from './plugin.js'

// Effect hierarchy
export {
  ChaosEffect,
  ToolEffect,
  type ToolEffectUnion,
  type ChaosHook,
  effectFromJSON,
  // Pre-hook effects (tool call failures)
  Timeout,
  NetworkError,
  ExecutionError,
  ValidationError,
  // Post-hook effects (response corruption)
  TruncateFields,
  RemoveFields,
  CorruptValues,
} from './effects.js'

// Active-case context helpers
export { currentChaosCase, getCurrentChaosCase, withChaosCase } from './context.js'
