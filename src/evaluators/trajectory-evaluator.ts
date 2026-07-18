import { FunctionTool, type Model, type ToolList } from '@strands-agents/sdk'
import type { EvaluationData, EvaluationOutput } from '../types/evaluation.js'
import { anyOrderMatchScorer, exactMatchScorer, inOrderMatchScorer } from '../tools/evaluation-tools.js'
import { Evaluator } from './evaluator.js'
import { composeTestPrompt } from './prompt-templates/case-prompt-template.js'
import { evaluationOutputSchema } from './output-evaluator.js'
import { judgeTrajectoryTemplateTools as SYSTEM_PROMPT } from './prompt-templates/prompt-templates.js'

function scorerTool(
  name: string,
  description: string,
  callback: (actual: unknown[], expected: unknown[]) => number,
): FunctionTool {
  return new FunctionTool({
    name,
    description,
    inputSchema: {
      type: 'object',
      properties: {
        actualTrajectory: { type: 'array' },
        expectedTrajectory: { type: 'array' },
      },
      required: ['actualTrajectory', 'expectedTrajectory'],
    },
    callback: (input: unknown) => {
      const { actualTrajectory, expectedTrajectory } = input as {
        actualTrajectory: unknown[]
        expectedTrajectory: unknown[]
      }
      return callback(actualTrajectory, expectedTrajectory)
    },
  })
}

export interface TrajectoryEvaluatorOptions {
  rubric: string
  trajectoryDescription?: Record<string, unknown> | null
  model?: Model | string | null
  systemPrompt?: string
  includeInputs?: boolean
  name?: string
}

/**
 * An evaluator that is trajectory-based.
 *
 * @property rubric The user-specified criteria for evaluating a collection of test cases.
 * @property trajectoryDescription A description of the available trajectory types. eg. tool descriptions
 * @property model A string representing the model-id for Bedrock to use, or a Model instance.
 * @property systemPrompt System prompt to guide model behavior.
 * @property includeInputs Whether to include inputs to the task in the evaluation or not.
 */
export class TrajectoryEvaluator<Input = unknown, Output = unknown> extends Evaluator<Input, Output> {
  readonly rubric: string
  trajectoryDescription: Record<string, unknown> | null
  readonly model: Model | string | null
  readonly includeInputs: boolean
  readonly systemPrompt: string
  // The scorer tools available to the judge (mirrors Python's `_tools`).
  protected readonly tools: ToolList

  constructor(options: TrajectoryEvaluatorOptions) {
    super({ name: options.name })
    this.rubric = options.rubric
    this.trajectoryDescription = options.trajectoryDescription ?? null
    this.model = options.model ?? null
    this.includeInputs = options.includeInputs ?? true
    this.tools = [
      scorerTool('exact_match_scorer', 'Score exact trajectory equality', exactMatchScorer),
      scorerTool('in_order_match_scorer', 'Score expected actions occurring in order', inOrderMatchScorer),
      scorerTool('any_order_match_scorer', 'Score expected actions in any order', anyOrderMatchScorer),
    ]
    this.systemPrompt = options.systemPrompt ?? SYSTEM_PROMPT
  }

  /** Update the description of the available trajectories. */
  updateTrajectoryDescription(newDescription: Record<string, unknown>): void {
    this.trajectoryDescription = newDescription
  }

  override async evaluate(evaluationCase: EvaluationData<Input, Output>): Promise<EvaluationOutput[]> {
    const evaluationPrompt = composeTestPrompt(evaluationCase, this.rubric, this.includeInputs, true)
    const output = await this.invokeStructured(evaluationOutputSchema, evaluationPrompt, {
      model: this.model,
      systemPrompt: this.systemPrompt,
      tools: this.tools,
    })
    return [output]
  }

  override toJSON(): Record<string, unknown> {
    return {
      ...super.toJSON(),
      rubric: this.rubric,
      ...this.serializeModel(this.model),
      ...(this.trajectoryDescription && { trajectory_description: this.trajectoryDescription }),
      ...(this.systemPrompt !== SYSTEM_PROMPT && { system_prompt: this.systemPrompt }),
      ...(this.includeInputs !== true && { include_inputs: false }),
    }
  }
}
