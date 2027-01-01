#!/usr/bin/env node

import { ApplicationRuntime } from './application-runtime'

/** CLI 入口：创建运行时并启动终端界面。 */
async function main() {
  const runtime = new ApplicationRuntime()
  await runtime.start()
}

void main().catch(error => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
