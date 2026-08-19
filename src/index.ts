import { VantaAgent } from '../packages/agent'
import { ToolManage, ReadFileTool } from '../packages/tool'
import process from 'node:process'
import dotenv from 'dotenv'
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

const msg = vanta.createUserMessages('hello')

console.log("running...")

for await (const event of vanta.run(msg)) {
  if (event.type === 'text') {
    console.log("msg:", event.content)
  }
  if (event.type === 'thinking') {
    console.log("thinking:", event.content)
  }
}

const msg2 = vanta.createUserMessages('帮我读取一下README.md中的内容')

for await (const event of vanta.run(msg2)) {
  if (event.type === 'text') {
    console.log("msg:", event.content)
  }
  if (event.type === 'thinking') {
    console.log("thinking:", event.content)
  }
}