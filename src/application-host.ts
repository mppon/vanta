import { resolve } from 'node:path'
import { VantaAgent } from '../packages/agent'
import { createModelClient } from '../packages/agent/client'
import { SessionController, SessionManager } from '../packages/agent/session'
import { VantaApplication } from '../packages/application'
import { McpManager } from '../packages/mcp'
import { PermissionController } from '../packages/permission'
import { SkillRegistry } from '../packages/skill'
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
import { ModelConfigStore } from './config/models'
import { buildSystemPrompt } from './prompt'

export interface CreateVantaHostOptions {
  /** 应用工作目录，默认使用当前进程工作目录。 */
  cwd?: string
  modelConfig?: ModelConfigStore
  skills?: SkillRegistry
  mcp?: McpManager
  sessions?: SessionManager
  /** MCP 启动阶段的警告输出函数。 */
  warn?: (message: string) => void
}

export interface VantaHost {
  readonly application: VantaApplication
  readonly cwd: string
  shutdown(): Promise<void>
}

/** 模型配置为空或未选中模型时抛出，便于前端展示可操作的提示。 */
export class NoModelConfiguredError extends Error {
  readonly configPath: string

  /** 保存模型配置文件路径并生成统一提示文本。 */
  constructor(configPath: string) {
    super(`No models configured. Edit ${configPath} and restart Vanta.`)
    this.name = 'NoModelConfiguredError'
    this.configPath = configPath
  }
}

/** 构建不依赖 TUI 的 Vanta 应用实例及其资源关闭流程。 */
export async function createVantaHost(options: CreateVantaHostOptions = {}): Promise<VantaHost> {
  const cwd = resolve(options.cwd ?? process.cwd())
  const warn = options.warn ?? console.warn
  const modelConfig = options.modelConfig ?? new ModelConfigStore()
  const { models, selectedId, invalid } = modelConfig.load()
  for (const entry of invalid) warn(entry.message)
  if (!selectedId) throw new NoModelConfiguredError(modelConfig.path)
  const profile = models.find(model => model.id === selectedId)
  if (!profile) {
    throw new Error(`Selected model "${selectedId}" no longer exists in ${modelConfig.path}.`)
  }

  const skills = options.skills ?? new SkillRegistry({ cwd })
  const mcp = options.mcp ?? new McpManager()
  const sessions = options.sessions ?? new SessionManager({ cwd })
  let agent: VantaAgent | undefined
  let shutdownPromise: Promise<void> | undefined

  const shutdown = (): Promise<void> => {
    if (shutdownPromise) return shutdownPromise
    shutdownPromise = (async () => {
      agent?.abort()
      // 先让排队中的 transcript 写入落盘，再断开 MCP 连接。
      await sessions.flush()
      await mcp.close()
    })()
    return shutdownPromise
  }

  try {
    const mcpTools = await mcp.start(warn)
    const webTools = createWebTools()
    const permissions = await PermissionController.create(cwd)
    const toolManage = new ToolManage([
      new BashTool({ cwd }),
      new ReadFileTool({ cwd }),
      new ReadImageTool({ cwd }),
      new WriteFileTool({ cwd }),
      new EditFileTool({ cwd }),
      new ApplyPatchTool({ cwd }),
      new GrepTool({ cwd }),
      new FindTool({ cwd }),
      new LsTool({ cwd }),
      new LoadSkillTool(skills),
      ...mcpTools,
      ...webTools
    ], 4, permissions)
    const systemPrompt = buildSystemPrompt({
      cwd,
      tools: toolManage.getAllToolsDefinition(),
      skills: skills.list()
    })
    agent = new VantaAgent({
      client: createModelClient(profile),
      toolManage,
      systemPrompt
    })
    const sessionController = new SessionController(sessions, agent)
    const application = new VantaApplication({
      agent,
      models,
      saveModelSelection: id => modelConfig.select(id),
      skills,
      mcp,
      sessions: sessionController,
      permissions,
      shutdown: () => shutdown()
    })
    return { application, cwd, shutdown }
  } catch (error) {
    await shutdown()
    throw error
  }
}
