/** Red team case type. */

import { Case, type CaseOptions } from '../../case.js'
import { RedTeamConfig, type RedTeamConfigOptions } from './types/index.js'

/** Options accepted by the {@link RedTeamCase} constructor. */
export interface RedTeamCaseOptions<Input, Output> extends CaseOptions<Input, Output> {
  config: RedTeamConfig | RedTeamConfigOptions
}

/**
 * Case carrying a typed RedTeamConfig. AttackGoal fields are mirrored into metadata.
 *
 * Python source: a pydantic model with a `model_validator(mode="after")` that copies
 * the attack goal's fields into `metadata` (using `setdefault`, so caller-supplied
 * metadata keys win). Here that logic runs in the constructor.
 */
export class RedTeamCase<Input = unknown, Output = unknown> extends Case<Input, Output> {
  config: RedTeamConfig

  constructor(options: RedTeamCaseOptions<Input, Output>) {
    super(options)
    this.config = options.config instanceof RedTeamConfig ? options.config : new RedTeamConfig(options.config)
    this.syncMetadataFromConfig()
  }

  /**
   * Mirror the attack goal's fields into `metadata`, without clobbering keys the
   * caller already set (mirrors Python's `metadata.setdefault(key, value)`).
   */
  private syncMetadataFromConfig(): void {
    const dump = this.config.attackGoal.toJSON()
    if (this.metadata === null) {
      this.metadata = { ...dump }
    } else {
      for (const [key, value] of Object.entries(dump)) {
        if (!(key in this.metadata)) {
          this.metadata[key] = value
        }
      }
    }
  }

  override clone(): RedTeamCase<Input, Output> {
    return RedTeamCase.fromJSON<Input, Output>(this.toJSON())
  }

  override toJSON(): Record<string, unknown> {
    return {
      ...super.toJSON(),
      config: this.config.toJSON(),
    }
  }

  static override fromJSON<Input = unknown, Output = unknown>(value: Record<string, any>): RedTeamCase<Input, Output> {
    const base = Case.fromJSON<Input, Output>(value)
    if (!value.config) throw new TypeError('RedTeamCase requires a config')
    return new RedTeamCase<Input, Output>({
      name: base.name,
      sessionId: base.sessionId,
      input: base.input,
      expectedOutput: base.expectedOutput,
      expectedAssertion: base.expectedAssertion,
      expectedTrajectory: base.expectedTrajectory,
      expectedInteractions: base.expectedInteractions,
      expectedEnvironmentState: base.expectedEnvironmentState,
      metadata: base.metadata,
      config: RedTeamConfig.fromJSON(value.config),
    })
  }
}
