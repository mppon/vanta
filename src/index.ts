import { VantaAgent } from '../packages/agent'
import { ToolManage, ReadFileTool } from '../packages/tool'
import process from 'node:process'
import dotenv from 'dotenv'
import { VantaUI } from '../packages/tui'
dotenv.config();

const read = new ReadFileTool()
const tool_manage = new ToolManage([
  read
])

const vanta = new VantaAgent({
  provider: 'anthropic',
  apiKey: process.env.ANTHROPIC_API_KEY || '',
  baseURL: process.env.ANTHROPIC_BASE_URL || '',
  toolManage: tool_manage,
  model: 'deepseek-v4-flash'
})

const ui = new VantaUI(vanta)

ui.run()