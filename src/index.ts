#!/usr/bin/env node

import { VantaAgent } from '../packages/agent'
import { createModelClient } from '../packages/agent/client'
import {
  BashTool,
  EditFileTool,
  FindTool,
  GrepTool,
  LsTool,
  LoadSkillTool,
  ToolManage,
  ReadFileTool,
  WriteFileTool
} from '../packages/tool'
import { VantaUI } from '../packages/tui'
import { SkillRegistry } from '../packages/skill'
import { McpManager } from '../packages/mcp'
import { ModelConfigStore } from './config/models'
import { buildSystemPrompt } from './prompt'

async function main() {
  const modelConfig = new ModelConfigStore()
  const { models, selectedId } = modelConfig.load()
  if (!selectedId) {
    console.log(`No models configured. Edit ${modelConfig.path} and restart Vanta.`)
    return
  }

  const skills = new SkillRegistry()
  const mcp = new McpManager()
  const mcpTools = await mcp.start()
  try {
    const tool_manage = new ToolManage([
      new BashTool(),
      new ReadFileTool(),
      new WriteFileTool(),
      new EditFileTool(),
      new GrepTool(),
      new FindTool(),
      new LsTool(),
      new LoadSkillTool(skills),
      ...mcpTools
    ])
    const system_prompt = buildSystemPrompt({
      cwd: process.cwd(),
      tools: tool_manage.getAllToolsDefinition(),
      skills: skills.list()
    })
    const profile = models.find(model => model.id === selectedId)!
    const vanta = new VantaAgent({
      client: createModelClient(profile),
      toolManage: tool_manage,
      systemPrompt: system_prompt
    })

    new VantaUI(vanta, models, id => modelConfig.select(id), skills, mcp, () => {
      void mcp.close()
    }).run()
  } catch (error) {
    await mcp.close()
    throw error
  }
}

void main().catch(error => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
