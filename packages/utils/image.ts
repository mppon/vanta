/** 图片内容的统一大小上限，所有图片入口都必须遵守。 */
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024

/** 表示图片超过统一大小上限的错误。 */
export class ImageTooLargeError extends Error {
  constructor() {
    super(`Image is too large. The maximum supported size is ${MAX_IMAGE_BYTES} bytes.`)
    this.name = 'ImageTooLargeError'
  }
}

/** 判断错误是否由图片大小超限引起。 */
export function isImageTooLargeError(error: unknown): error is ImageTooLargeError {
  return error instanceof ImageTooLargeError
}

/** 校验图片二进制大小，避免不同图片入口使用不一致的限制。 */
export function assertImageSize(data: Buffer): void {
  if (data.byteLength > MAX_IMAGE_BYTES) throw new ImageTooLargeError()
}
