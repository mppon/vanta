import { execFile as nodeExecFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFile, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { assertImageSize, isImageTooLargeError, MAX_IMAGE_BYTES } from '../../packages/utils/image'

const execFile = promisify(nodeExecFile)

export interface ClipboardImage {
  data: string
  mimeType: string
}

export type ClipboardContent =
  | { type: 'image', image: ClipboardImage }
  | { type: 'text', text: string }
  | { type: 'empty' }

/** 读取系统剪贴板中的图片或文本，供编辑器决定附件和普通文本路径。 */
export async function readClipboardContent(): Promise<ClipboardContent> {
  const image = await readClipboardImage()
  if (image) return { type: 'image', image }

  const text = await readClipboardText()
  if (text) return { type: 'text', text }
  return { type: 'empty' }
}

/** 读取系统剪贴板中的图片并返回直接发送所需的 base64 数据。 */
export async function readClipboardImage(): Promise<ClipboardImage | undefined> {
  if (process.platform === 'darwin') return await readMacOSClipboardImage()
  if (process.platform === 'win32') return await readWindowsClipboardImage()
  return undefined
}

/** 读取系统剪贴板中的普通文本内容。 */
async function readClipboardText(): Promise<string | undefined> {
  try {
    if (process.platform === 'darwin') {
      const result = await execFile('pbpaste', [], { encoding: 'utf8', maxBuffer: 1024 * 1024 })
      const text = String(result.stdout).replace(/\r\n/g, '\n')
      return text.length > 0 ? text : undefined
    }

    if (process.platform === 'win32') {
      const script = [
        '$ErrorActionPreference = "Stop"',
        'Add-Type -AssemblyName System.Windows.Forms',
        '[System.Windows.Forms.Clipboard]::GetText()'
      ].join('; ')
      const result = await execFile('powershell.exe', [
        '-NoProfile',
        '-NonInteractive',
        '-STA',
        '-Command',
        script
      ], { windowsHide: true, timeout: 5000, maxBuffer: 1024 * 1024 })
      const text = String(result.stdout).replace(/\r\n/g, '\n').replace(/\r/g, '\n')
      return text.length > 0 ? text : undefined
    }
  } catch {
    return undefined
  }
  return undefined
}

/** 读取 macOS 剪贴板图片，并在需要时回退到 NSPasteboard。 */
async function readMacOSClipboardImage(): Promise<ClipboardImage | undefined> {
  for (const format of ['png', 'tiff', 'jpeg']) {
    try {
      const result = await execFile('pbpaste', ['-Prefer', format], {
        encoding: 'buffer',
        maxBuffer: MAX_IMAGE_BYTES
      })
      const data = Buffer.isBuffer(result.stdout) ? result.stdout : Buffer.from(result.stdout)
      const image = await normalizeClipboardImage(data)
      if (image) return image
    } catch (error) {
      if (isImageTooLargeError(error)) throw error
      // 继续尝试下一个 macOS 剪贴板格式。
    }
  }

  return await readMacOSClipboardImageWithJxa()
}

/** 通过 NSPasteboard 读取没有被 pbpaste 暴露的图片类型。 */
async function readMacOSClipboardImageWithJxa(): Promise<ClipboardImage | undefined> {
  const rawPath = join(tmpdir(), `vanta-clipboard-${randomUUID()}.raw`)
  const script = `
ObjC.import('AppKit')
function run(argv) {
  const pasteboard = $.NSPasteboard.generalPasteboard
  const types = pasteboard.types
  if (!types) return 2
  for (let index = 0; index < types.count; index += 1) {
    const type = types.objectAtIndex(index)
    const name = ObjC.unwrap(type)
    if (!/(image|png|jpeg|jpg|tiff|gif|webp)/i.test(name)) continue
    const data = pasteboard.dataForType(type)
    if (!data) continue
    data.writeToFileAtomically($(argv[0]), true)
    return 0
  }
  return 2
}
`

  try {
    await execFile('osascript', ['-l', 'JavaScript', '-e', script, rawPath], { timeout: 5000 })
    const data = await readFile(rawPath)
    return await normalizeClipboardImage(data)
  } catch (error) {
    if (isImageTooLargeError(error)) throw error
    return undefined
  } finally {
    await unlink(rawPath).catch(() => {})
  }
}

/** 读取 Windows 剪贴板图片并在返回前清理中间文件。 */
async function readWindowsClipboardImage(): Promise<ClipboardImage | undefined> {
  const path = join(tmpdir(), `vanta-clipboard-${randomUUID()}.png`)
  const escapedPath = path.replaceAll("'", "''")
  const script = [
    '$ErrorActionPreference = "Stop"',
    'Add-Type -AssemblyName System.Windows.Forms',
    'Add-Type -AssemblyName System.Drawing',
    '$image = [System.Windows.Forms.Clipboard]::GetImage()',
    'if ($null -eq $image) { exit 2 }',
    `$image.Save('${escapedPath}', [System.Drawing.Imaging.ImageFormat]::Png)`,
    '$image.Dispose()'
  ].join('; ')

  try {
    await execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-Command', script], {
      windowsHide: true,
      timeout: 5000
    })
    const data = await readFile(path)
    assertImageSize(data)
    return {
      data: data.toString('base64'),
      mimeType: 'image/png'
    }
  } catch (error) {
    if (isImageTooLargeError(error)) throw error
    return undefined
  } finally {
    await unlink(path).catch(() => {})
  }
}

/** 将原始剪贴板图片转换成统一的 base64 图片内容。 */
async function normalizeClipboardImage(data: Buffer): Promise<ClipboardImage | undefined> {
  assertImageSize(data)
  const mimeType = detectImageMimeType(data)
  if (!mimeType) return undefined

  if (mimeType === 'image/tiff') {
    const sourcePath = join(tmpdir(), `vanta-clipboard-${randomUUID()}.tiff`)
    const targetPath = join(tmpdir(), `vanta-clipboard-${randomUUID()}.png`)
    try {
      await writeFile(sourcePath, data)
      await execFile('sips', ['-s', 'format', 'png', sourcePath, '--out', targetPath], { timeout: 5000 })
      const converted = await readFile(targetPath)
      assertImageSize(converted)
      return {
        data: converted.toString('base64'),
        mimeType: 'image/png'
      }
    } catch (error) {
      if (isImageTooLargeError(error)) throw error
      return undefined
    } finally {
      await unlink(sourcePath).catch(() => {})
      await unlink(targetPath).catch(() => {})
    }
  }

  return {
    data: data.toString('base64'),
    mimeType
  }
}

/** 根据图片文件头识别剪贴板数据的 MIME 类型。 */
function detectImageMimeType(data: Buffer): string | undefined {
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return 'image/png'
  }
  if (data.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg'
  if (data.subarray(0, 6).toString('ascii').startsWith('GIF8')) return 'image/gif'
  if (data.subarray(0, 4).toString('ascii') === 'RIFF' && data.subarray(8, 12).toString('ascii') === 'WEBP') {
    return 'image/webp'
  }
  if (data.subarray(0, 4).equals(Buffer.from([0x49, 0x49, 0x2a, 0x00]))
    || data.subarray(0, 4).equals(Buffer.from([0x4d, 0x4d, 0x00, 0x2a]))) {
    return 'image/tiff'
  }
  return undefined
}
