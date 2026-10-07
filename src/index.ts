#!/usr/bin/env node

import { VantaAgent } from '../packages/agent'
import { createModelClient, type ClientProfile } from '../packages/agent/client'
import {
  BashTool,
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
dotenv.config({ quiet: true });

const read = new ReadFileTool()
const bash = new BashTool()
const write = new WriteFileTool()
const edit = new EditFileTool()
const grep = new GrepTool()
const find = new FindTool()
const ls = new LsTool()
const tool_manage = new ToolManage([
  bash,
  read,
  write,
  edit,
  grep,
  find,
  ls
])

const system_prompt = buildSystemPrompt({
  tools: tool_manage.getAllToolsDefinition()
})

const provider = process.env.VANTA_PROVIDER === 'anthropic'
  ? 'anthropic'
  : 'openai'

const providerConfig = provider === 'openai'
  ? {
    apiKey: process.env.OPENAI_API_KEY ?? '',
    baseURL: process.env.OPENAI_BASE_URL || undefined,
    model: process.env.OPENAI_MODEL ?? ''
  }
  : {
    apiKey: process.env.ANTHROPIC_API_KEY ?? '',
    baseURL: process.env.ANTHROPIC_BASE_URL || undefined,
    model: process.env.ANTHROPIC_MODEL ?? ''
  }

const clientProfile: ClientProfile = {
  id: provider,
  protocol: provider === 'anthropic' ? 'anthropic-messages' : 'openai-responses',
  ...providerConfig
}

const vanta = new VantaAgent({
  client: createModelClient(clientProfile),
  toolManage: tool_manage,
  systemPrompt: system_prompt
})

const ui = new VantaUI(vanta)

ui.run()
