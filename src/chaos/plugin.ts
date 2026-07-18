/**
 * Chaos Plugin for Strands Agents.
 *
 * Implements chaos injection as a standard Strands Plugin using the SDK's
 * native hook system (BeforeToolCallEvent / AfterToolCallEvent).
 *
 * The plugin reads the active ChaosCase from a module-level context handle at
 * hook time. The ChaosExperiment manages the context lifecycle.
 */

import {
  AfterToolCallEvent,
  BeforeToolCallEvent,
  JsonBlock,
  TextBlock,
  ToolResultBlock,
  type LocalAgent,
  type Plugin,
  type ToolResultContent,
} from '@strands-agents/sdk'
import { currentChaosCase } from './context.js'
import { isPlainObject, TruncateFields, type ToolEffect } from './effects.js'

/**
 * Strands Plugin that injects deterministic chaos based on the active ChaosCase.
 *
 * The plugin intercepts tool calls via Strands' native hook system:
 * - BeforeToolCallEvent: cancels tool calls for pre-hook effects (Timeout, NetworkError, etc.)
 * - AfterToolCallEvent: corrupts tool responses for post-hook effects (TruncateFields, etc.)
 *
 * The active ChaosCase is managed via a context handle (set by ChaosExperiment).
 * When no ChaosCase is active or the case has no effects, all tools behave normally.
 *
 * Note: Python registers the hooks with a ``@hook`` decorator on the plugin
 * methods. The Strands TypeScript SDK has no such decorator; the faithful
 * adaptation is to register the handlers in ``initAgent`` via ``agent.addHook``,
 * which the SDK invokes when the plugin is attached to an agent.
 */
export class ChaosPlugin implements Plugin {
  readonly name = 'chaos-testing'

  initAgent(agent: LocalAgent): void {
    agent.addHook(BeforeToolCallEvent, (event) => this.beforeToolCall(event))
    agent.addHook(AfterToolCallEvent, (event) => this.afterToolCall(event))
  }

  /**
   * Intercept tool calls to inject pre-hook (error) effects.
   *
   * For pre-hook effects (Timeout, NetworkError, ExecutionError,
   * ValidationError), cancels the tool call with the effect's errorMessage
   * before the tool executes. First pre-hook effect wins (tool is cancelled once).
   */
  beforeToolCall(event: BeforeToolCallEvent): void {
    const effects = currentChaosCase.get()?.toolEffects[event.toolUse.name] ?? []
    const effect = effects.find((candidate) => candidate.hook === 'pre')
    if (effect) event.cancel = String(effect.apply())
  }

  /**
   * Intercept tool results to inject post-hook (corruption) effects.
   *
   * For corruption effects (TruncateFields, RemoveFields, CorruptValues),
   * applies effect.apply() to content blocks in the tool response. All post-hook
   * effects are applied sequentially (they compose).
   */
  afterToolCall(event: AfterToolCallEvent): void {
    const effects = currentChaosCase.get()?.toolEffects[event.toolUse.name] ?? []
    let content: unknown[] | undefined = event.result?.content
    if (!content) return
    for (const effect of effects) {
      if (effect.hook === 'post') content = this.applyToBlocks(effect, content)
    }
    if (event.result instanceof ToolResultBlock) {
      event.result = new ToolResultBlock({
        toolUseId: event.result.toolUseId,
        status: event.result.status,
        content: content as ToolResultContent[],
        ...(event.result.error && { error: event.result.error }),
      })
    } else {
      ;(event.result as any).content = content
    }
  }

  /** Apply effect to text/json blocks in a content list. */
  private applyToBlocks(effect: ToolEffect, blocks: unknown[]): unknown[] {
    return blocks.map((block) => {
      if (block instanceof JsonBlock) return new JsonBlock({ json: effect.apply(block.json) as any })
      if (!(block instanceof TextBlock) && !isPlainObject(block)) return block
      const text = block instanceof TextBlock ? block.text : block.text
      if (typeof text !== 'string') return block
      let replacement: string | undefined
      try {
        const parsed: unknown = JSON.parse(text)
        if (isPlainObject(parsed)) replacement = JSON.stringify(effect.apply(parsed))
      } catch {
        if (effect instanceof TruncateFields) replacement = text.slice(0, effect.maxLength)
      }
      if (replacement === undefined) return block
      return block instanceof TextBlock ? new TextBlock(replacement) : { ...block, text: replacement }
    })
  }
}
