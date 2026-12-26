import type { SkillRegistry } from './index'

/** 手动调用时将 Skill 与任务展开为同一条用户消息。 */
export async function expandSkillInvocation(
  registry: Pick<SkillRegistry, 'loadWithPath'>,
  name: string,
  task: string,
  signal?: AbortSignal
): Promise<string> {
  const { content, path } = await registry.loadWithPath(name, signal)
  const body = content.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '').trim()
  const escapedPath = path.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
    .replace(/</g, '&lt;').replace(/\r/g, '&#13;').replace(/\n/g, '&#10;')
  return `<skill name="${name}" path="${escapedPath}">\n${body}\n</skill>${task ? `\n\n${task}` : ''}`
}

/** 从用户消息内容解析手动调用，供会话展示使用。 */
export function parseSkillInvocation(content: string): { name: string, task: string } | undefined {
  const match = /^<skill name="([a-z0-9]+(?:-[a-z0-9]+)*)" path="[^"]+">\n[\s\S]*?\n<\/skill>(?:\n\n([\s\S]+))?$/.exec(content)
  if (!match) return undefined
  return { name: match[1], task: match[2] ?? '' }
}

/** 把消息内容格式化为手动调用的简洁展示文本，非 skill 调用原样返回。 */
export function formatSkillInvocation(content: string): string {
  const invocation = parseSkillInvocation(content)
  return invocation
    ? `/skill:${invocation.name}${invocation.task ? ` ${invocation.task}` : ''}`
    : content
}
