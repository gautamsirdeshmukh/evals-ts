import type { Agent } from '@strands-agents/sdk'
import { describe, expect, it, vi } from 'vitest'
import { TopicPlanner } from './topic-planner.js'

/**
 * Build a stub Agent whose invoke() resolves the given value. Mirrors Python's
 * @patch("...topic_planner.Agent") with a mock whose structured_output_async
 * returns a TopicPlan.
 */
function fakeAgent(invoke: (prompt: unknown, options?: Record<string, unknown>) => Promise<unknown>): Agent {
  return { invoke } as unknown as Agent
}

describe('TopicPlanner', () => {
  it('test_topic_planner_plan_topics_async', async () => {
    const invoke = vi.fn().mockResolvedValue({
      structuredOutput: {
        topics: [
          { title: 'Topic 1', description: 'Desc 1', keyAspects: ['aspect1', 'aspect2'] },
          { title: 'Topic 2', description: 'Desc 2', keyAspects: ['aspect3'] },
        ],
      },
    })
    const planner = new TopicPlanner({ agentFactory: () => fakeAgent(invoke) })

    const result = await planner.planTopics('context', 'task', 2, 10)

    expect(result.topics).toHaveLength(2)
    expect(result.topics.every((t) => typeof t.title === 'string' && Array.isArray(t.keyAspects))).toBe(true)
  })
})
