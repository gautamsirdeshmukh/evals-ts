import { Agent, type AgentConfig, type Model } from '@strands-agents/sdk'
import { z } from 'zod'
import { DEFAULT_PLANNING_SYSTEM_PROMPT } from './prompt-template/prompt-templates.js'

/** Represents a single topic for test case generation. */
export const TopicSchema = z.object({
  title: z.string(),
  description: z.string(),
  keyAspects: z.array(z.string()),
})

/** Represents a complete topic plan with multiple topics. */
export const TopicPlanSchema = z.object({
  topics: z.array(TopicSchema),
})

export type Topic = z.infer<typeof TopicSchema>
export type TopicPlan = z.infer<typeof TopicPlanSchema>

export interface TopicPlannerOptions {
  model?: Model | string
  planningPrompt?: string
  agentFactory?: (config: AgentConfig) => Agent
}

/** Plans diverse topics for test case generation based on agent context. */
export class TopicPlanner {
  readonly model: Model | string | undefined
  readonly planningPrompt: string
  private readonly agentFactory: (config: AgentConfig) => Agent

  constructor(options: TopicPlannerOptions = {}) {
    this.model = options.model
    this.planningPrompt = options.planningPrompt ?? DEFAULT_PLANNING_SYSTEM_PROMPT
    this.agentFactory = options.agentFactory ?? ((config) => new Agent(config))
  }

  /** Generate a strategic plan of diverse topics for test case generation. */
  async planTopics(context: string, taskDescription: string, numTopics: number, numCases: number): Promise<TopicPlan> {
    assertPositiveInteger(numTopics, 'numTopics')
    assertPositiveInteger(numCases, 'numCases')
    const casesPerTopic = Math.ceil(numCases / numTopics)

    const agent = this.agentFactory({
      systemPrompt: this.planningPrompt,
      printer: false,
      ...(this.model !== undefined && { model: this.model }),
    })

    const prompt = `
Generate ${numTopics} diverse topics for creating ${numCases} test cases.

Agent Context:
${context}

Task Description:
${taskDescription}

Requirements:
- Create exactly ${numTopics} distinct topics
- Each topic will generate approximately ${casesPerTopic} test cases
- Include 2-5 key aspects per topic that test cases should explore
- Ensure topics span different complexity levels and use cases
- Make topics diverse and non-overlapping`

    const result = await agent.invoke(prompt, { structuredOutputSchema: TopicPlanSchema })
    const plan = TopicPlanSchema.parse(result.structuredOutput)

    // Truncate to at most numTopics if the model returned extras.
    return { topics: plan.topics.slice(0, numTopics) }
  }
}

function assertPositiveInteger(value: number, name: string): void {
  if (!Number.isInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a positive integer`)
  }
}
