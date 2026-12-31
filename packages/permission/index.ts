import { randomUUID } from 'node:crypto'
import { lstat, readlink, realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

export type PermissionMode = 'workspace' | 'full'

export type PermissionAction = 'read' | 'write' | 'execute' | 'unknown'

export type PermissionResourceScope = 'exact' | 'subtree'

export interface PermissionResource {
  path: string
  action: 'read' | 'write'
  scope: PermissionResourceScope
}

export type ToolPermissionRequest =
  | { kind: 'allow' }
  | { kind: 'ask', reason?: string }
  | { kind: 'resources', action: 'read' | 'write', resources: PermissionResource[], reason?: string }

export type PermissionApprovalChoice = 'allow_once' | 'allow_session' | 'deny'

export interface PermissionApprovalRequest {
  id: string
  toolName: string
  displayName: string
  mode: PermissionMode
  action: PermissionAction
  paths: string[]
  reason: string
  signal?: AbortSignal
}

export type PermissionApprovalHandler = (
  request: PermissionApprovalRequest
) => Promise<PermissionApprovalChoice>

export interface PermissionAuthorizationRequest {
  toolName: string
  displayName: string
  request: ToolPermissionRequest
  signal?: AbortSignal
}

export interface PermissionAuthorizationResult {
  allowed: boolean
  message?: string
}

export interface PermissionProvider {
  authorize(request: PermissionAuthorizationRequest): Promise<PermissionAuthorizationResult>
}

export interface PermissionSessionGrant {
  action: 'read' | 'write'
  path: string
  scope: PermissionResourceScope
}

export interface PermissionSessionState {
  grants: PermissionSessionGrant[]
  unknownTools: string[]
}

export type PermissionSessionStateWriter = (
  state: PermissionSessionState
) => Promise<void>

/** 递归解析真实路径；目标不存在时回退到最近的已存在父目录并处理悬空符号链接。 */
export async function canonicalizePath(input: string): Promise<string> {
  return await canonicalizePathInternal(resolve(input), new Set<string>())
}

/** 限制符号链接循环深度，并解析存在的目标或祖先目录。 */
async function canonicalizePathInternal(input: string, seen: Set<string>): Promise<string> {
  const absolutePath = resolve(input)
  if (seen.has(absolutePath)) return absolutePath
  seen.add(absolutePath)

  try {
    return await realpath(absolutePath)
  } catch {
  }

  try {
    const fileStat = await lstat(absolutePath)
    if (fileStat.isSymbolicLink()) {
      const linkTarget = await readlink(absolutePath)
      return await canonicalizePathInternal(resolve(dirname(absolutePath), linkTarget), seen)
    }
  } catch {
  }

  const parent = dirname(absolutePath)
  if (parent === absolutePath) return absolutePath
  return join(await canonicalizePathInternal(parent, seen), basename(absolutePath))
}

/** 判断目标路径是否位于指定根目录内，包含根目录本身。 */
export function isPathInside(root: string, target: string): boolean {
  const relativePath = relative(root, target)
  return relativePath === ''
    || (relativePath !== '..'
      && !relativePath.startsWith(`..${sep}`)
      && !isAbsolute(relativePath))
}

/** 管理工作区权限模式、会话授权和审批交互。 */
export class PermissionController implements PermissionProvider {
  private mode: PermissionMode = 'workspace'
  private readonly sessionGrants: PermissionSessionGrant[] = []
  private readonly unknownToolGrants = new Set<string>()
  private approvalHandler?: PermissionApprovalHandler
  private sessionStateWriter?: PermissionSessionStateWriter

  /** 保存规范化后的工作区根目录。 */
  private constructor(private readonly workspaceRoot: string) {
  }

  /** 解析工作区真实路径并创建权限控制器。 */
  static async create(workspaceRoot: string): Promise<PermissionController> {
    return new PermissionController(await canonicalizePath(workspaceRoot))
  }

  /** 返回当前会话使用的权限模式。 */
  public getMode(): PermissionMode {
    return this.mode
  }

  /** 切换当前会话权限模式。 */
  public setMode(mode: PermissionMode): void {
    this.mode = mode
  }

  /** 注册 TUI 审批处理函数；没有处理函数时审批会失败关闭。 */
  public setApprovalHandler(handler?: PermissionApprovalHandler): void {
    this.approvalHandler = handler
  }

  /** 注册当前 session 的权限状态持久化回调。 */
  public setSessionStateWriter(writer?: PermissionSessionStateWriter): void {
    this.sessionStateWriter = writer
  }

  /** 导出可持久化的当前 session 权限状态副本。 */
  public getSessionState(): PermissionSessionState {
    return {
      grants: this.sessionGrants.map(grant => ({ ...grant })),
      unknownTools: [...this.unknownToolGrants]
    }
  }

  /** 用持久化的 session 权限状态替换内存中的会话授权。 */
  public restoreSessionState(state?: PermissionSessionState): void {
    this.sessionGrants.length = 0
    this.unknownToolGrants.clear()
    if (!state) return
    for (const grant of state.grants) {
      this.sessionGrants.push({ ...grant })
    }
    for (const toolName of state.unknownTools) {
      this.unknownToolGrants.add(toolName)
    }
  }

  /** 在切换 session 时恢复默认模式并清空所有会话授权。 */
  public resetSession(): void {
    this.mode = 'workspace'
    this.sessionGrants.length = 0
    this.unknownToolGrants.clear()
  }

  /** 判断工具调用是否允许，并在需要时向用户发起审批。 */
  public async authorize(request: PermissionAuthorizationRequest): Promise<PermissionAuthorizationResult> {
    if (this.mode === 'full' || request.request.kind === 'allow') return { allowed: true }

    if (request.request.kind === 'ask') {
      if (this.unknownToolGrants.has(request.toolName)) return { allowed: true }
      const outcome = await this.askAndMaybeGrant(request, {
        action: 'unknown',
        paths: [],
        reason: request.request.reason ?? 'Tool requires approval in workspace mode.'
      })
      if (outcome.allowed && outcome.grantSession) {
        this.unknownToolGrants.add(request.toolName)
        try {
          await this.persistSessionState()
        } catch (error) {
          this.unknownToolGrants.delete(request.toolName)
          throw error
        }
      }
      return {
        allowed: outcome.allowed,
        ...outcome.message ? { message: outcome.message } : {}
      }
    }

    const resources = await Promise.all(request.request.resources.map(async resource => ({
      ...resource,
      path: await canonicalizePath(resource.path)
    })))
    const uncovered = resources.filter(resource =>
      !isPathInside(this.workspaceRoot, resource.path) && !this.hasGrant(resource)
    )

    if (uncovered.length === 0) return { allowed: true }

    const paths = [...new Set(uncovered.map(resource => resource.path))]
    const reason = request.request.reason
      ?? (request.request.action === 'read'
        ? 'Read outside the workspace.'
        : 'Write outside the workspace.')
    const outcome = await this.askAndMaybeGrant(request, {
      action: request.request.action,
      paths,
      reason
    })
    if (!outcome.allowed) return outcome

    if (outcome.grantSession) {
      const added: PermissionSessionGrant[] = []
      for (const resource of uncovered) {
        const grant: PermissionSessionGrant = {
          action: resource.action,
          path: resource.path,
          scope: resource.scope
        }
        this.sessionGrants.push(grant)
        added.push(grant)
      }
      try {
        await this.persistSessionState()
      } catch (error) {
        for (const grant of added) {
          const index = this.sessionGrants.indexOf(grant)
          if (index >= 0) this.sessionGrants.splice(index, 1)
        }
        throw error
      }
    }
    return { allowed: true }
  }

  /** 将当前会话授权写入 session 存储，并在没有 writer 时跳过。 */
  private async persistSessionState(): Promise<void> {
    if (!this.sessionStateWriter) return
    await this.sessionStateWriter(this.getSessionState())
  }

  /** 发起一次审批，并在用户选择会话授权时返回需要记录的标记。 */
  private async askAndMaybeGrant(
    request: PermissionAuthorizationRequest,
    details: { action: PermissionAction, paths: string[], reason: string }
  ): Promise<PermissionAuthorizationResult & { grantSession?: boolean }> {
    if (!this.approvalHandler) {
      return {
        allowed: false,
        message: 'Permission denied: no approval handler is available.'
      }
    }

    const choice = await this.requestApproval({
      id: randomUUID(),
      toolName: request.toolName,
      displayName: request.displayName,
      mode: this.mode,
      action: details.action,
      paths: details.paths,
      reason: details.reason,
      ...request.signal ? { signal: request.signal } : {}
    })

    if (choice === 'deny') {
      return {
        allowed: false,
        message: details.paths.length > 0
          ? `Permission denied for ${details.action} access: ${details.paths.join(', ')}`
          : `Permission denied for tool ${request.displayName}.`
      }
    }

    return {
      allowed: true,
      grantSession: choice === 'allow_session'
    }
  }

  /** 等待审批结果，并在调用取消时立即失败关闭。 */
  private async requestApproval(request: PermissionApprovalRequest): Promise<PermissionApprovalChoice> {
    if (!this.approvalHandler) return 'deny'
    if (request.signal?.aborted) return 'deny'

    const pending = this.approvalHandler(request)
    if (!request.signal) return await pending

    return await new Promise<PermissionApprovalChoice>(resolveChoice => {
      let settled = false
      const finish = (choice: PermissionApprovalChoice): void => {
        if (settled) return
        settled = true
        request.signal?.removeEventListener('abort', onAbort)
        resolveChoice(choice)
      }
      const onAbort = (): void => finish('deny')
      request.signal?.addEventListener('abort', onAbort, { once: true })
      void pending.then(finish, () => finish('deny'))
    })
  }

  /** 判断已有会话授权是否覆盖目标资源。 */
  private hasGrant(resource: PermissionResource): boolean {
    return this.sessionGrants.some(grant => {
      if (grant.action !== resource.action) return false
      if (grant.scope === 'exact') {
        return resource.scope === 'exact' && grant.path === resource.path
      }
      return isPathInside(grant.path, resource.path)
    })
  }
}
