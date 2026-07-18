import { existsSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'

export type ImageFormat = 'jpeg' | 'png' | 'gif' | 'webp'
export type ImageSource = string | Uint8Array
export type AnyMediaData = ImageData

export interface ImageDataOptions {
  source: ImageSource
  format?: ImageFormat
  mediaType?: string
  media_type?: string
}

const HTTP_PATTERN = /^https?:\/\//
const DATA_URL_PATTERN = /^data:[^;]+;base64,/
const FORMATS = new Set<ImageFormat>(['jpeg', 'png', 'gif', 'webp'])
const FORMAT_FROM_EXTENSION: Record<string, ImageFormat> = {
  '.jpg': 'jpeg',
  '.jpeg': 'jpeg',
  '.png': 'png',
  '.gif': 'gif',
  '.webp': 'webp',
}

export function looksLikeFilePath(value: string): boolean {
  return (
    extname(value).toLowerCase() in FORMAT_FROM_EXTENSION || /^(\/|\.\/|\.\.\/|~)/.test(value) || value.includes('\\')
  )
}

export function detectImageFormat(source: ImageSource): ImageFormat | undefined {
  if (typeof source !== 'string') return undefined
  if (DATA_URL_PATTERN.test(source)) {
    const format = source.slice(0, source.indexOf(';')).split('/').at(-1)
    return format && FORMATS.has(format as ImageFormat) ? (format as ImageFormat) : undefined
  }
  if (!HTTP_PATTERN.test(source) && looksLikeFilePath(source)) {
    return FORMAT_FROM_EXTENSION[extname(source).toLowerCase()]
  }
  return undefined
}

export class ImageData {
  readonly source: ImageSource
  readonly format: ImageFormat | undefined
  readonly mediaType: string | undefined

  constructor(data: ImageDataOptions) {
    if (typeof data !== 'object' || data === null || !('source' in data)) {
      throw new TypeError('ImageData source is required')
    }
    if (typeof data.source !== 'string' && !(data.source instanceof Uint8Array)) {
      throw new TypeError(
        `Unsupported source type: ${typeof data.source}. Supported: file path, base64 string, data URL, HTTP URL, or Uint8Array.`,
      )
    }
    if (data.format !== undefined && !FORMATS.has(data.format)) {
      throw new TypeError(`Unsupported image format: ${data.format}`)
    }
    validateLocalFile(data.source)
    this.source = data.source
    this.format = data.format ?? detectImageFormat(data.source)
    this.mediaType = data.mediaType ?? data.media_type ?? (this.format ? `image/${this.format}` : undefined)
  }

  static async create(data: ImageDataOptions): Promise<ImageData> {
    return new ImageData(data)
  }

  static fromJSON(value: Record<string, unknown>): ImageData {
    const source = value.source
    return new ImageData({
      source: source as ImageSource,
      ...(value.format != null && { format: value.format as ImageFormat }),
      ...(value.mediaType != null && { mediaType: String(value.mediaType) }),
      ...(value.media_type != null && { mediaType: String(value.media_type) }),
    })
  }

  async toBytes(): Promise<Uint8Array> {
    return resolveImageBytes(this)
  }

  async toBase64(): Promise<string> {
    return Buffer.from(await this.toBytes()).toString('base64')
  }

  async toDataUrl(): Promise<string> {
    return `data:${this.mediaType ?? 'image/png'};base64,${await this.toBase64()}`
  }

  toJSON(): Record<string, unknown> {
    return {
      source: typeof this.source === 'string' ? this.source : Buffer.from(this.source).toString('base64'),
      format: this.format ?? null,
      media_type: this.mediaType ?? null,
    }
  }
}

export async function resolveImageBytes(image: ImageData): Promise<Uint8Array> {
  const { source } = image
  if (source instanceof Uint8Array) return Uint8Array.from(source)
  if (DATA_URL_PATTERN.test(source)) {
    const encoded = source.split(',', 2)[1]
    if (!encoded) throw new TypeError('Malformed data URL: missing base64 data')
    return decodeBase64(encoded, 'Invalid base64 data in data URL')
  }
  if (HTTP_PATTERN.test(source)) {
    try {
      const response = await fetch(source, { signal: AbortSignal.timeout(30_000) })
      if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText}`.trim())
      return new Uint8Array(await response.arrayBuffer())
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      throw new TypeError(`Failed to download from ${source}: ${reason}`, { cause: error })
    }
  }
  if (looksLikeFilePath(source)) return Uint8Array.from(await readFile(source))
  return decodeBase64(source, 'Invalid base64 string')
}

/**
 * Input structure for multimodal evaluations.
 *
 * @property media Media data (image, video, audio, pdf, or document). Can be a single
 *   MediaData object, a list of MediaData objects, or a file path string.
 *   Currently only ImageData is supported.
 * @property instruction Text instruction or query about the media.
 * @property context Additional context or system prompts (optional).
 */
export class MultimodalInput {
  media: AnyMediaData | AnyMediaData[] | string
  instruction: string
  context: string | null

  constructor(options: {
    media: AnyMediaData | AnyMediaData[] | string
    instruction: string
    context?: string | null
  }) {
    this.media = options.media
    this.instruction = options.instruction
    this.context = options.context ?? null
  }

  toJSON(): Record<string, unknown> {
    const dumpMedia = (media: AnyMediaData | AnyMediaData[] | string): unknown => {
      if (typeof media === 'string') return media
      if (Array.isArray(media)) return media.map((item) => item.toJSON())
      return media.toJSON()
    }
    return { media: dumpMedia(this.media), instruction: this.instruction, context: this.context }
  }
}

export function coerceMultimodalInput(value: unknown): MultimodalInput | unknown {
  if (!isRecord(value) || typeof value.instruction !== 'string' || !('media' in value)) return value
  if (value.context !== undefined && value.context !== null && typeof value.context !== 'string') return value

  const media = coerceMedia(value.media)
  if (media === undefined) return value
  return new MultimodalInput({
    media,
    instruction: value.instruction,
    context: (value.context ?? null) as string | null,
  })
}

function coerceMedia(value: unknown): MultimodalInput['media'] | undefined {
  if (typeof value === 'string' || value instanceof ImageData) return value
  if (Array.isArray(value)) {
    const media: ImageData[] = []
    for (const item of value) {
      const image = coerceImageData(item)
      if (!image) return undefined
      media.push(image)
    }
    return media
  }
  return coerceImageData(value)
}

function coerceImageData(value: unknown): ImageData | undefined {
  if (value instanceof ImageData) return value
  if (!isRecord(value) || !('source' in value)) return undefined
  try {
    return ImageData.fromJSON(value)
  } catch {
    return undefined
  }
}

function validateLocalFile(source: ImageSource): void {
  if (typeof source !== 'string' || HTTP_PATTERN.test(source) || !looksLikeFilePath(source)) return
  if (!existsSync(source)) {
    throw new TypeError(
      `Image file not found: ${source}. Supported sources: local file paths, base64, data URLs, HTTP URLs.`,
    )
  }
  if (!statSync(source).isFile()) throw new TypeError(`Path is not a file: ${source}`)
}

function decodeBase64(value: string, label: string): Uint8Array {
  const normalized = value.replace(/\s/g, '')
  const valid =
    /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(normalized) && normalized.length % 4 === 0
  if (!valid) throw new TypeError(`${label}: malformed input`)
  return Uint8Array.from(Buffer.from(normalized, 'base64'))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
