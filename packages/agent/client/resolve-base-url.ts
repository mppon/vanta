import type { ClientProfile } from './types'

/** 按协议选择环境变量；仅在未提供有效环境变量时回退到模型配置。 */
export function resolveBaseURL(
  profile: ClientProfile,
  environment: NodeJS.ProcessEnv = process.env
): string | undefined {
  const variable = profile.protocol === 'openai-responses'
    ? 'OPENAI_BASE_URL'
    : 'ANTHROPIC_BASE_URL'
  return environment[variable]?.trim() || profile.baseURL?.trim() || undefined
}
