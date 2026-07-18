import { Agent } from '@strands-agents/sdk'
import { GOAL_COMPLETION_PROMPT } from '../prompt-templates/goal-completion.js'

/**
 * Format conversation history for goal completion assessment.
 *
 * @param conversation List of conversation turns with 'role' and 'content' keys.
 *   Content can be either a string or a list of content blocks.
 * @returns Formatted conversation string with each turn on a separate line.
 * @throws Error If conversation format is invalid.
 */
export function formatConversationForAssessment(conversation: unknown[]): string {
  try {
    const formattedTurns: string[] = []

    conversation.forEach((turn, i) => {
      if (typeof turn !== 'object' || turn === null || Array.isArray(turn)) {
        throw new Error(`Conversation turn ${i} must be a dictionary`)
      }

      const record = turn as { role?: unknown; content?: unknown }
      const role = typeof record.role === 'string' ? record.role.trim() : ''
      const contentRaw = record.content ?? ''

      // Handle both string format and list of content blocks
      let content: string
      if (typeof contentRaw === 'string') {
        content = contentRaw.trim()
      } else if (Array.isArray(contentRaw)) {
        const contentParts: string[] = []
        for (const block of contentRaw) {
          if (typeof block === 'object' && block !== null && 'text' in block) {
            contentParts.push((block as { text: string }).text)
          }
        }
        content = contentParts.join(' ').trim()
      } else {
        // Skipping conversation turn with invalid content type
        return
      }

      if (!role || !content) {
        // Skipping conversation turn with missing role or content
        return
      }

      const formattedTurn = `${role.toUpperCase()}: ${content}`
      formattedTurns.push(formattedTurn)
    })

    if (formattedTurns.length === 0) {
      throw new Error('No valid conversation turns found')
    }

    return formattedTurns.join('\n\n')
  } catch (error) {
    if (
      error instanceof Error &&
      (error.message.includes('must be a dictionary') || error.message.includes('No valid conversation turns found'))
    ) {
      throw error
    }
    throw new Error('Error formatting conversation')
  }
}

/**
 * Evaluate conversation goal completion using a 3-point assessment scale.
 *
 * Analyzes the conversation against the actor's initial goal and provides a score
 * with justification.
 *
 * @param initialGoal The actor's original goal or objective.
 * @param conversation List of conversation turns, each with 'role' and 'content' keys.
 * @returns Assessment string with score (1-3) and brief justification.
 * @throws Error If the conversation format is invalid.
 */
export async function getConversationGoalCompletion(
  initialGoal: string,
  conversation: { role?: string; content?: unknown }[],
): Promise<string> {
  // Format conversation for the prompt
  const conversationText = formatConversationForAssessment(conversation)

  // Create the assessment prompt
  const prompt = GOAL_COMPLETION_PROMPT.replace('{initial_goal}', initialGoal).replace(
    '{conversation}',
    conversationText,
  )

  const goalCompletionAgent = new Agent({ printer: false } as never)
  const response = await goalCompletionAgent.invoke(prompt)
  return String(response)
}
