import { Agent, type AgentConfig, type Model, SlidingWindowConversationManager } from '@strands-agents/sdk'
import type { EvaluationData, EvaluationOutput, Interaction } from '../types/evaluation.js'
import { Evaluator } from './evaluator.js'
import { evaluationOutputSchema } from './output-evaluator.js'
import { judgeInteractionsTemplate as SYSTEM_PROMPT } from './prompt-templates/prompt-templates.js'

function formatValue(value: unknown): string {
  if (typeof value === 'string') return value
  const serialized = JSON.stringify(value)
  return serialized === undefined ? String(value) : serialized
}

export interface InteractionsEvaluatorOptions {
  rubric: string | Record<string, string>
  interactionDescription?: Record<string, unknown> | null
  model?: Model | string | null
  systemPrompt?: string
  includeInputs?: boolean
  name?: string
}

/**
 * An evaluator that is designed for evaluating interactions between agents or components.
 *
 * @property rubric The user-specified criteria for evaluating a collection of test cases.
 *   If the rubric is a string, then use the same rubric for all of the evaluations, else
 *   get the node-specific rubric for evaluation.
 * @property interactionDescription A dictionary describing the available interactions.
 * @property model A string representing the model-id for Bedrock to use, or a Model instance.
 * @property systemPrompt System prompt to guide model behavior.
 * @property includeInputs Whether to include inputs to the task in the evaluation or not.
 */
export class InteractionsEvaluator<Input = unknown, Output = unknown> extends Evaluator<Input, Output> {
  readonly rubric: string | Record<string, string>
  interactionDescription: Record<string, unknown> | null
  readonly model: Model | string | null
  readonly includeInputs: boolean
  readonly systemPrompt: string

  constructor(options: InteractionsEvaluatorOptions) {
    super({ name: options.name })
    this.rubric = options.rubric
    this.interactionDescription = options.interactionDescription ?? null
    this.model = options.model ?? null
    this.includeInputs = options.includeInputs ?? true
    this.systemPrompt = options.systemPrompt ?? SYSTEM_PROMPT
  }

  /** Update the description of the available interactions. */
  updateInteractionDescription(newDescription: Record<string, unknown>): void {
    this.interactionDescription = newDescription
  }

  /**
   * Get the rubric for the node involved in the interaction.
   *
   * @param nodeName The node involved in the interaction.
   * @returns The rubric for the given evaluation case.
   * @throws TypeError If the rubric is a dictionary that does not contain the node key.
   */
  getNodeRubric(nodeName: string): string {
    if (typeof this.rubric === 'string') return this.rubric // use the same rubric for all of the nodes
    const rubric = this.rubric[nodeName] // rubric for each node
    if (rubric === undefined) {
      throw new TypeError(`Please make sure the rubric dictionary contains the key '${nodeName}'.`)
    }
    return rubric
  }

