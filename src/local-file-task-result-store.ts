import { mkdirSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { evaluationDataFromJSON, evaluationDataToJSON } from './evaluation-data-store.js'
import type { EvaluationData } from './types/evaluation.js'

/**
 * Task result store backed by local JSON files.
 *
 * Saves one JSON file per case in the specified directory,
 * using the case name as the filename.
 */
export class LocalFileTaskResultStore {
  private readonly directory: string

  constructor(directory: string) {
    this.directory = directory
    mkdirSync(this.directory, { recursive: true })
  }

  /**
   * Load a cached task result from a JSON file.
   *
   * @param caseName The name of the case to load results for.
   * @returns The cached EvaluationData if the file exists, None otherwise.
   */
  async load(caseName: string): Promise<EvaluationData | null> {
    // Node has no synchronous filesystem read that is idiomatic here, so a missing
    // file is detected via the ENOENT error rather than a prior existence check.
    // This is behaviourally identical to Python's `if not path.exists(): return None`.
    try {
      const value = JSON.parse(await readFile(join(this.directory, `${caseName}.json`), 'utf8'))
      return evaluationDataFromJSON(value)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
  }

  /**
   * Save a task result to a JSON file.
   *
   * @param caseName The name of the case to save results for.
   * @param result The EvaluationData to save.
   */
  async save(caseName: string, result: EvaluationData): Promise<void> {
    await writeFile(
      join(this.directory, `${caseName}.json`),
      JSON.stringify(evaluationDataToJSON(result), null, 2),
      'utf8',
    )
  }
}
