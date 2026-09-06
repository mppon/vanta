import process from 'node:process'
import dotenv from 'dotenv'
import { loadObservabilityConfig } from './config'
import { createObservabilityServer } from './server'

dotenv.config()

const config = loadObservabilityConfig()
const server = createObservabilityServer(config)

server.listen(config.port, config.host, () => {
  console.log(`[observability] proxy + dashboard: http://${config.host}:${config.port}`)
  console.log(`[observability] logs: ${config.logDir}`)
})

function shutdown(): void {
  server.close(() => process.exit(0))
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
