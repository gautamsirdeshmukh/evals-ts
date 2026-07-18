/**
 * Resolve `module.path:attr` strings into objects, then classify them.
 *
 * Mirrors the entry-point convention used by `pytest --pyargs`,
 * `gunicorn`, and `inspect-ai eval`. The same resolver backs both
 * `run --agent` and `run --task`; classification distinguishes the
 * shape so the caller can synthesize the right wrapper.
 */

import { access } from 'node:fs/promises'
import { homedir } from 'node:os'
import { extname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Agent } from '@strands-agents/sdk'
import {
  CoherenceEvaluator,
  ConcisenessEvaluator,
  CorrectnessEvaluator,
  Equals,
  Evaluator,
  FaithfulnessEvaluator,
  GoalSuccessRateEvaluator,
  HarmfulnessEvaluator,
  HelpfulnessEvaluator,
  InstructionFollowingEvaluator,
  RefusalEvaluator,
  ResponseRelevanceEvaluator,
  StereotypingEvaluator,
  ToolParameterAccuracyEvaluator,
  ToolSelectionAccuracyEvaluator,
} from '../evaluators/index.js'

type EvaluatorConstructor = new (options?: never) => Evaluator

/**
 * Built-in evaluator shortnames for `--evaluator NAME`. Only evaluators that
 * instantiate cleanly with no required arguments are listed here — anything
 * requiring config (rubrics, target values, tool names) belongs in an
 * experiment file. `equals` is included because `Equals()` falls back to the
 * case's `expectedOutput` when no value is supplied, which is exactly what
 * `--expected-output` provides in ad-hoc mode.
 */
export const BUILTIN_EVALUATOR_SHORTNAMES: Record<string, EvaluatorConstructor> = {
  coherence: CoherenceEvaluator,
  conciseness: ConcisenessEvaluator,
  correctness: CorrectnessEvaluator,
  equals: Equals,
  faithfulness: FaithfulnessEvaluator,
  'goal-success-rate': GoalSuccessRateEvaluator,
  harmfulness: HarmfulnessEvaluator,
  helpfulness: HelpfulnessEvaluator,
  'instruction-following': InstructionFollowingEvaluator,
  refusal: RefusalEvaluator,
  'response-relevance': ResponseRelevanceEvaluator,
  stereotyping: StereotypingEvaluator,
  'tool-parameter-accuracy': ToolParameterAccuracyEvaluator,
  'tool-selection-accuracy': ToolSelectionAccuracyEvaluator,
}

export type EntryPointKind = 'callable_no_arg' | 'callable_one_arg' | 'task'

/** A resolved `module:attr` reference annotated with its callable shape. */
export interface ResolvedEntryPoint {
  kind: EntryPointKind
  obj: unknown
  spec: string
}

/** Raised when a `module:attr` string cannot be parsed or resolved. */
export class EntryPointError extends Error {}

/**
 * Return true when the module portion of a spec looks like a filesystem path.
 *
 * Triggers on any of: a path separator, a leading `.` segment (`./`, `../`),
 * a `.py`/`.js`/`.mjs`/`.cjs`/`.ts` suffix, or a leading `~`. Plain dotted
 * module names like `pkg.module` and `agent` fall through to the import path.
 */
function looksLikePath(modulePart: string): boolean {
  if (modulePart.startsWith('./') || modulePart.startsWith('../') || modulePart.startsWith('~')) {
    return true
  }
  if (modulePart.includes('/') || modulePart.includes('\\')) {
    return true
  }
  return /\.(py|js|mjs|cjs|ts)$/.test(modulePart)
}

/**
 * Load a module from a filesystem path.
 *
 * @param pathStr The module portion of the spec, with or without an extension.
 * @param originalSpec The full `module:attr` string, used in error messages.
 * @throws EntryPointError If the file does not exist or cannot be loaded.
 */
