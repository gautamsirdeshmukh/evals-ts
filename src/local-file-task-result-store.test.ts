import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { LocalFileTaskResultStore } from './local-file-task-result-store.js'
import type { EvaluationData } from './types/evaluation.js'

// pytest.fixture -> a local factory function.
function makeEvaluationData(): EvaluationData {
  return {
    input: 'What is 2+2?',
    actualOutput: '4',
    name: 'math_case',
    expectedOutput: '4',
    metadata: { difficulty: 'easy' },
  }
}

describe('TestLocalFileTaskResultStore', () => {
  // pytest tmp_path fixture -> a per-test temporary directory.
  let tmpPath: string
  // pytest `store` fixture -> LocalFileTaskResultStore(directory=tmp_path / "results").
  let store: LocalFileTaskResultStore
  let evaluationData: EvaluationData

  beforeEach(async () => {
    tmpPath = await mkdtemp(join(tmpdir(), 'evals-ts-lfstore-'))
    store = new LocalFileTaskResultStore(join(tmpPath, 'results'))
    evaluationData = makeEvaluationData()
  })

  afterEach(async () => {
    await rm(tmpPath, { recursive: true, force: true })
  })

  it('test_save_and_load', async () => {
    await store.save('math_case', evaluationData)
    const loaded = await store.load('math_case')

    expect(loaded).not.toBeNull()
    expect(loaded!.input).toBe(evaluationData.input)
    expect(loaded!.actualOutput).toBe(evaluationData.actualOutput)
    expect(loaded!.expectedOutput).toBe(evaluationData.expectedOutput)
    expect(loaded!.name).toBe(evaluationData.name)
    expect(loaded!.metadata).toEqual(evaluationData.metadata)
  })

  it('test_load_missing_returns_none', async () => {
    const result = await store.load('nonexistent_case')
    expect(result).toBeNull()
  })

  it('test_creates_directory', () => {
    const newDir = join(tmpPath, 'nested', 'results')
    expect(existsSync(newDir)).toBe(false)
    new LocalFileTaskResultStore(newDir)
    expect(existsSync(newDir)).toBe(true)
  })

  it('test_save_writes_json_file', async () => {
    await store.save('math_case', evaluationData)
    const filePath = join(tmpPath, 'results', 'math_case.json')
    expect(existsSync(filePath)).toBe(true)
    const data = JSON.parse(await readFile(filePath, 'utf8'))
    expect(data.input).toBe('What is 2+2?')
    expect(data.actual_output).toBe('4')
  })
})
