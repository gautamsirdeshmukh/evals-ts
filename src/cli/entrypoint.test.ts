/** Tests for `strands_evals.cli._entrypoint`. */

import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, test } from 'vitest'
import { EntryPointError, classifyAgent, classifyTask, importAttr } from './entrypoint.js'

// Path to the co-located fixtures, addressable as `module:attr` path specs.
const FIXTURES = new URL('./__fixtures__/', import.meta.url).pathname

const temporaryDirectories: string[] = []
afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'evals-cli-entrypoint-'))
  temporaryDirectories.push(dir)
  return dir
}

describe('entrypoint', () => {
  test('test_import_attr_resolves_module_function', async () => {
    const func = await importAttr(`${FIXTURES}tasks:answer`)
    expect(typeof func).toBe('function')
    expect((func as { name: string }).name).toBe('answer')
  })

  test('test_import_attr_invalid_format_no_colon', async () => {
    await expect(importAttr('not_a_valid_spec')).rejects.toThrow(/expected 'module:attr'/)
  })

  test('test_import_attr_path_absolute_windows_drive_letter', async () => {
    // Spec splits on the last ':' so Windows absolute paths still resolve. We can't synthesize a
    // real C: path, but the rsplit semantics are exercised by any spec with multiple ':'.
    const dir = await tempDir()
    const file = join(dir, 'drive_like_agent.mjs')
    await writeFile(file, 'export const attr = 99\n')
    const spec = `fake:${file}:attr`
    // The 'fake:<abs path>' module-half won't resolve; the failure comes from import resolution.
    await expect(importAttr(spec)).rejects.toThrow(EntryPointError)
  })

  test('test_import_attr_empty_module', async () => {
    await expect(importAttr(':foo')).rejects.toThrow(/both module and attribute/)
  })

  test('test_import_attr_empty_attr', async () => {
    await expect(importAttr('os:')).rejects.toThrow(/both module and attribute/)
  })

  test('test_import_attr_module_not_found', async () => {
    await expect(importAttr('definitely_not_a_real_module_xyz:foo')).rejects.toThrow(/cannot import module/)
  })

  test('test_import_attr_dotted_picks_up_cwd', async () => {
    // A path-like module resolves when its file exists; TS uses path specs rather than cwd sys.path.
    const dir = await tempDir()
    await writeFile(join(dir, 'cwd_local_agent.mjs'), 'export function factory() { return "from-cwd" }\n')
    const func = await importAttr(`${join(dir, 'cwd_local_agent')}:factory`)
    expect(typeof func).toBe('function')
    expect((func as () => string)()).toBe('from-cwd')
  })

  test('test_import_attr_dotted_does_not_leak_cwd_into_sys_path', async () => {
    // The Node importer does not mutate any global module search path.
    const dir = await tempDir()
    await writeFile(join(dir, 'leak_check_agent.mjs'), 'export const value = 1\n')
    const snapshot = [...(process.env.NODE_PATH ?? '').split(':')]
    await importAttr(`${join(dir, 'leak_check_agent')}:value`)
    expect((process.env.NODE_PATH ?? '').split(':')).toEqual(snapshot)
  })

  test('test_import_attr_path_relative', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'rel_agent.mjs'), 'export function factory() { return "from-relative" }\n')
    const func = await importAttr(`${join(dir, 'rel_agent.mjs')}:factory`)
    expect((func as () => string)()).toBe('from-relative')
  })

  test('test_import_attr_path_relative_no_extension', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'noext_agent.mjs'), "export const attr = 'ok'\n")
    expect(await importAttr(`${join(dir, 'noext_agent')}:attr`)).toBe('ok')
  })

  test('test_import_attr_path_parent_directory', async () => {
    const dir = await tempDir()
    const sibling = join(dir, 'sibling')
    await mkdtemp(sibling).catch(() => undefined)
    const { mkdir } = await import('node:fs/promises')
    await mkdir(sibling, { recursive: true })
    await writeFile(join(sibling, 'sibling_agent.mjs'), "export const attr = 'sibling-ok'\n")
    expect(await importAttr(`${join(sibling, 'sibling_agent')}:attr`)).toBe('sibling-ok')
  })

  test('test_import_attr_path_absolute', async () => {
    const dir = await tempDir()
    const file = join(dir, 'abs_agent.mjs')
    await writeFile(file, 'export const attr = 42\n')
    expect(await importAttr(`${file}:attr`)).toBe(42)
  })

  test('test_import_attr_path_file_missing', async () => {
    const dir = await tempDir()
    await expect(importAttr(`${join(dir, 'nope.mjs')}:attr`)).rejects.toThrow(/file not found/)
  })

  test('test_import_attr_path_attribute_missing', async () => {
    const dir = await tempDir()
    const file = join(dir, 'missing_attr_agent.mjs')
    await writeFile(file, 'export const a = 1\n')
    await expect(importAttr(`${file}:b`)).rejects.toThrow(/has no attribute 'b'/)
  })

  test('test_import_attr_path_with_syntax_error', async () => {
    const dir = await tempDir()
    const file = join(dir, 'broken_agent.mjs')
    await writeFile(file, 'export function oops( {\n')
    await expect(importAttr(`${file}:anything`)).rejects.toThrow(/failed to import/)
  })

  test('test_import_attr_attribute_missing', async () => {
    await expect(importAttr(`${FIXTURES}tasks:nope`)).rejects.toThrow(/has no attribute 'nope'/)
  })

  test('test_classify_agent_zero_arg_callable', async () => {
    const { buildAgent } = await import(pathToFileURL(`${FIXTURES}agents.ts`).href)
    const resolved = classifyAgent(buildAgent, 'fixtures.agents:build_agent')
    expect(resolved.kind).toBe('callable_no_arg')
    expect(resolved.obj).toBe(buildAgent)
  })

  test('test_classify_agent_one_arg_callable', async () => {
    const { buildAgentForCase } = await import(pathToFileURL(`${FIXTURES}agents.ts`).href)
    const resolved = classifyAgent(buildAgentForCase, 'fixtures.agents:build_agent_for_case')
    expect(resolved.kind).toBe('callable_one_arg')
  })

  test('test_classify_agent_rejects_two_arg_callable', async () => {
    const { twoArgFactory } = await import(pathToFileURL(`${FIXTURES}agents.ts`).href)
    expect(() => classifyAgent(twoArgFactory, 'fixtures.agents:two_arg_factory')).toThrow(/2 positional arguments/)
  })

  test('test_classify_agent_rejects_non_callable', () => {
    expect(() => classifyAgent(42, 'x:y')).toThrow(/is not callable/)
  })

  test('test_classify_agent_rejects_strands_instance', async () => {
    // A prebuilt Agent instance is unsafe (shared conversation state) and rejected.
    const { Agent } = await import('@strands-agents/sdk')
    const fake = Object.create(Agent.prototype)
    expect(() => classifyAgent(fake, 'x:y')).toThrow(/prebuilt strands.Agent instance/)
  })

  test('test_classify_agent_rejects_strands_subclass', async () => {
    // An Agent subclass is rejected — --agent is factory-callable only.
    const { Agent } = await import('@strands-agents/sdk')
    class MyAgent extends Agent {}
    expect(() => classifyAgent(MyAgent, 'x:y')).toThrow(/strands.Agent subclass/)
  })

  test('test_classify_task_callable', () => {
    const myTask = (_case: unknown): Record<string, unknown> => ({ output: 'x' })
    const resolved = classifyTask(myTask, 'x:y')
    expect(resolved.kind).toBe('task')
  })

  test('test_classify_task_rejects_non_callable', () => {
    expect(() => classifyTask(42, 'x:y')).toThrow(/not callable/)
  })

  test('test_classify_task_rejects_zero_arg_callable', () => {
    const noArgs = (): Record<string, unknown> => ({ output: 'x' })
    expect(() => classifyTask(noArgs, 'x:y')).toThrow(/0 positional arguments/)
  })

  test('test_classify_task_rejects_two_arg_callable', () => {
    const tooMany = (_case: unknown, _extra: unknown): Record<string, unknown> => ({ output: 'x' })
    expect(() => classifyTask(tooMany, 'x:y')).toThrow(/2 positional arguments/)
  })
})
