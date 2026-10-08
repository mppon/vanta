/** 拆分已解码文本开头的 UTF-8 BOM。 */
export function splitBom(content: string): { bom: string, text: string } {
  return content.startsWith('\uFEFF')
    ? { bom: '\uFEFF', text: content.slice(1) }
    : { bom: '', text: content }
}