  /**
   * Compose the prompt for the given evaluation case.
   *
   * @param evaluationCase The test case with all of the necessary context to be evaluated.
   * @param currentCaseI The index of the current interaction in the list of interactions.
   * @param isLast Whether the current interaction is the last interaction in the list of interactions.
   * @returns The prompt for the given evaluation case.
   */
  composePrompt(evaluationCase: EvaluationData<Input, Output>, currentCaseI: number, isLast: boolean): string {
    let evaluationPrompt = isLast
      ? 'Evaluate this final interaction. THE FINAL SCORE MUST BE A DECIMAL BETWEEN 0.0 AND 1.0 ' +
        '(NOT 0 to 10 OR 0 to 100). Your reasoning should include information from all of the ' +
        'previous interactions evaluated.\n'
      : 'Evaluate this interaction. THE SCORE MUST BE A DECIMAL BETWEEN 0.0 AND 1.0 ' + '(NOT 0 to 10 OR 0 to 100). \n'

    const interactions = evaluationCase.actualInteractions

    if (this.includeInputs) {
      if (
        Array.isArray(evaluationCase.input) &&
        Array.isArray(interactions) &&
        evaluationCase.input.length === interactions.length
      ) {
        evaluationPrompt += `<Input>${formatValue(evaluationCase.input[currentCaseI])}</Input>\n`
      } else if (currentCaseI === 0) {
        // only include the input for the first interaction
        evaluationPrompt += `<Input>${formatValue(evaluationCase.input)}</Input>\n`
      }
    }

    const interaction: Interaction = interactions?.[currentCaseI] ?? {}
    const nodeName = interaction.nodeName ?? null
    const dependencies = interaction.dependencies ?? null
    const messages = interaction.messages ?? null
    if (nodeName === null && dependencies === null && messages === null) {
      throw new TypeError(
        "Please make sure the task function returns a dictionary with the key 'interactions' " +
          "that contains a list of Interactions with 'nodeName', and/or 'dependencies', " +
          "and/or 'messages'.",
      )
    }

    evaluationPrompt += `<Interaction> Node Name: ${formatNullable(nodeName)}, Depends on ${formatNullable(
      dependencies,
    )} \n Message: ${formatNullable(messages)} </Interaction>\n`

    if (evaluationCase.expectedInteractions?.length) {
      const expected = evaluationCase.expectedInteractions
      const expectedInteractionsCount = expected.length
      // quick overview of the whole sequence
      const expectedNodesSequence = expected.map((item) => item.nodeName ?? null)
      evaluationPrompt += `<ExpectedSequence>${formatValue(expectedNodesSequence)}</ExpectedSequence>\n`
      // include a short window of interactions that may be relevant (at most 3)
      const relevant = expected.slice(
        Math.max(0, currentCaseI - 1),
        Math.min(expectedInteractionsCount, currentCaseI + 2),
      )
      for (const rel of relevant) {
        evaluationPrompt += `<RelevantExpectedInteraction> Node Name: ${formatNullable(
          rel.nodeName ?? null,
        )}, Depends on ${formatNullable(rel.dependencies ?? null)}, Message: ${formatNullable(
          rel.messages ?? null,
        )} </RelevantExpectedInteraction>\n`
      }
    }

    if (isLast) {
      // only include the actual output of the whole interaction in the last interaction
      if (evaluationCase.actualOutput) {
        evaluationPrompt += `<Output>${formatValue(evaluationCase.actualOutput)}</Output>\n`
      }
      if (evaluationCase.expectedOutput) {
        evaluationPrompt += `<ExpectedOutput>${formatValue(evaluationCase.expectedOutput)}</ExpectedOutput>\n`
      }
    }

    if (this.interactionDescription && Object.keys(this.interactionDescription).length > 0) {
      evaluationPrompt += `<InteractionDescription>${formatValue(this.interactionDescription)}</InteractionDescription>\n`
    }

    if (nodeName !== null) {
      evaluationPrompt += `<Rubric>${this.getNodeRubric(nodeName)}</Rubric>`
    }

    return evaluationPrompt
  }

  override async evaluate(evaluationCase: EvaluationData<Input, Output>): Promise<EvaluationOutput[]> {
    const interactions = evaluationCase.actualInteractions
    if (interactions === null || interactions === undefined) {
      throw new TypeError(
        "Please make sure the task function returns a dictionary with the key 'interactions' " +
          'of type list[Interaction].',
      )
    }
    const numInteractions = interactions.length

    if (numInteractions === 0) {
      return [
        {
          score: 0.0,
          testPass: false,
          reason: 'No interactions were evaluated. Ensure actual_interactions is not empty.',
        },
      ]
    }

    const config: AgentConfig = {
      systemPrompt: this.systemPrompt,
      printer: false,
      conversationManager: new SlidingWindowConversationManager({ windowSize: numInteractions }),
      ...(this.model != null && { model: this.model }),
    }
    const agent = new Agent(config)

    const results: EvaluationOutput[] = []
    for (let i = 0; i < numInteractions; i += 1) {
      const isLast = i === numInteractions - 1
      const evaluationPrompt = this.composePrompt(evaluationCase, i, isLast)
      const result = await agent.invoke(evaluationPrompt, { structuredOutputSchema: evaluationOutputSchema })
      if (result.structuredOutput === undefined) throw new TypeError('Judge did not return structured output')
      results.push(evaluationOutputSchema.parse(result.structuredOutput))
    }

    return results
  }

  override toJSON(): Record<string, unknown> {
    return {
      ...super.toJSON(),
      rubric: this.rubric,
      ...this.serializeModel(this.model),
      ...(this.interactionDescription && { interaction_description: this.interactionDescription }),
      ...(this.systemPrompt !== SYSTEM_PROMPT && { system_prompt: this.systemPrompt }),
      ...(this.includeInputs !== true && { include_inputs: false }),
    }
  }
}

/** Format a nullable value the way Python's f-string does (None → "null" here for JS parity with existing tests). */
function formatNullable(value: unknown): string {
  if (value === null || value === undefined) return 'null'
  return formatValue(value)
}
