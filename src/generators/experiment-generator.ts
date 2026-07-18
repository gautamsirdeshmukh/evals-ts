import { Agent, type AgentConfig, type Model } from '@strands-agents/sdk'
import { z } from 'zod'
import { Case } from '../case.js'
import { Evaluator, InteractionsEvaluator, OutputEvaluator, TrajectoryEvaluator } from '../evaluators/index.js'
import { Experiment } from '../experiment.js'
import {
  generateCaseTemplate as CASE_SYSTEM_PROMPT,
  generateRubricTemplate as RUBRIC_SYSTEM_PROMPT,
} from './prompt-template/prompt-templates.js'
import { TopicPlanner } from './topic-planner.js'

type EvaluatorConstructor = new (options: any) => Evaluator

export interface ExperimentGeneratorOptions<InputSchema extends z.ZodType, OutputSchema extends z.ZodType> {
  inputSchema: InputSchema
  outputSchema: OutputSchema
  includeExpectedOutput?: boolean
  includeExpectedTrajectory?: boolean
  includeExpectedInteractions?: boolean
  includeMetadata?: boolean
  model?: Model | string
  maxParallelCases?: number
  rubricSystemPrompt?: string
  caseSystemPrompt?: string
  agentFactory?: (config: AgentConfig) => Agent
}

/**
 * Generates evaluation experiments with test cases and rubrics for LLM-based evaluators for agent assessment.
 *
 * This class creates structured test cases and evaluation rubrics tailored to specific tasks
 * and domains, enabling comprehensive evaluation of agents' performance.
 */
export class ExperimentGenerator<
  InputSchema extends z.ZodType = z.ZodType,
  OutputSchema extends z.ZodType = z.ZodType,
