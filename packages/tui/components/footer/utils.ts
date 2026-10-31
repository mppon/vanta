import { execFile } from 'node:child_process'
import { watch, type FSWatcher } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const BRANCH_CHANGE_DELAY = 500

/** 向上寻找仓库元数据；worktree 的 .git 文件指向实际的 gitdir。 */
async function findGitDir(cwd: string): Promise<string | undefined> {
  let current = resolve(cwd)
  while (true) {
    const dotGit = join(current, '.git')
    try {
      if ((await stat(dotGit)).isDirectory()) return dotGit
      const match = /^gitdir:\s*(.+)\s*$/im.exec(await readFile(dotGit, 'utf8'))
      if (match) return isAbsolute(match[1]) ? match[1] : resolve(current, match[1])
    } catch {
      // 当前目录没有 .git，继续向父目录查找。
    }
    const parent = dirname(current)
    if (parent === current) return undefined
    current = parent
  }
}

/** HEAD 的符号引用直接给出分支；其他情况兼容 reftable 和游离状态。 */
async function readBranch(headPath: string, cwd: string, reftable: boolean): Promise<string> {
  if (!reftable) {
    try {
      const head = (await readFile(headPath, 'utf8')).trim()
      if (head.startsWith('ref: refs/heads/')) return head.slice('ref: refs/heads/'.length)
    } catch {
      // 某些引用存储布局下，回退到 git 查询。
    }
  }
  try {
    return (await execFileAsync('git', ['symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd })).stdout.trim() || 'detached'
  } catch {
    return 'detached'
  }
}

class GitBranchWatcher {
  private branch?: string
  private watcher?: FSWatcher
  private reftableWatcher?: FSWatcher
  private reftable = false
  private timer?: ReturnType<typeof setTimeout>
  private disposed = false
  private headPath?: string

  constructor(private cwd: string, private onChange: () => void) {
    void this.init()
  }

  getBranch(): string | undefined {
    return this.branch
  }

  private async init(): Promise<void> {
    const gitDir = await findGitDir(this.cwd)
    if (!gitDir || this.disposed) return
    this.headPath = join(gitDir, 'HEAD')
    try {
      this.reftable = (await stat(join(gitDir, 'reftable'))).isDirectory()
    } catch {
      this.reftable = false
    }
    if (this.disposed) return
    const scheduleRefresh = () => {
      if (this.timer) clearTimeout(this.timer)
      this.timer = setTimeout(() => {
        this.timer = undefined
        void this.refresh()
      }, BRANCH_CHANGE_DELAY)
    }
    try {
      /** 监听目录而非 HEAD 文件，以便捕获 Git 原子替换 HEAD 的操作。 */
      this.watcher = watch(gitDir, (_event, filename) => {
        if (filename && filename.toString() !== 'HEAD') return
        scheduleRefresh()
      })
      this.watcher.on('error', () => {
        /** 监听失败只停用监听，不能丢弃仍在进行的首次分支读取。 */
        this.watcher?.close()
        this.watcher = undefined
      })
      this.watcher.unref()
    } catch {
      // 文件系统不支持监听时仍可读取首次分支。
    }
    if (this.reftable) {
      try {
        this.reftableWatcher = watch(join(gitDir, 'reftable'), scheduleRefresh)
        this.reftableWatcher.on('error', () => {
          this.reftableWatcher?.close()
          this.reftableWatcher = undefined
        })
        this.reftableWatcher.unref()
      } catch {
        // 不支持监听时保留首次读取的分支。
      }
    }
    await this.refresh()
  }

  private async refresh(): Promise<void> {
    if (!this.headPath) return
    const branch = await readBranch(this.headPath, this.cwd, this.reftable)
    if (this.disposed || branch === this.branch) return
    this.branch = branch
    this.onChange()
  }

  dispose(): void {
    this.disposed = true
    if (this.timer) clearTimeout(this.timer)
    this.watcher?.close()
    this.reftableWatcher?.close()
  }
}

export { GitBranchWatcher }
