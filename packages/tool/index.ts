import { BaseTool, type ToolResult } from "./base"
import { ReadFileTool } from './read'
class ToolManage {
  private tools: Array<BaseTool>
  constructor(tools: Array<BaseTool>) {
    this.tools = tools
  }

  public execute(name: string, args: any): Promise<ToolResult> {
    return new Promise((resolve, reject) => {
      const tool = this.tools.find((item) => item.definition.name === name)
      if (!tool) reject(
        new Error(`${name} not found.`)
      )
      const results = tool?.execute(args)
      results?.then((res) => {
        resolve(res)
      }).catch((error) => reject(error))
    })
  }

  public getAllToolsDefinition() {
    return this.tools.map((tool) => tool.definition)
  }
}

export {
  ToolManage,
  ReadFileTool
}