/** 校验可选的计数参数，避免无效值进入文件或搜索操作。 */
export function assertIntegerAtLeast(
  value: number | undefined,
  name: string,
  minimum: number
): void {
  if (value === undefined) return
  if (!Number.isSafeInteger(value) || value < minimum) {
    throw new Error(`${name} must be a safe integer greater than or equal to ${minimum}.`)
  }
}
