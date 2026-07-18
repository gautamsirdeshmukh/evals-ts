import type { EvaluationData, EvaluationOutput } from '../../types/evaluation.js'
import { type Session, isSession, isToolExecutionSpan } from '../../types/trace.js'
import { Evaluator } from '../evaluator.js'

/** Checks if a specific tool was called in the trajectory. */
export class ToolCalled<Input = unknown, Output = unknown> extends Evaluator<Input, Output> {
  readonly toolName: string

  constructor(options: { toolName: string; name?: string }) {
    super({ name: options.name })
    this.toolName = options.toolName
  }

  override evaluate(evaluationCase: EvaluationData<Input, Output>): EvaluationOutput[] {
    const trajectory = evaluationCase.actualTrajectory
    if (trajectory == null) return [{ score: 0, testPass: false, reason: 'no trajectory provided' }]

    let found: boolean
    if (isSession(trajectory)) {
      found = this.checkSession(trajectory)
    } else if (Array.isArray(trajectory)) {
      found = trajectory.includes(this.toolName)
    } else {
      return [
        {
          score: 0,
          testPass: false,
          reason: `unsupported trajectory type: ${typeof trajectory}`,
        },
      ]
    }

    return [
      {
        score: found ? 1 : 0,
        testPass: found,
        reason: `tool '${this.toolName}' ${found ? 'was called' : 'was not called'}`,
      },
    ]
  }

  private checkSession(session: Session): boolean {
    return session.traces.some((trace) =>
      trace.spans.some((span) => isToolExecutionSpan(span) && span.toolCall.name === this.toolName),
    )
  }

  override async evaluateAsync(evaluationCase: EvaluationData<Input, Output>): Promise<EvaluationOutput[]> {
    return this.evaluate(evaluationCase)
  }

  override toJSON(): Record<string, unknown> {
    return { ...super.toJSON(), tool_name: this.toolName }
  }
}
