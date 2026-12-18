#!/usr/bin/env node

import { ApplicationRuntime } from './application-runtime'

async function main() {
  const runtime = new ApplicationRuntime()
  await runtime.start()
}

void main().catch(error => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
