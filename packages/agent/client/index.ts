import { AnthropicClient } from './anthropic-client'
import { OpenAIResponsesClient } from './openai-responses-client'
import type { ClientProfile, ModelClient } from './types'

function createModelClient(profile: ClientProfile): ModelClient {
  switch (profile.protocol) {
    case 'anthropic-messages':
      return new AnthropicClient(profile)
    case 'openai-responses':
      return new OpenAIResponsesClient(profile)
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
