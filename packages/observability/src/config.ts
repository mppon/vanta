import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import type { ObservabilityConfig } from './types'

const packageRoot = fileURLToPath(new URL('..', import.meta.url))

function parsePort(value: string | undefined): number {
  const port = Number.parseInt(value ?? '', 10)
  return Number.isFinite(port) ? port : 4319
}

export function loadObservabilityConfig(): ObservabilityConfig {
  return {
    host: process.env.VANTA_OBSERVABILITY_HOST ?? '127.0.0.1',
    port: parsePort(process.env.VANTA_OBSERVABILITY_PORT),
    logDir: path.resolve(process.env.VANTA_LOG_DIR ?? '.vanta/logs'),
    dashboardDir: process.env.VANTA_DASHBOARD_DIR
      ? path.resolve(process.env.VANTA_DASHBOARD_DIR)
      : path.join(packageRoot, 'dist/dashboard'),
    upstreams: {
      openai: process.env.VANTA_OPENAI_UPSTREAM ?? 'https://api.openai.com',
      anthropic: process.env.VANTA_ANTHROPIC_UPSTREAM ?? 'https://api.anthropic.com'
    }
  }
}
