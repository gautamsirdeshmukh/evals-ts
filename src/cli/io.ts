/** I/O helpers: read positional path-or-stdin, write structured output. */

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'

/** Read a JSON document from a path or from stdin when given `-`. */
export async function readTextInput(pathOrDash: string): Promise<string> {
  if (pathOrDash === '-') {
    const chunks: Buffer[] = []
    for await (const chunk of process.stdin) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string))
    }
    return Buffer.concat(chunks).toString('utf8')
  }
  return readFile(pathOrDash, 'utf8')
}

/**
 * Write `text` to `path` (or stdout when `path` is null).
 *
 * Creates parent directories as needed.
 */
export async function writeTextOutput(text: string, path: string | null): Promise<void> {
  if (path === null) {
    process.stdout.write(text)
    if (!text.endsWith('\n')) {
      process.stdout.write('\n')
    }
    return
  }

  const filePath = resolve(path)
  await mkdir(dirname(filePath), { recursive: true })
  await writeFile(filePath, text, 'utf8')
}
