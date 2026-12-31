/** 定义 session 元数据、消息快照和创建/fork 参数等共享类型。 */
import type { ConversationMessage } from '../protocol'

export type SessionStatus = 'active' | 'completed' | 'interrupted' | 'failed'

export interface SessionSummary {
  id: string
  cwd: string
  createdAt: number
  updatedAt: number
  status: SessionStatus
  preview: string
  title?: string
  modelId?: string
  branch?: string
  parentSessionId?: string
}

export interface SessionMessageEntry {
  type: 'message'
  id: string
  message: ConversationMessage
}

export interface SessionCompactionEntry {
  type: 'compaction'
  id: string
  summary: string
  firstKeptEntryId: string
}

export type SessionHistoryEntry = SessionMessageEntry | SessionCompactionEntry

export interface SessionPermissionGrant {
  action: 'read' | 'write'
  path: string
  scope: 'exact' | 'subtree'
}

export interface SessionPermissionState {
  grants: SessionPermissionGrant[]
  unknownTools: string[]
}

export interface Session {
  metadata: SessionSummary
  messages: ConversationMessage[]
  history: SessionHistoryEntry[]
  contextMessages: ConversationMessage[]
  compactionSummary?: string
  permissionState: SessionPermissionState
}

export interface NewSessionOptions {
  title?: string
  modelId?: string
  branch?: string
}

export interface ForkSessionOptions {
  title?: string
}

