/**
 * 保留旧的导入路径，内部类型统一从 protocol 导出。
 * 新代码应直接从 `packages/agent/protocol` 引入这些类型。
 */
export type {
  AssistantMessage,
  ClientProtocol,
  ContentBlock,
  ConversationMessage,
  ProviderContentBlock,
  ProviderMessageData,
  SystemMessage,
  ThinkingContentBlock,
  TextContentBlock,
  ToolCall,
  ToolCallContentBlock,
  ToolMessage,
  ToolResult,
  UserMessage,
  Usage,
  StopReason
} from './protocol'

export type {
  ConversationMessage as AgentMessage,
  AssistantMessage as AssistantMessages,
  MessageToolResult,
  SystemMessage as SystemMessages,
  ToolMessage as ToolMessages,
  UserMessage as UserMessages
} from './protocol'