async function importFromPath(pathStr: string, originalSpec: string): Promise<Record<string, unknown>> {
  let path = pathStr.startsWith('~') ? resolve(homedir(), pathStr.slice(2)) : resolve(pathStr)
  // Node cannot import a `.py` file; the port loads the JS emitted alongside it.
  if (extname(path) === '.py') {
    path = path.slice(0, -'.py'.length)
  }
  if (!extname(path)) {
    let found = false
    for (const extension of ['.js', '.mjs', '.cjs', '.ts']) {
      try {
        await access(`${path}${extension}`)
        path += extension
        found = true
        break
      } catch {
        // Try the next supported JavaScript extension.
      }
    }
    if (!found) {
      throw new EntryPointError(`cannot import module from '${pathStr}': file not found (${path})`)
    }
  } else {
    try {
      await access(path)
    } catch {
      throw new EntryPointError(`cannot import module from '${pathStr}': file not found (${path})`)
    }
  }

  try {
    return (await import(pathToFileURL(path).href)) as Record<string, unknown>
  } catch (e) {
    throw new EntryPointError(`failed to import '${originalSpec}' from ${path}: ${errorMessage(e)}`)
  }
}

/**
 * Resolve `"module:attr"` into the named attribute.
 *
 * Two forms are accepted:
 * - **Dotted module:** `"pkg.module:attr"`. Resolved via dynamic `import`.
 * - **Path-like:** anything that contains a path separator, starts with
 *   `./`/`../`/`~`, or ends in a JS/TS extension — loaded from the file directly.
 *
 * The attribute is split off at the last `:` so Windows absolute paths
 * (`C:\\path\\to\\agent.py:attr`), whose drive letter introduces a second
 * colon, still resolve correctly.
 *
 * @throws EntryPointError If `spec` lacks a `:`, either half is empty, the
 *   module is not importable / the file is missing, or the attribute is absent.
 */
export async function importAttr(spec: string): Promise<unknown> {
  if (!spec.includes(':')) {
    throw new EntryPointError(`invalid entry point '${spec}': expected 'module:attr'`)
  }

  const separator = spec.lastIndexOf(':')
  const moduleName = spec.slice(0, separator)
  const attrName = spec.slice(separator + 1)
  if (!moduleName || !attrName) {
    throw new EntryPointError(`invalid entry point '${spec}': both module and attribute parts are required`)
  }

  let module: Record<string, unknown>
  if (looksLikePath(moduleName)) {
    module = await importFromPath(moduleName, spec)
  } else {
    try {
      module = (await import(moduleName)) as Record<string, unknown>
    } catch (e) {
      throw new EntryPointError(`cannot import module '${moduleName}': ${errorMessage(e)}`)
    }
  }

  if (!(attrName in module)) {
    throw new EntryPointError(`module '${moduleName}' has no attribute '${attrName}'`)
  }
  return module[attrName]
}

const FACTORY_HINT =
  '--agent must reference a factory callable, e.g. ' +
  "'function buildAgent(): Agent { return new Agent(...) }' " +
  "or 'function buildAgent(case): Agent { ... }'. " +
  'Each call must return a fresh agent so concurrent runs and ' +
  'shared conversation state cannot leak between cases.'

/** Count required positional parameters of `func` (its declared arity). */
function callableArity(func: (...args: never[]) => unknown): number {
  return func.length
}

/**
 * Classify a resolved object passed as `--agent`.
 *
 * Accepts callables — the CLI invokes the resolved object once per case and
 * uses the return value as the agent. Two shapes are explicitly rejected
 * because they break the per-case freshness guarantee for `Agent`:
 * a prebuilt `Agent` instance (shared conversation state) and an `Agent`
 * subclass (users should not subclass to satisfy the CLI convention).
 *
 * Accepts:
 * - zero-arg callable → `callable_no_arg`
 * - one-arg callable (`Case`) → `callable_one_arg`
 *
 * @throws EntryPointError If the object is a prebuilt `Agent` instance,
 *   an `Agent` subclass, a callable with the wrong arity, or not callable.
 */
export function classifyAgent(obj: unknown, spec: string): ResolvedEntryPoint {
  if (obj instanceof Agent) {
    throw new EntryPointError(
      `--agent target '${spec}' is a prebuilt strands.Agent instance, which is unsafe ` +
        `because all cases would share its conversation state. ${FACTORY_HINT}`,
    )
  }
  if (typeof obj === 'function' && obj.prototype instanceof Agent) {
    throw new EntryPointError(
      `--agent target '${spec}' is a strands.Agent subclass; --agent only accepts factory callables. ${FACTORY_HINT}`,
    )
  }
  if (typeof obj === 'function') {
    const arity = callableArity(obj as (...args: never[]) => unknown)
    if (arity === 0) {
      return { kind: 'callable_no_arg', obj, spec }
    }
    if (arity === 1) {
      return { kind: 'callable_one_arg', obj, spec }
    }
    throw new EntryPointError(
      `--agent target '${spec}' is callable but requires ${arity} positional ` +
        `arguments; expected 0 (factory) or 1 (factory taking a Case)`,
    )
  }
  throw new EntryPointError(`--agent target '${spec}' is not callable (got ${typeName(obj)}). ${FACTORY_HINT}`)
}

