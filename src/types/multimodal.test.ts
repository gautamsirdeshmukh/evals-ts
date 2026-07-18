// Tests for multimodal types and data structures.
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, test, vi } from 'vitest'
import {
  coerceMultimodalInput,
  detectImageFormat,
  ImageData,
  looksLikeFilePath,
  MultimodalInput,
  resolveImageBytes,
} from './multimodal.js'

// =============================================================================
// Test fixtures
// =============================================================================

const samplePngBytes = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00,
  0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00, 0x0a, 0x49,
  0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00,
  0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
])
const samplePngBase64 = Buffer.from(samplePngBytes).toString('base64')
const sampleDataUrl = `data:image/png;base64,${samplePngBase64}`

const temporaryDirectories: string[] = []

async function tempImageFile(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'evals-ts-image-'))
  temporaryDirectories.push(directory)
  const imagePath = join(directory, 'image.png')
  await writeFile(imagePath, samplePngBytes)
  return imagePath
}

afterEach(async () => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

// =============================================================================
// Tests for looksLikeFilePath
// =============================================================================

describe('TestLooksLikeFilePath', () => {
  test('test_absolute_path', () => {
    expect(looksLikeFilePath('/path/to/image.png')).toBe(true)
  })

  test('test_relative_path_dot', () => {
    expect(looksLikeFilePath('./image.png')).toBe(true)
  })

  test('test_relative_path_dotdot', () => {
    expect(looksLikeFilePath('../image.png')).toBe(true)
  })

  test('test_home_path', () => {
    expect(looksLikeFilePath('~/images/photo.jpg')).toBe(true)
  })

  test('test_windows_path', () => {
    expect(looksLikeFilePath('C:\\Users\\image.png')).toBe(true)
  })

  test('test_image_extension_only', () => {
    expect(looksLikeFilePath('image.png')).toBe(true)
    expect(looksLikeFilePath('photo.jpg')).toBe(true)
    expect(looksLikeFilePath('picture.jpeg')).toBe(true)
    expect(looksLikeFilePath('animation.gif')).toBe(true)
    expect(looksLikeFilePath('modern.webp')).toBe(true)
  })

  test('test_base64_string', () => {
    // Base64 strings without file extensions should not look like file paths
    expect(looksLikeFilePath('aGVsbG8gd29ybGQ=')).toBe(false)
  })

  test('test_random_string', () => {
    expect(looksLikeFilePath('not_a_path')).toBe(false)
  })
})

// =============================================================================
// Tests for detectImageFormat
// =============================================================================

describe('TestDetectFormat', () => {
  test('test_data_url_png', () => {
    expect(detectImageFormat('data:image/png;base64,abc123')).toBe('png')
  })

  test('test_data_url_jpeg', () => {
    expect(detectImageFormat('data:image/jpeg;base64,abc123')).toBe('jpeg')
  })

  test('test_data_url_gif', () => {
    expect(detectImageFormat('data:image/gif;base64,abc123')).toBe('gif')
  })

  test('test_data_url_webp', () => {
    expect(detectImageFormat('data:image/webp;base64,abc123')).toBe('webp')
  })

  test('test_file_path_png', () => {
    expect(detectImageFormat('/path/to/image.png')).toBe('png')
  })

  test('test_file_path_jpg', () => {
    expect(detectImageFormat('/path/to/image.jpg')).toBe('jpeg')
  })

  test('test_file_path_jpeg', () => {
    expect(detectImageFormat('/path/to/image.jpeg')).toBe('jpeg')
  })

  test('test_http_url_returns_none', () => {
    // HTTP URLs don't have format detection from URL alone
    expect(detectImageFormat('https://example.com/image.png')).toBeUndefined()
  })

  test('test_bytes_returns_none', () => {
    expect(detectImageFormat(Uint8Array.from([1, 2, 3]))).toBeUndefined()
  })

  test('test_unknown_format_returns_none', () => {
    expect(detectImageFormat('data:image/bmp;base64,abc123')).toBeUndefined()
  })
})

// =============================================================================
// Tests for ImageData
// =============================================================================

describe('TestImageData', () => {
  test('test_init_with_bytes', () => {
    const image = new ImageData({ source: samplePngBytes })
    expect(image.source).toEqual(samplePngBytes)
    expect(image.format).toBeUndefined() // Cannot detect from bytes without parsing
  })

  test('test_init_with_base64', () => {
    const image = new ImageData({ source: samplePngBase64 })
    expect(image.source).toBe(samplePngBase64)
  })

  test('test_init_with_data_url', () => {
    const image = new ImageData({ source: sampleDataUrl })
    expect(image.source).toBe(sampleDataUrl)
    expect(image.format).toBe('png')
    expect(image.mediaType).toBe('image/png')
  })

  test('test_init_with_file_path', async () => {
    const path = await tempImageFile()
    const image = new ImageData({ source: path })
    expect(image.source).toBe(path)
    expect(image.format).toBe('png')
    expect(image.mediaType).toBe('image/png')
  })

  test('test_init_with_http_url', () => {
    const url = 'https://example.com/image.png'
    const image = new ImageData({ source: url })
    expect(image.source).toBe(url)
  })

  test('test_init_with_explicit_format', () => {
    const image = new ImageData({ source: samplePngBytes, format: 'jpeg' })
    expect(image.format).toBe('jpeg')
    expect(image.mediaType).toBe('image/jpeg')
  })

  test('test_init_file_not_found_raises', () => {
    expect(() => new ImageData({ source: '/nonexistent/path/image.png' })).toThrow(/Image file not found/)
  })

  test('test_init_unsupported_type_raises', () => {
    expect(() => new ImageData({ source: 12345 as never })).toThrow(/Unsupported source type/)
  })

  test('test_to_bytes_from_bytes', async () => {
    const image = new ImageData({ source: samplePngBytes })
    expect(await image.toBytes()).toEqual(samplePngBytes)
  })

  test('test_to_bytes_from_base64', async () => {
    const image = new ImageData({ source: samplePngBase64 })
    expect(await image.toBytes()).toEqual(samplePngBytes)
  })

  test('test_to_bytes_from_data_url', async () => {
    const image = new ImageData({ source: sampleDataUrl })
    expect(await image.toBytes()).toEqual(samplePngBytes)
  })

  test('test_to_bytes_from_file', async () => {
    const path = await tempImageFile()
    const image = new ImageData({ source: path })
    expect(await image.toBytes()).toEqual(samplePngBytes)
  })

  test('test_to_base64', async () => {
    const image = new ImageData({ source: samplePngBytes })
    expect(await image.toBase64()).toBe(samplePngBase64)
  })

  test('test_to_data_url', async () => {
    const image = new ImageData({ source: samplePngBytes, format: 'png' })
    const dataUrl = await image.toDataUrl()
    expect(dataUrl.startsWith('data:image/png;base64,')).toBe(true)
  })

  test('test_model_dump_with_bytes', () => {
    // Verify that toJSON converts bytes to base64.
    const image = new ImageData({ source: samplePngBytes, format: 'png' })
    const dumped = image.toJSON()
    expect(dumped.source).toBe(samplePngBase64)
    expect(dumped.format).toBe('png')
  })
})

// =============================================================================
// Tests for resolveImageBytes
// =============================================================================

describe('TestResolveImageBytes', () => {
  test('test_resolve_from_bytes', async () => {
    const image = new ImageData({ source: samplePngBytes })
    expect(await resolveImageBytes(image)).toEqual(samplePngBytes)
  })

  test('test_resolve_from_base64', async () => {
    const image = new ImageData({ source: samplePngBase64 })
    expect(await resolveImageBytes(image)).toEqual(samplePngBytes)
  })

  test('test_resolve_from_data_url', async () => {
    const image = new ImageData({ source: sampleDataUrl })
    expect(await resolveImageBytes(image)).toEqual(samplePngBytes)
  })

  test('test_resolve_from_file', async () => {
    const path = await tempImageFile()
    const image = new ImageData({ source: path })
    expect(await resolveImageBytes(image)).toEqual(samplePngBytes)
  })

  test('test_resolve_malformed_data_url_raises', async () => {
    // model_construct equivalent: bypass the constructor validation.
    const image = Object.assign(Object.create(ImageData.prototype) as ImageData, {
      source: 'data:image/png;base64,',
      format: 'png',
      mediaType: 'image/png',
    })
    await expect(resolveImageBytes(image)).rejects.toThrow(/Malformed data URL/)
  })

  test('test_resolve_invalid_base64_raises', async () => {
    const image = Object.assign(Object.create(ImageData.prototype) as ImageData, {
      source: 'not_valid_base64!!!',
      format: undefined,
      mediaType: undefined,
    })
    await expect(resolveImageBytes(image)).rejects.toThrow(/Invalid base64 string/)
  })

  test('test_resolve_from_http_url', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(samplePngBytes, { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const image = new ImageData({ source: 'https://example.com/image.png' })
    const result = await resolveImageBytes(image)
    expect(result).toEqual(samplePngBytes)
    expect(fetchMock).toHaveBeenCalledOnce()
  })
})

// =============================================================================
// Tests for MultimodalInput
// =============================================================================

describe('TestMultimodalInput', () => {
  test('test_init_with_image_data', () => {
    const image = new ImageData({ source: samplePngBytes })
    const inputData = new MultimodalInput({ media: image, instruction: 'Describe this image' })
    expect(inputData.media).toBe(image)
    expect(inputData.instruction).toBe('Describe this image')
    expect(inputData.context).toBeNull()
  })

  test('test_init_with_file_path_string', async () => {
    const path = await tempImageFile()
    const inputData = new MultimodalInput({ media: path, instruction: 'What is in this image?' })
    expect(inputData.media).toBe(path)
    expect(inputData.instruction).toBe('What is in this image?')
  })

  test('test_init_with_context', () => {
    const image = new ImageData({ source: samplePngBytes })
    const inputData = new MultimodalInput({
      media: image,
      instruction: 'Describe this image',
      context: 'You are an image analyst.',
    })
    expect(inputData.context).toBe('You are an image analyst.')
  })

  test('test_init_with_multiple_images', () => {
    const image1 = new ImageData({ source: samplePngBytes })
    const image2 = new ImageData({ source: samplePngBytes })
    const inputData = new MultimodalInput({ media: [image1, image2], instruction: 'Compare these images' })
    expect(Array.isArray(inputData.media)).toBe(true)
    expect(inputData.media).toHaveLength(2)
  })
})

// Additional TS-specific coverage retained from the initial port: coerceMultimodalInput
// rehydrates serialized media and leaves non-multimodal records untouched.
describe('coerceMultimodalInput', () => {
  it('rehydrates serialized single and list media', () => {
    const image = new ImageData({ source: samplePngBytes, format: 'png' }).toJSON()
    const single = coerceMultimodalInput({ media: image, instruction: 'Describe' })
    expect((single as { media: unknown }).media).toBeInstanceOf(ImageData)

    const multiple = coerceMultimodalInput({ media: [image, image], instruction: 'Compare' })
    expect((multiple as { media: unknown[] }).media).toHaveLength(2)
    expect((multiple as { media: unknown[] }).media[0]).toBeInstanceOf(ImageData)
  })

  it('leaves non-multimodal and invalid records untouched', () => {
    const plain = { foo: 'bar' }
    expect(coerceMultimodalInput(plain)).toBe(plain)
    const invalid = { media: 42, instruction: 'Describe' }
    expect(coerceMultimodalInput(invalid)).toBe(invalid)
  })
})
