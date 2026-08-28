import { VantaAgent } from '../packages/agent'
import {
  EditFileTool,
  FindTool,
  GrepTool,
  LsTool,
  ToolManage,
  ReadFileTool,
  WriteFileTool
} from '../packages/tool'
import process from 'node:process'
import dotenv from 'dotenv'
import { VantaUI } from '../packages/tui'
import { buildSystemPrompt } from './prompt'
dotenv.config();

const read = new ReadFileTool()
const write = new WriteFileTool()
const edit = new EditFileTool()
const grep = new GrepTool()
const find = new FindTool()
const ls = new LsTool()
const tool_manage = new ToolManage([
  read,
  write,
  edit,
  grep,
  find,
  ls
])

const system_prompt = buildSystemPrompt()

const vanta = new VantaAgent({
  provider: 'anthropic',
  apiKey: process.env.ANTHROPIC_API_KEY || '',
  baseURL: process.env.ANTHROPIC_BASE_URL || '',
  toolManage: tool_manage,
  model: process.env.ANTHROPIC_MODEL || '',
  systemPrompt: system_prompt
})

const ui = new VantaUI(vanta)

ui.run()
