import type { BaseTool } from '../base'
import { WebFetchTool } from './fetch'
import type { WebFetchImpl } from './utils/http'
import type { WebLookup } from './utils/url-safety'
import type { ProxyConfig } from '../utils/proxy-env'

export interface CreateWebToolsOptions {
  fetchImpl?: WebFetchImpl
  lookup?: WebLookup
  proxyConfig?: ProxyConfig
}

export { WebFetchTool } from './fetch'
export type { WebFetchFormat, WebFetchInput } from './types'

/** 创建当前可用的内置 web 工具。 */
export function createWebTools(options: CreateWebToolsOptions = {}): BaseTool[] {
  return [
    new WebFetchTool({
      fetchImpl: options.fetchImpl,
      lookup: options.lookup,
      proxyConfig: options.proxyConfig
    })
  ]
}
