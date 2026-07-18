import { isDeepStrictEqual } from 'node:util'

// Python decorates these scorers with strands' `@tool` so they can be registered with an Agent.
// In TypeScript they are plain exported functions: nothing in the package registers them as agent
// tools, and callers (and the tests) invoke them directly for their numeric score. This is the one
// allowed deviation from the `@tool` decoration; the scoring logic below mirrors Python exactly.

/**
 * Score the trajectory based on exact match. A score of 0 indicates 0 steps matched and 1
 * indicates a perfect match.
 *
 * @param actualTrajectory The actual trajectory.
 * @param expectedTrajectory The expected trajectory.
 * @returns The score of the trajectory.
 */
export function exactMatchScorer(actualTrajectory: unknown[], expectedTrajectory: unknown[]): number {
  let correct = 0
  for (let index = 0; index < Math.min(actualTrajectory.length, expectedTrajectory.length); index += 1) {
    if (isDeepStrictEqual(actualTrajectory[index], expectedTrajectory[index])) {
      correct += 1
    }
  }

  return correct / expectedTrajectory.length
}

/**
 * Score based on correct actions in correct order, allows extra actions.
 *
 * @param actualTrajectory The actual trajectory.
 * @param expectedTrajectory The expected trajectory.
 * @returns The score of the trajectory.
 */
export function inOrderMatchScorer(actualTrajectory: unknown[], expectedTrajectory: unknown[]): number {
  if (expectedTrajectory.length === 0) {
    return 1.0
  }

  let expectedIdx = 0
  for (const action of actualTrajectory) {
    if (expectedIdx < expectedTrajectory.length && isDeepStrictEqual(action, expectedTrajectory[expectedIdx])) {
      expectedIdx += 1
    }
  }

  return expectedIdx / expectedTrajectory.length
}

/**
 * Score based on correct actions in any order, allows extra actions.
 *
 * @param actualTrajectory The actual trajectory.
 * @param expectedTrajectory The expected trajectory.
 * @returns The score of the trajectory.
 */
export function anyOrderMatchScorer(actualTrajectory: unknown[], expectedTrajectory: unknown[]): number {
  if (expectedTrajectory.length === 0) {
    return 1.0
  }

  const uniqueExpected = expectedTrajectory.filter(
    (item, index, values) => values.findIndex((candidate) => isDeepStrictEqual(candidate, item)) === index,
  )
  const matched = uniqueExpected.filter((expected) =>
    actualTrajectory.some((actual) => isDeepStrictEqual(actual, expected)),
  ).length

  return matched / expectedTrajectory.length
}
