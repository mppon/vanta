import type { VantaAgent } from '../packages/agent'
import { createModelClient, type ClientProfile } from '../packages/agent/client'
import type { SessionController } from '../packages/agent/session'
import type { McpManager } from '../packages/mcp'
import type { SkillRegistry } from '../packages/skill'
import { expandSkillInvocation } from '../packages/skill/invocation'
import type { TuiApplication, TuiModelInfo } from '../packages/tui/application'

export interface CreateTuiApplicationOptions {
  agent: VantaAgent
  models: readonly ClientProfile[]
  saveModelSelection: (id: string) => void
  skills: SkillRegistry
  mcp: McpManager
  sessions: SessionController
  shutdown: () => void | Promise<void>
}

/** 把运行层依赖适配为 TUI 使用的应用接口。 */
export function createTuiApplication(options: CreateTuiApplicationOptions): TuiApplication {
  const { agent, models, saveModelSelection, skills, mcp, sessions, shutdown } = options
  const modelOptions: readonly TuiModelInfo[] = models.map(model => ({
    id: model.id,
    model: model.model,
    protocol: model.protocol
  }))

  return {
    /** 返回当前 Agent 是否正在执行任务。 */
    get isRunning() {
      return agent.isRunning
    },
    /** 创建带有可选图片附件的统一用户消息。 */
    createUserMessage: (content, images) => agent.createUserMessages(content, images),
    /** 执行一轮用户请求。 */
    run: message => agent.run(message),
    /** 把消息加入 steering 队列。 */
    steer: message => agent.steer(message),
    /** 把消息加入 follow-up 队列。 */
    followUp: message => agent.followUp(message),
    /** 清空运行中的消息队列。 */
    clearQueuedMessages: () => agent.clearQueuedMessages(),
    /** 取消当前请求。 */
    abort: () => agent.abort(),
    /** 手动压缩当前会话。 */
    compact: () => agent.compact(),
    /** 订阅 Agent 运行事件。 */
    subscribe: listener => agent.subscribe(listener),
    /** 返回当前模型设置。 */
    getModelSettings: () => agent.getModelSettings(),
    /** 返回当前上下文占用。 */
    getContextUsage: () => agent.getContextUsage(),
    /** 返回供选择器展示的模型列表。 */
    listModels: () => modelOptions,
    /** 切换模型客户端并保存用户选择。 */
    selectModel: id => {
      if (agent.isRunning) throw new Error('Cannot switch model while the agent is running.')
      const profile = models.find(model => model.id === id)
      if (!profile) throw new Error(`Model "${id}" no longer exists.`)
      agent.switchClient(createModelClient(profile))
      try {
        saveModelSelection(id)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        throw new Error(`Model switched to ${id}, but failed to save selection: ${message}`)
      }
    },
    /** 更新当前模型的推理强度。 */
    setReasoningEffort: effort => agent.setReasoningEffort(effort),
    /** 返回已发现的 Skill 列表。 */
    listSkills: () => skills.list(),
    /** 展开 Skill 调用并返回完整消息内容。 */
    expandSkill: (name, task, signal) => expandSkillInvocation(skills, name, task, signal),
    /** 返回 MCP Server 状态快照。 */
    getMcpStatuses: () => mcp.getStatus(),
    /** 返回当前 session id。 */
    currentSessionId: () => sessions.currentId(),
    /** 确保当前有已激活的 session。 */
    ensureSession: () => sessions.ensure(),
    /** 列出可恢复的 session。 */
    listSessions: () => sessions.list(),
    /** 创建并激活新的 session。 */
    createSession: () => sessions.create(),
    /** 恢复并激活指定 session。 */
    resumeSession: id => sessions.resume(id),
    /** Fork 指定或当前 session。 */
    forkSession: id => sessions.fork(id),
    /** 删除指定 session。 */
    deleteSession: id => sessions.remove(id),
    /** 关闭应用运行资源。 */
    shutdown: () => shutdown()
  }
}
