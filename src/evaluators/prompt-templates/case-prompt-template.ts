import type { EvaluationData } from '../../types/evaluation.js'

/**
 * Compose the prompt for a test case evaluation.
 *
 * @param evaluationCase The evaluation data containing input, output, and trajectory information
 * @param rubric The evaluation criteria to be applied
 * @param includeInputs Whether to include the input in the prompt
 * @param usesTrajectory Whether this is a trajectory-based evaluation
 * @param trajectoryDescription A description of the type of trajectory expected for this evaluation.
 * @param usesEnvironmentState Whether this is an environment-state-based evaluation
 * @returns The formatted evaluation prompt
 * @throws Error If actualOutput is missing for output-only evaluations
 * @throws Error If actualTrajectory is missing for trajectory evaluations
 * @throws Error If actualEnvironmentState is missing for environment state evaluations
 */
export function composeTestPrompt(
  evaluationCase: EvaluationData,
  rubric: string,
  includeInputs: boolean,
  usesTrajectory = false,
  trajectoryDescription: Record<string, unknown> | null = null,
  usesEnvironmentState = false,
): string {
  let evaluationPrompt =
    'Evaluate this singular test case. THE FINAL SCORE MUST BE A DECIMAL BETWEEN 0.0 AND 1.0 (NOT 0 to 10 OR 0 to 100). \n'
  if (includeInputs) {
    evaluationPrompt += `<Input>${formatValue(evaluationCase.input)}</Input>\n`
  }

  if (usesTrajectory || usesEnvironmentState) {
    // these evaluations don't require actualOutput
    if (isTruthy(evaluationCase.actualOutput)) {
      evaluationPrompt += `<Output>${formatValue(evaluationCase.actualOutput)}</Output>\n`
    }
  } else {
    if (evaluationCase.actualOutput === null || evaluationCase.actualOutput === undefined) {
      throw new Error("Please make sure the task function return the output or a dictionary with the key 'output'.")
    }
    evaluationPrompt += `<Output>${formatValue(evaluationCase.actualOutput)}</Output>\n`
  }

  if (isTruthy(evaluationCase.expectedOutput)) {
    evaluationPrompt += `<ExpectedOutput>${formatValue(evaluationCase.expectedOutput)}</ExpectedOutput>\n`
  }

  if (usesTrajectory) {
    // trajectory evaluations require actualTrajectory
    if (evaluationCase.actualTrajectory === null || evaluationCase.actualTrajectory === undefined) {
      throw new Error("Please make sure the task function return a dictionary with the key 'trajectory'.")
    }
    evaluationPrompt += `<Trajectory>${formatValue(evaluationCase.actualTrajectory)}</Trajectory>\n`

    if (isTruthy(evaluationCase.expectedTrajectory)) {
      evaluationPrompt += `<ExpectedTrajectory>${formatValue(evaluationCase.expectedTrajectory)}</ExpectedTrajectory>\n`
    }

    if (isTruthy(trajectoryDescription)) {
      evaluationPrompt += `<TrajectoryDescription>${formatValue(trajectoryDescription)}</TrajectoryDescription>\n`
    }
  }

  if (usesEnvironmentState) {
    if (evaluationCase.actualEnvironmentState === null || evaluationCase.actualEnvironmentState === undefined) {
      throw new Error("Please make sure the task function return a dictionary with the key 'environment_state'.")
    }
    evaluationPrompt += `<ActualEnvironmentState>${formatValue(evaluationCase.actualEnvironmentState)}</ActualEnvironmentState>\n`

    if (isTruthy(evaluationCase.expectedEnvironmentState)) {
      evaluationPrompt += `<ExpectedEnvironmentState>${formatValue(evaluationCase.expectedEnvironmentState)}</ExpectedEnvironmentState>\n`
    }
  }

  evaluationPrompt += `<Rubric>${rubric}</Rubric>`

  return evaluationPrompt
}

function isTruthy(value: unknown): boolean {
  if (value == null || value === false || value === 0 || value === '') return false
  if (Array.isArray(value)) return value.length > 0
  if (typeof value === 'object') return Object.keys(value).length > 0
  return true
}

function formatValue(value: unknown): string {
  if (typeof value === 'string') return value
  const serialized = JSON.stringify(value)
  return serialized === undefined ? String(value) : serialized
}
