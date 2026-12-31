import { VantaAgent } from '../packages/agent'
import { createModelClient } from '../packages/agent/client'
import {
  ApplyPatchTool,
  BashTool,
  EditFileTool,
  FindTool,
  GrepTool,
  LsTool,
  LoadSkillTool,
  ReadFileTool,
  ReadImageTool,
  ToolManage,
  createWebTools,
  WriteFileTool
} from '../packages/tool'
import { VantaUI } from '../packages/tui'
import { SkillRegistry } from '../packages/skill'
import { McpManager } from '../packages/mcp'
import { ModelConfigStore } from './config/models'
import { buildSystemPrompt } from './prompt'
import { SessionController, SessionManager } from '../packages/agent/session'
import { VantaApplication } from '../packages/application'

export interface ApplicationRuntimeOptions {
  modelConfig?: ModelConfigStore
  skills?: SkillRegistry
  mcp?: McpManager
  sessions?: SessionManager
}

/** 负责组装应用依赖，并管理运行期间创建的资源。 */
export class ApplicationRuntime {
  private readonly modelConfig: ModelConfigStore
  private readonly skills: SkillRegistry
  private readonly mcp: McpManager
  private readonly sessions: SessionManager
  private agent?: VantaAgent
  private sessionController?: SessionController
  private shutdownPromise?: Promise<void>

  /** 初始化配置、Skill、MCP、session 和 Agent 运行依赖。 */
  constructor(options: ApplicationRuntimeOptions = {}) {
    this.modelConfig = options.modelConfig ?? new ModelConfigStore()
    this.skills = options.skills ?? new SkillRegistry()
    this.mcp = options.mcp ?? new McpManager()
    this.sessions = options.sessions ?? new SessionManager()
  }

  /** 创建并启动 Agent 与 TUI。 */
  public async start(): Promise<void> {
    const { models, selectedId } = this.modelConfig.load()
    if (!selectedId) {
      console.log(`No models configured. Edit ${this.modelConfig.path} and restart Vanta.`)
      return
    }

    try {
      const mcpTools = await this.mcp.start()
      const webTools = createWebTools()
      const toolManage = new ToolManage([
        new BashTool(),
        new ReadFileTool(),
        new ReadImageTool(),
        new WriteFileTool(),
        new EditFileTool(),
        new ApplyPatchTool(),
        new GrepTool(),
        new FindTool(),
        new LsTool(),
        new LoadSkillTool(this.skills),
        ...mcpTools,
        ...webTools
      ])
      const systemPrompt = buildSystemPrompt({
        cwd: process.cwd(),
        tools: toolManage.getAllToolsDefinition(),
        skills: this.skills.list()
      })
      const profile = models.find(model => model.id === selectedId)
      if (!profile) {
        throw new Error(`Selected model "${selectedId}" no longer exists in ${this.modelConfig.path}.`)
      }

      this.agent = new VantaAgent({
        client: createModelClient(profile),
        toolManage,
        systemPrompt
      })
      this.sessionController = new SessionController(this.sessions, this.agent)

      const application = new VantaApplication({
        agent: this.agent,
        models,
        saveModelSelection: id => this.modelConfig.select(id),
        skills: this.skills,
        mcp: this.mcp,
        sessions: this.sessionController,
        shutdown: () => this.shutdown()
      })
      new VantaUI(application).run()
    } catch (error) {
      await this.shutdown()
      throw error
    }
  }

  /** 取消当前请求并关闭 MCP 连接；重复调用只执行一次关闭流程。 */
  public async shutdown(): Promise<void> {
    if (this.shutdownPromise) return this.shutdownPromise

    this.shutdownPromise = (async () => {
      this.agent?.abort()
      await this.mcp.close()
    })()

    return this.shutdownPromise
  }

}
