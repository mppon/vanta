import { VantaUI } from '../packages/tui'
import {
  createVantaHost,
  NoModelConfiguredError,
  type CreateVantaHostOptions,
  type VantaHost
} from './application-host'

export type ApplicationRuntimeOptions = CreateVantaHostOptions

/** 负责 CLI/TUI 的启动和运行期间资源生命周期。 */
export class ApplicationRuntime {
  private host?: VantaHost
  private readonly options: ApplicationRuntimeOptions

  /** 保存应用 host 的创建参数，等待启动时再构建具体依赖。 */
  constructor(options: ApplicationRuntimeOptions = {}) {
    this.options = options
  }

  /** 创建应用 host 并启动 TUI。 */
  public async start(): Promise<void> {
    try {
      this.host = await createVantaHost(this.options)
    } catch (error) {
      if (error instanceof NoModelConfiguredError) {
        console.log(error.message)
        return
      }
      throw error
    }

    try {
      new VantaUI(this.host.application).run()
    } catch (error) {
      await this.shutdown()
      throw error
    }
  }

  /** 关闭应用 host 持有的 Agent 和 MCP 资源；重复调用只执行一次关闭流程。 */
  public async shutdown(): Promise<void> {
    await this.host?.shutdown()
  }
}
