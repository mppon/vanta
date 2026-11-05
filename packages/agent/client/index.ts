import { AnthropicClient } from './anthropic-client'
import { OpenAIResponsesClient } from './openai-responses-client'
import { resolveBaseURL } from './resolve-base-url'
import type { ClientProfile, ModelClient } from './types'

function createModelClient(profile: ClientProfile): ModelClient {
  const resolvedProfile = { ...profile, baseURL: resolveBaseURL(profile) }
  switch (profile.protocol) {
    case 'anthropic-messages':
      return new AnthropicClient(resolvedProfile)
    case 'openai-responses':
      return new OpenAIResponsesClient(resolvedProfile)
  }
}

export {
  createModelClient
}

export {
  DEFAULT_CONTEXT_WINDOW,
  DEFAULT_MAX_OUTPUT_TOKENS,
  DEFAULT_RESERVE_TOKENS,
  DEFAULT_REASONING_EFFORT,
  REASONING_EFFORTS,
  type ClientProfile,
  type ModelClient,
  type ModelRequestOptions,
  type ReasoningEffort
} from './types'