> {
  readonly model: Model | string | undefined
  readonly inputSchema: InputSchema
  readonly outputSchema: OutputSchema
  readonly maxParallelCases: number
  readonly rubricSystemPrompt: string
  readonly caseSystemPrompt: string
  readonly includeExpectedOutput: boolean
  readonly includeExpectedTrajectory: boolean
  readonly includeExpectedInteractions: boolean
  readonly includeMetadata: boolean

  /**
   * Default evaluator types that support generated rubrics, mapped to the
   * description used to steer rubric generation (mirrors Python's
   * ``_default_evaluators``).
   */
  readonly defaultEvaluators: Map<EvaluatorConstructor, string> = new Map<EvaluatorConstructor, string>([
    [
      OutputEvaluator,
      "evaluates only the output response, don't include information about trajectory nor interactions even if provided",
    ],
    [
      TrajectoryEvaluator,
      "evaluates the trajectory and output if provided, don't include info about interactions even if provided",
    ],
    [
      InteractionsEvaluator,
      "evaluates the interactions and output if provided, don't include info about trajectory even if provided",
    ],
  ])

  private readonly caseSchema: z.ZodType
  private readonly agentFactory: (config: AgentConfig) => Agent

  /**
   * Initialize the experiment generator with configuration for test case structure.
   *
   * @param options.inputSchema Schema for input data of test cases.
   * @param options.outputSchema Schema for expected output data.
   * @param options.includeExpectedOutput Whether to include expected outputs in test cases.
   * @param options.includeExpectedTrajectory Whether to include expected tool/action trajectories.
   * @param options.includeExpectedInteractions Whether to include expected interaction sequences.
   * @param options.includeMetadata Whether to include metadata fields in test cases.
   * @param options.model Model identifier for the generation agent, defaults to strands' default model.
   * @param options.maxParallelCases Maximum number of test cases to generate in parallel.
   * @param options.rubricSystemPrompt System prompt for rubric generation.
   * @param options.caseSystemPrompt System prompt for test case generation.
   */
  constructor(options: ExperimentGeneratorOptions<InputSchema, OutputSchema>) {
    this.model = options.model
    this.inputSchema = options.inputSchema
    this.outputSchema = options.outputSchema
    this.maxParallelCases = options.maxParallelCases ?? 10
    assertPositiveInteger(this.maxParallelCases, 'maxParallelCases')
    this.rubricSystemPrompt = options.rubricSystemPrompt ?? RUBRIC_SYSTEM_PROMPT
    this.caseSystemPrompt = options.caseSystemPrompt ?? CASE_SYSTEM_PROMPT
    this.includeExpectedOutput = options.includeExpectedOutput ?? true
    this.includeExpectedTrajectory = options.includeExpectedTrajectory ?? false
    this.includeExpectedInteractions = options.includeExpectedInteractions ?? false
    this.includeMetadata = options.includeMetadata ?? false
    this.agentFactory = options.agentFactory ?? ((config) => new Agent(config))

    // Create schema for Case with stricter/literal types, excluding any fields not needed.
    const shape: Record<string, z.ZodType> = {
      name: z.string(),
      input: this.inputSchema,
    }
    if (this.includeExpectedOutput) shape.expectedOutput = this.outputSchema
    if (this.includeExpectedTrajectory) shape.expectedTrajectory = z.array(z.unknown())
    if (this.includeExpectedInteractions) {
      shape.expectedInteractions = z.array(
        z.object({
          nodeName: z.string().optional(),
          dependencies: z.array(z.unknown()).optional(),
          messages: z.array(z.unknown()).optional(),
        }),
      )
    }
    if (this.includeMetadata) shape.metadata = z.record(z.string(), z.unknown())
    this.caseSchema = z.object(shape)
  }

  /**
   * Generate test cases using parallel workers.
   *
   * @param prompt Generation prompt describing the test case requirements.
   * @param options.numCases Number of test cases to generate.
   * @param options.messageHistory Optional conversation history for context.
   * @param options.numTopics Optional number of topics for diverse coverage.
   *   If undefined, generates all cases from the single prompt.
   *   If specified, expands prompt into multiple topic-specific prompts.
   * @returns List of generated Case objects matching the configured schema.
   */
  async generateCases(
    prompt: string,
    options: {
      numCases?: number
      messageHistory?: AgentConfig['messages']
      numTopics?: number
    } = {},
  ): Promise<Case[]> {
    const numCases = options.numCases ?? 5
    assertPositiveInteger(numCases, 'numCases')
    const promptSpecs = await this.preparePrompts(prompt, numCases, options.numTopics)
    const batches: Case[][] = []
    for (const [promptText, casesForPrompt] of promptSpecs) {
      batches.push(await this.generateBatch(promptText, casesForPrompt, options.messageHistory))
    }
    return batches.flat()
  }

  /**
   * Create an evaluator instance with a generated rubric.
   *
   * Currently supports default evaluators: OutputEvaluator, TrajectoryEvaluator,
   * and InteractionsEvaluator. Generates task-specific rubrics for evaluation.
   *
   * @throws RangeError-like Error if evaluator is not one of the supported default evaluators.
   */
  async constructEvaluator(
    prompt: string,
    EvaluatorType: EvaluatorConstructor,
    messageHistory?: AgentConfig['messages'],
  ): Promise<Evaluator> {
    if (!this.defaultEvaluators.has(EvaluatorType)) {
      throw new Error(
        `${EvaluatorType.name} is not a default evaluator that needs a rubric. Please use one of the ` +
          `default evaluators: ${[...this.defaultEvaluators.keys()].map((e) => e.name).join(', ')}.`,
      )
    }

    const agent = this.agentFactory({
      systemPrompt: this.rubricSystemPrompt,
      messages: messageHistory ?? [],
      printer: false,
      ...(this.model !== undefined && { model: this.model }),
    })
    const evaluatorName = EvaluatorType.name
    const evaluatorDesc = this.defaultEvaluators.get(EvaluatorType)!
    const evaluatorInfo = `The evaluator selected is ${evaluatorName}. This evaluator ${evaluatorDesc}.`
    const finalPrompt =
      prompt +
      evaluatorInfo +
      `
        IMPORTANT: Your response must be ONLY a few sentences describing how to evaluate the test cases.`

    const rubric = await agent.invoke(finalPrompt)
    return new EvaluatorType({ rubric: String(rubric) })
  }

  /**
   * Generate an experiment from scratch based on specified topics and task description.
   */
  async fromScratch(
    topics: string[],
    taskDescription: string,
    options: { numCases?: number; evaluator?: EvaluatorConstructor } = {},
  ): Promise<Experiment> {
    const topicsStr = topics.join(' ')
    const casePrompt = `Create test cases for the following topics: ${topicsStr} for this task: ${taskDescription}.`
    const cases = await this.generateCases(casePrompt, {
      ...(options.numCases !== undefined && { numCases: options.numCases }),
    })
    if (options.evaluator) {
      const rubricPrompt = `Create a rubric for the following topics: ${topicsStr} for this task: ${taskDescription}.`
      const evaluator = await this.constructEvaluator(rubricPrompt, options.evaluator)
      return new Experiment({ cases, evaluators: [evaluator] })
    }
    return new Experiment({ cases })
  }

  /**
   * Generate an experiment based on specific context that test cases should reference.
   */
  async fromContext(
    context: string,
    taskDescription: string,
    options: {
      numCases?: number
      evaluator?: EvaluatorConstructor
      numTopics?: number
    } = {},
  ): Promise<Experiment> {
    const cases = await this.generateCases(
      `Create test cases with the following context: ${context}. Ensure that the questions can be ` +
        `answer using the provided context for this task: ${taskDescription} `,
      {
        ...(options.numCases !== undefined && { numCases: options.numCases }),
        ...(options.numTopics !== undefined && { numTopics: options.numTopics }),
      },
    )
    if (options.evaluator) {
      const evaluator = await this.constructEvaluator(
        `Create a rubric with the following context: ${context} for this task: ${taskDescription} `,
        options.evaluator,
      )
      return new Experiment({ cases, evaluators: [evaluator] })
    }
    return new Experiment({ cases })
  }

  /**
   * Generate a new experiment using an existing experiment as reference.
   */
  async fromExperiment(
    sourceExperiment: Experiment,
    taskDescription: string,
    options: { numCases?: number; extraInformation?: string } = {},
  ): Promise<Experiment> {
    const sourceCases = sourceExperiment.cases
    const sourceEvaluators = sourceExperiment.evaluators

    // Construct messages to initialize the agent with context about the previous test cases.
    const messages: AgentConfig['messages'] = [
      { role: 'user', content: [{ text: 'Here are the reference test cases: ' }] },
    ]
    const casesStringList = sourceCases.map((c, i) => ({ text: `${i}. ${JSON.stringify(c.toJSON())}` }))
    messages!.push({ role: 'user', content: casesStringList })

    const newCases = await this.generateCases(
      `Create new test cases similar to the reference cases. Ensure that the input and output ` +
        `are relevant for this task: ${taskDescription}. Here are some extra information: ` +
        `${options.extraInformation}.`,
      {
        ...(options.numCases !== undefined && { numCases: options.numCases }),
        messageHistory: messages,
      },
    )

    const newEvaluators: Evaluator[] = []
    for (const sourceEvaluator of sourceEvaluators) {
      const EvaluatorType = sourceEvaluator.constructor as EvaluatorConstructor
      if (this.defaultEvaluators.has(EvaluatorType)) {
        const sourceRubric = (sourceEvaluator as unknown as { rubric: string }).rubric
        const newEvaluator = await this.constructEvaluator(
          `Create a new rubric based on the reference rubric. Ensure that the rubric is relevant ` +
            `for this task: ${taskDescription}. Here are some extra information: ${options.extraInformation}.`,
          EvaluatorType,
          [{ role: 'user', content: [{ text: sourceRubric }] }],
        )
        newEvaluators.push(newEvaluator)
      } else {
        newEvaluators.push(new Evaluator())
      }
    }

    return new Experiment({ cases: newCases, evaluators: newEvaluators.length > 0 ? newEvaluators : [new Evaluator()] })
  }

  /**
   * Update an existing experiment by adding new test cases and/or updating the evaluator.
   */
  async updateCurrentExperiment(
    sourceExperiment: Experiment,
    taskDescription: string,
    options: {
      numCases?: number
      context?: string
      addNewCases?: boolean
      addNewRubric?: boolean
      newEvaluatorType?: EvaluatorConstructor
    } = {},
  ): Promise<Experiment> {
    const addNewCases = options.addNewCases ?? true
    const addNewRubric = options.addNewRubric ?? true
    const sourceCases = sourceExperiment.cases
    const sourceEvaluators = sourceExperiment.evaluators

    let newCases: Case[] = []
    if (addNewCases) {
      // Construct messages to initialize the agent with context about the previous test cases.
      const messages: AgentConfig['messages'] = [
        { role: 'user', content: [{ text: 'Here are the current test cases: ' }] },
      ]
      const casesStringList = sourceCases.map((c, i) => ({ text: `${i}. ${JSON.stringify(c.toJSON())}` }))
      messages!.push({ role: 'user', content: casesStringList })
      newCases = await this.generateCases(
        `Create new test cases, expanding on previous cases for the following context: ${options.context}. ` +
          `Ensure that the input and output are relevant for this task: ${taskDescription}.`,
        {
          ...(options.numCases !== undefined && { numCases: options.numCases }),
          messageHistory: messages,
        },
      )
    }

    let newEvaluators: Evaluator[] = []
    if (addNewRubric) {
      for (const sourceEvaluator of sourceEvaluators) {
        const EvaluatorType = options.newEvaluatorType ?? (sourceEvaluator.constructor as EvaluatorConstructor)

        if (this.defaultEvaluators.has(EvaluatorType)) {
          const sourceRubric = this.defaultEvaluators.has(sourceEvaluator.constructor as EvaluatorConstructor)
            ? (sourceEvaluator as unknown as { rubric: string }).rubric
            : null
          const newEvaluator = await this.constructEvaluator(
            `Create a new rubric based on the reference rubric if provided for the following ` +
              `context: ${options.context}. Ensure that the rubric is relevant for this task: ${taskDescription}.`,
            EvaluatorType,
            sourceRubric !== null ? [{ role: 'user', content: [{ text: sourceRubric }] }] : undefined,
          )
          newEvaluators.push(newEvaluator)
        } else {
          newEvaluators.push(sourceEvaluator)
        }
      }
    } else {
      newEvaluators = [...sourceEvaluators]
    }

    return new Experiment({
      cases: addNewCases ? [...sourceCases, ...newCases] : sourceCases,
      evaluators: addNewRubric ? newEvaluators : sourceEvaluators,
    })
  }

  /**
   * Prepare generation prompts, optionally expanding via topic planning.
   *
   * @returns List of [prompt, numCases] tuples. Always returns at least one prompt.
   */
  protected async preparePrompts(
    basePrompt: string,
    numCases: number,
    numTopics?: number,
  ): Promise<[string, number][]> {
    if (numTopics === undefined) {
      return [[basePrompt, numCases]]
    }

    const topicPlanner = new TopicPlanner({
      agentFactory: this.agentFactory,
      ...(this.model !== undefined && { model: this.model }),
    })

    let topicPlan
    try {
      topicPlan = await topicPlanner.planTopics(basePrompt, '', numTopics, numCases)
    } catch {
      // Topic planning failed. Fall back to the single prompt.
      return [[basePrompt, numCases]]
    }

    if (topicPlan.topics.length === 0) {
      return [[basePrompt, numCases]]
    }

    // Distribute cases across topics.
    const casesPerTopic = Math.ceil(numCases / topicPlan.topics.length)
    const promptSpecs: [string, number][] = []

    let numGeneratedCases = 0
    for (const topic of topicPlan.topics) {
      const remaining = numCases - numGeneratedCases
      if (remaining <= 0) {
        break
      }

      const topicCases = Math.min(casesPerTopic, remaining)
      const topicPrompt = `
                ${basePrompt}
                Focus on this topic:
                - ${topic.title}: ${topic.description}
                - Key aspects: ${topic.keyAspects.join(', ')}
            `

      promptSpecs.push([topicPrompt, topicCases])
      numGeneratedCases += topicCases
    }

    return promptSpecs
  }

  /** Generate a batch of cases using the existing worker pattern. */
  private async generateBatch(
    prompt: string,
    numCases: number,
    messageHistory?: AgentConfig['messages'],
  ): Promise<Case[]> {
    const results: Case[] = []
    let nextIndex = 0

    const worker = async (): Promise<void> => {
      const caseGenerator = this.agentFactory({
        systemPrompt: this.caseSystemPrompt,
        messages: messageHistory ?? [],
        printer: false,
        ...(this.model !== undefined && { model: this.model }),
      })

      while (true) {
        const i = nextIndex
        nextIndex += 1
        if (i >= numCases) {
          return
        }
        let difficulty = 'medium'
        if (i < numCases * 0.3) {
          difficulty = 'easy'
        } else if (i > numCases * 0.8) {
          difficulty = 'hard'
        }
        try {
          const fullPrompt = prompt + `Ensure that the test case has a difficulty level of ${difficulty}.`
          const genCase = await caseGenerator.invoke(fullPrompt, { structuredOutputSchema: this.caseSchema })
          results.push(Case.fromJSON(this.caseSchema.parse(genCase.structuredOutput) as Record<string, unknown>))
        } catch {
          // One malformed model response should not discard successfully generated cases.
        }
      }
    }

    const numWorkers = Math.min(this.maxParallelCases, numCases)
    await Promise.all(Array.from({ length: numWorkers }, () => worker()))

    return results
  }
}

function assertPositiveInteger(value: number, name: string): void {
  if (!Number.isInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a positive integer`)
  }
}