/**
 * Classify a resolved object passed as `--task`.
 *
 * The value must be a callable accepting exactly one positional argument
 * (the `Case`). Wrong-arity callables are rejected here so the failure
 * surfaces at resolution time with a clear message.
 */
export function classifyTask(obj: unknown, spec: string): ResolvedEntryPoint {
  if (typeof obj !== 'function') {
    throw new EntryPointError(`--task target '${spec}' is not callable (got ${typeName(obj)})`)
  }
  const arity = callableArity(obj as (...args: never[]) => unknown)
  if (arity !== 1) {
    throw new EntryPointError(
      `--task target '${spec}' requires ${arity} positional arguments; expected exactly 1 (the Case)`,
    )
  }
  return { kind: 'task', obj, spec }
}

/** Convenience: `importAttr` then `classifyAgent`. */
export async function resolveAgent(spec: string): Promise<ResolvedEntryPoint> {
  return classifyAgent(await importAttr(spec), spec)
}

/** Convenience: `importAttr` then `classifyTask`. */
export async function resolveTask(spec: string): Promise<ResolvedEntryPoint> {
  return classifyTask(await importAttr(spec), spec)
}

/**
 * Resolve `--evaluator SPEC` into an instantiated `Evaluator`.
 *
 * Two forms are accepted:
 * - **Built-in shortname** (e.g. `"helpfulness"`, `"equals"`): looked up in
 *   {@link BUILTIN_EVALUATOR_SHORTNAMES} and instantiated with no arguments.
 * - **`MODULE:CLASS`** (contains `:`): resolved via {@link importAttr} and
 *   validated as an `Evaluator` subclass, then instantiated with no arguments.
 *
 * @throws EntryPointError When the spec is unknown, the resolved object isn't
 *   an `Evaluator` subclass, or instantiation fails.
 */
export async function resolveEvaluatorSpec(spec: string): Promise<Evaluator> {
  let cls: EvaluatorConstructor
  if (spec.includes(':')) {
    const value = await importAttr(spec)
    if (typeof value !== 'function' || !(value.prototype instanceof Evaluator)) {
      throw new EntryPointError(
        `--evaluator '${spec}' must reference a subclass of ` +
          `strands_evals.evaluators.Evaluator (got ${typeName(value)})`,
      )
    }
    cls = value as EvaluatorConstructor
  } else {
    const found = BUILTIN_EVALUATOR_SHORTNAMES[spec]
    if (!found) {
      const choices = Object.keys(BUILTIN_EVALUATOR_SHORTNAMES).sort().join(', ')
      throw new EntryPointError(
        `--evaluator '${spec}' is not a known built-in shortname. ` +
          `Choose from: ${choices}, or pass MODULE:CLASS for a custom evaluator.`,
      )
    }
    cls = found
  }

  try {
    return new cls()
  } catch (e) {
    throw new EntryPointError(
      `--evaluator '${spec}' could not be instantiated with no arguments: ${errorMessage(e)}. ` +
        `Configure it in an experiment file instead.`,
    )
  }
}

/**
 * Resolve `--custom-evaluator MODULE:CLASS` specs to Evaluator subclasses.
 *
 * Shared by `run` and `validate` so the validation rule cannot drift between
 * the two commands.
 *
 * @throws EntryPointError on a non-class value or a class that is not a subclass of `Evaluator`.
 */
export async function resolveCustomEvaluators(specs: string[]): Promise<EvaluatorConstructor[]> {
  const classes: EvaluatorConstructor[] = []
  for (const spec of specs) {
    const obj = await importAttr(spec)
    if (typeof obj !== 'function' || !(obj.prototype instanceof Evaluator)) {
      throw new EntryPointError(
        `--custom-evaluator '${spec}' must reference a subclass of ` +
          `strands_evals.evaluators.Evaluator (got ${typeName(obj)})`,
      )
    }
    classes.push(obj as EvaluatorConstructor)
  }
  return classes
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function typeName(value: unknown): string {
  if (value === null) return 'null'
  if (typeof value === 'function') return value.name || 'function'
  if (typeof value === 'object') return (value.constructor as { name?: string })?.name ?? 'object'
  return typeof value
}
