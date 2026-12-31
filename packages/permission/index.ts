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
  private authorizationQueue: Promise<void> = Promise.resolve()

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

  /** 判断工具调用是否允许，并串行执行需要审批的授权流程。 */
  public async authorize(request: PermissionAuthorizationRequest): Promise<PermissionAuthorizationResult> {
    if (this.mode === 'full') return { allowed: true }
    const toolRequest = request.request
    if (toolRequest.kind === 'allow') return { allowed: true }

    if (toolRequest.kind === 'ask') {
      if (this.unknownToolGrants.has(request.toolName)) return { allowed: true }
      return await this.runAuthorizationExclusive<PermissionAuthorizationResult>(
        request.signal,
        async () => {
          if (this.mode === 'full' || this.unknownToolGrants.has(request.toolName)) {
            return { allowed: true }
          }
          const outcome = await this.askAndMaybeGrant(request, {
            action: 'unknown',
            paths: [],
            reason: toolRequest.reason ?? 'Tool requires approval in workspace mode.'
          })
          if (!outcome.allowed) return outcome
          if (outcome.grantSession) {
            const nextState = this.getSessionState()
            if (!nextState.unknownTools.includes(request.toolName)) {
              nextState.unknownTools.push(request.toolName)
            }
            await this.commitSessionState(nextState)
          }
          return { allowed: true }
        },
        () => ({
          allowed: false,
          message: `Permission denied for tool ${request.displayName}.`
        })
      )
    }

    const resources = await Promise.all(toolRequest.resources.map(async resource => ({
      ...resource,
      path: await canonicalizePath(resource.path)
    })))
    const initiallyUncovered = resources.filter(resource =>
      !isPathInside(this.workspaceRoot, resource.path) && !this.hasGrant(resource)
    )

    if (initiallyUncovered.length === 0) return { allowed: true }

    const reason = toolRequest.reason
      ?? (toolRequest.action === 'read'
        ? 'Read outside the workspace.'
        : 'Write outside the workspace.')
    return await this.runAuthorizationExclusive<PermissionAuthorizationResult>(
      request.signal,
      async () => {
        if (this.mode === 'full') return { allowed: true }
        const uncovered = resources.filter(resource =>
          !isPathInside(this.workspaceRoot, resource.path) && !this.hasGrant(resource)
        )
        if (uncovered.length === 0) return { allowed: true }

        const paths = [...new Set(uncovered.map(resource => resource.path))]
        const outcome = await this.askAndMaybeGrant(request, {
          action: toolRequest.action,
          paths,
          reason
        })
        if (!outcome.allowed) return outcome

        if (outcome.grantSession) {
          const nextState = this.getSessionState()
          for (const resource of uncovered) {
            if (this.isCoveredByGrants(resource, nextState.grants)) continue
            nextState.grants.push({
              action: resource.action,
              path: resource.path,
              scope: resource.scope
            })
          }
          await this.commitSessionState(nextState)
        }
        return { allowed: true }
      },
      () => {
        const paths = [...new Set(initiallyUncovered.map(resource => resource.path))]
        return {
          allowed: false,
          message: `Permission denied for ${toolRequest.action} access: ${paths.join(', ')}`
        }
      }
    )
  }

  /** 串行执行需要审批的授权流程，并在排队取消时立即失败关闭。 */
  private async runAuthorizationExclusive<T>(
    signal: AbortSignal | undefined,
    task: () => Promise<T>,
    getAbortedResult: () => T
  ): Promise<T> {
    if (signal?.aborted) return getAbortedResult()

    const previous = this.authorizationQueue
    let release!: () => void
    const current = new Promise<void>(resolve => {
      release = resolve
    })
    this.authorizationQueue = previous.then(() => current, () => current)
    let acquired = false
    return await new Promise<T>((resolve, reject) => {
      const onAbort = (): void => {
        if (!acquired) resolve(getAbortedResult())
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      void previous.then(async () => {
        acquired = true
        signal?.removeEventListener('abort', onAbort)
        try {
          if (signal?.aborted) {
            resolve(getAbortedResult())
            return
          }
          resolve(await task())
        } catch (error) {
          reject(error)
        } finally {
          release()
        }
      })
    })
  }

  /** 先持久化新的会话权限状态，成功后再替换内存状态。 */
  private async commitSessionState(nextState: PermissionSessionState): Promise<void> {
    if (this.sessionStateWriter) {
      await this.sessionStateWriter({
        grants: nextState.grants.map(grant => ({ ...grant })),
        unknownTools: [...nextState.unknownTools]
      })
    }
    this.restoreSessionState(nextState)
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

  /** 判断单条会话授权是否覆盖目标资源。 */
  private matchesGrant(grant: PermissionSessionGrant, resource: PermissionResource): boolean {
    if (grant.action !== resource.action) return false
    if (grant.scope === 'exact') {
      return resource.scope === 'exact' && grant.path === resource.path
    }
    return isPathInside(grant.path, resource.path)
  }

  /** 判断授权列表是否已经覆盖目标资源。 */
  private isCoveredByGrants(
    resource: PermissionResource,
    grants: readonly PermissionSessionGrant[]
  ): boolean {
    return grants.some(grant => this.matchesGrant(grant, resource))
  }

  /** 判断已有会话授权是否覆盖目标资源。 */
  private hasGrant(resource: PermissionResource): boolean {
    return this.isCoveredByGrants(resource, this.sessionGrants)
  }
}
