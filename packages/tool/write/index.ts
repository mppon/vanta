import { createHash, randomUUID } from "node:crypto";
import { constants, promises as fs } from "node:fs";
import type { Stats } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import path from "node:path";
import { BaseTool, type ToolExecutionContext, type ToolResult } from "../base";

interface WriteFileInput {
  path: string;
  content: string;
  overwrite?: boolean;
  expected_sha256?: string;
}

interface WriteFileToolOptions {
  workspaceRoot?: string;
  maxContentBytes?: number;
  maxExistingFileBytes?: number;
  timeoutMs?: number;
  protectGitMetadata?: boolean;
}

interface ExistingFile {
  stat: Stats;
  sha256: string;
}

const MAX_PATH_LENGTH = 1_024;
const DEFAULT_MAX_CONTENT_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_EXISTING_FILE_BYTES = 10 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 5_000;
const SHA256_PATTERN = /^[a-fA-F0-9]{64}$/;

type WriteErrorCode =
  | "INVALID_INPUT"
  | "OUTSIDE_WORKSPACE"
  | "PROTECTED_PATH"
  | "PARENT_NOT_FOUND"
  | "ALREADY_EXISTS"
  | "NOT_REGULAR_FILE"
  | "CONTENT_TOO_LARGE"
  | "EXISTING_FILE_TOO_LARGE"
  | "WRITE_CONFLICT"
  | "WRITE_TIMEOUT"
  | "WRITE_CANCELLED"
  | "PERMISSION_DENIED"
  | "WRITE_FAILED";

export class WriteFileTool extends BaseTool<WriteFileInput> {
  private readonly workspaceRoot: string;
  private readonly maxContentBytes: number;
  private readonly maxExistingFileBytes: number;
  private readonly timeoutMs: number;
  private readonly protectGitMetadata: boolean;
  private readonly pathLocks = new Map<string, Promise<void>>();

  readonly definition = {
    name: "write_file",
    description:
      "向工作区内原子写入 UTF-8 文本。默认不覆盖已有文件；覆盖时应使用 overwrite，并优先提供 expected_sha256 防止覆盖并发修改。",
    input_schema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          minLength: 1,
          maxLength: MAX_PATH_LENGTH,
          description: "工作区内的文件路径，例如 src/index.ts"
        },
        content: {
          type: "string",
          maxLength: DEFAULT_MAX_CONTENT_BYTES,
          description: "要写入的完整 UTF-8 文本内容"
        },
        overwrite: {
          type: "boolean",
          default: false,
          description: "是否允许覆盖已有文件；默认 false"
        },
        expected_sha256: {
          type: "string",
          pattern: "^[a-fA-F0-9]{64}$",
          description: "已有文件必须匹配的 SHA-256；不匹配时拒绝写入"
        }
      },
      required: ["path", "content"],
      additionalProperties: false
    }
  };

  constructor(options: WriteFileToolOptions = {}) {
    super();
    this.workspaceRoot = path.resolve(options.workspaceRoot ?? process.cwd());
    this.maxContentBytes = options.maxContentBytes ?? DEFAULT_MAX_CONTENT_BYTES;
    this.maxExistingFileBytes = options.maxExistingFileBytes
      ?? DEFAULT_MAX_EXISTING_FILE_BYTES;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.protectGitMetadata = options.protectGitMetadata ?? true;

    if (
      !Number.isInteger(this.maxContentBytes)
      || this.maxContentBytes < 1
      || !Number.isInteger(this.maxExistingFileBytes)
      || this.maxExistingFileBytes < 1
      || !Number.isInteger(this.timeoutMs)
      || this.timeoutMs < 1
    ) {
      throw new Error("Invalid WriteFileTool options.");
    }
  }

  async execute(input: WriteFileInput, context: ToolExecutionContext = {}): Promise<ToolResult> {
    const validationError = this.validateInput(input);
    if (validationError) return validationError;

    const content = Buffer.from(input.content, "utf8");
    if (content.byteLength > this.maxContentBytes) {
      return this.failure(
        "CONTENT_TOO_LARGE",
        `Content exceeds the ${this.maxContentBytes}-byte write limit.`
      );
    }

    const abortController = new AbortController();
    let timedOut = false;
    const abortFromContext = () => abortController.abort(context.signal?.reason);
    if (context.signal?.aborted) abortFromContext();
    else context.signal?.addEventListener("abort", abortFromContext, { once: true });
    const timeout = setTimeout(() => {
      timedOut = true;
      abortController.abort();
    }, this.timeoutMs);
    timeout.unref();

    try {
      this.throwIfAborted(abortController.signal);
      const workspaceRoot = await fs.realpath(this.workspaceRoot);
      const requestedPath = path.resolve(workspaceRoot, input.path);
      if (!this.isWithinRoot(workspaceRoot, requestedPath)) {
        return this.failure("OUTSIDE_WORKSPACE", "The requested path is outside the workspace.");
      }

      const requestedRelativePath = path.relative(workspaceRoot, requestedPath);
      if (this.protectGitMetadata && this.hasGitMetadataSegment(requestedRelativePath)) {
        return this.failure("PROTECTED_PATH", "Writing Git metadata through write_file is blocked.");
      }

      const requestedParent = path.dirname(requestedPath);
      let realParent: string;
      try {
        realParent = await fs.realpath(requestedParent);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          return this.failure("PARENT_NOT_FOUND", "The destination directory does not exist.");
        }
        throw error;
      }
      if (!this.isWithinRoot(workspaceRoot, realParent)) {
        return this.failure(
          "OUTSIDE_WORKSPACE",
          "The destination directory resolves outside the workspace."
        );
      }

      const targetPath = path.join(realParent, path.basename(requestedPath));
      const relativePath = path.relative(workspaceRoot, targetPath);
      if (this.protectGitMetadata && this.hasGitMetadataSegment(relativePath)) {
        return this.failure("PROTECTED_PATH", "Writing Git metadata through write_file is blocked.");
      }
      return await this.withPathLock(targetPath, abortController.signal, async () => {
        this.throwIfAborted(abortController.signal);
        return await this.commitWrite({
          targetPath,
          relativePath,
          content,
          overwrite: input.overwrite ?? false,
          expectedSha256: input.expected_sha256?.toLowerCase(),
          signal: abortController.signal
        });
      });
    } catch (error) {
      if (abortController.signal.aborted) {
        return timedOut
          ? this.failure("WRITE_TIMEOUT", "The file write timed out.", true)
          : this.failure("WRITE_CANCELLED", "The file write was cancelled.", true);
      }
      return this.mapError(error);
    } finally {
      clearTimeout(timeout);
      context.signal?.removeEventListener("abort", abortFromContext);
    }
  }

  private async commitWrite(options: {
    targetPath: string;
    relativePath: string;
    content: Buffer;
    overwrite: boolean;
    expectedSha256?: string;
    signal: AbortSignal;
  }): Promise<ToolResult> {
    const existing = await this.inspectExisting(options.targetPath, options.signal);
    const newSha256 = this.sha256(options.content);

    if (!existing && options.expectedSha256) {
      return this.failure(
        "WRITE_CONFLICT",
        "The file does not exist, so expected_sha256 cannot be satisfied."
      );
    }
    if (existing && options.expectedSha256 !== undefined
      && existing.sha256 !== options.expectedSha256) {
      return this.failure(
        "WRITE_CONFLICT",
        "The file changed since it was read; expected_sha256 does not match."
      );
    }
    if (existing?.sha256 === newSha256) {
      return this.success(options.relativePath, options.content.byteLength, newSha256, {
        created: false,
        changed: false,
        atomic: true,
        previous_sha256: existing.sha256
      });
    }
    if (existing && !options.overwrite) {
      return this.failure(
        "ALREADY_EXISTS",
        "The file already exists; set overwrite=true to replace it."
      );
    }

    const mode = existing ? existing.stat.mode & 0o777 : 0o644;
    const directory = path.dirname(options.targetPath);
    const temporaryPath = path.join(
      directory,
      `.${path.basename(options.targetPath)}.vanta-${process.pid}-${randomUUID()}.tmp`
    );
    let temporaryHandle: FileHandle | undefined;
    let committed = false;

    try {
      temporaryHandle = await fs.open(
        temporaryPath,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
        mode
      );
      await temporaryHandle.writeFile(options.content, { signal: options.signal });
      await temporaryHandle.sync();
      await temporaryHandle.close();
      temporaryHandle = undefined;
      this.throwIfAborted(options.signal);

      if (existing) {
        if (!await this.matchesSnapshot(options.targetPath, existing, options.signal)) {
          return this.failure(
            "WRITE_CONFLICT",
            "The file changed while the write was being prepared."
          );
        }
        await fs.rename(temporaryPath, options.targetPath);
        committed = true;
      } else if (options.overwrite) {
        await fs.rename(temporaryPath, options.targetPath);
        committed = true;
      } else {
        await fs.link(temporaryPath, options.targetPath);
        committed = true;
        await fs.unlink(temporaryPath).catch(() => undefined);
      }
      const directorySynced = await this.syncDirectory(directory);

      return this.success(options.relativePath, options.content.byteLength, newSha256, {
        created: existing === undefined,
        changed: true,
        atomic: true,
        directory_synced: directorySynced,
        ...(existing ? { previous_sha256: existing.sha256 } : {})
      });
    } finally {
      await temporaryHandle?.close().catch(() => undefined);
      if (!committed) await fs.unlink(temporaryPath).catch(() => undefined);
    }
  }

  private async inspectExisting(
    targetPath: string,
    signal: AbortSignal
  ): Promise<ExistingFile | undefined> {
    let pathStat: Stats;
    try {
      pathStat = await fs.lstat(targetPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
    if (!pathStat.isFile() || pathStat.isSymbolicLink()) {
      throw this.codedError("NOT_REGULAR_FILE", "The destination is not a regular file.");
    }
    if (pathStat.size > this.maxExistingFileBytes) {
      throw this.codedError(
        "EXISTING_FILE_TOO_LARGE",
        `The existing file exceeds the ${this.maxExistingFileBytes}-byte inspection limit.`
      );
    }

    let handle: FileHandle | undefined;
    try {
      handle = await fs.open(
        targetPath,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
      );
      const stat = await handle.stat();
      if (!stat.isFile()) {
        throw this.codedError("NOT_REGULAR_FILE", "The destination is not a regular file.");
      }
      if (stat.size > this.maxExistingFileBytes) {
        throw this.codedError(
          "EXISTING_FILE_TOO_LARGE",
          `The existing file exceeds the ${this.maxExistingFileBytes}-byte inspection limit.`
        );
      }
      const currentContent = await handle.readFile({ signal });
      return { stat, sha256: this.sha256(currentContent) };
    } finally {
      await handle?.close().catch(() => undefined);
    }
  }

  private async matchesSnapshot(
    targetPath: string,
    expected: ExistingFile,
    signal: AbortSignal
  ): Promise<boolean> {
    try {
      const current = await this.inspectExisting(targetPath, signal);
      return current !== undefined
        && current.stat.dev === expected.stat.dev
        && current.stat.ino === expected.stat.ino
        && current.stat.size === expected.stat.size
        && current.stat.mtimeMs === expected.stat.mtimeMs
        && current.sha256 === expected.sha256;
    } catch (error) {
      if (signal.aborted) throw error;
      return false;
    }
  }

  private async syncDirectory(directory: string): Promise<boolean> {
    let handle: FileHandle | undefined;
    try {
      handle = await fs.open(directory, constants.O_RDONLY);
      await handle.sync();
      return true;
    } catch {
      return false;
    } finally {
      await handle?.close().catch(() => undefined);
    }
  }

  private async withPathLock<T>(
    key: string,
    signal: AbortSignal,
    operation: () => Promise<T>
  ): Promise<T> {
    const previous = this.pathLocks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const tail = previous.then(() => gate);
    this.pathLocks.set(key, tail);

    try {
      await this.waitFor(previous, signal);
      this.throwIfAborted(signal);
      return await operation();
    } finally {
      release();
      void tail.finally(() => {
        if (this.pathLocks.get(key) === tail) this.pathLocks.delete(key);
      });
    }
  }

  private async waitFor(promise: Promise<void>, signal: AbortSignal): Promise<void> {
    if (signal.aborted) this.throwIfAborted(signal);
    await new Promise<void>((resolve, reject) => {
      const abort = () => reject(this.abortError());
      signal.addEventListener("abort", abort, { once: true });
      void promise.then(() => {
        signal.removeEventListener("abort", abort);
        resolve();
      });
    });
  }

  private validateInput(input: WriteFileInput): ToolResult | undefined {
    if (!input || typeof input !== "object") {
      return this.failure("INVALID_INPUT", "Input must be an object.");
    }
    const allowedKeys = new Set(["path", "content", "overwrite", "expected_sha256"]);
    if (Object.keys(input).some(key => !allowedKeys.has(key))) {
      return this.failure("INVALID_INPUT", "Input contains unsupported properties.");
    }
    if (
      typeof input.path !== "string"
      || input.path.length === 0
      || input.path.length > MAX_PATH_LENGTH
      || input.path.includes("\0")
    ) {
      return this.failure("INVALID_INPUT", "path must be a non-empty file path.");
    }
    if (typeof input.content !== "string") {
      return this.failure("INVALID_INPUT", "content must be a string.");
    }
    if (input.overwrite !== undefined && typeof input.overwrite !== "boolean") {
      return this.failure("INVALID_INPUT", "overwrite must be a boolean.");
    }
    if (
      input.expected_sha256 !== undefined
      && (typeof input.expected_sha256 !== "string"
        || !SHA256_PATTERN.test(input.expected_sha256))
    ) {
      return this.failure("INVALID_INPUT", "expected_sha256 must be a 64-character hex digest.");
    }
    return undefined;
  }

  private hasGitMetadataSegment(relativePath: string): boolean {
    return relativePath.split(path.sep).some(segment => segment.toLowerCase() === ".git");
  }

  private isWithinRoot(root: string, target: string): boolean {
    const relative = path.relative(root, target);
    return relative === ""
      || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
  }

  private sha256(content: string | Buffer): string {
    return createHash("sha256").update(content).digest("hex");
  }

  private throwIfAborted(signal: AbortSignal): void {
    if (signal.aborted) throw this.abortError();
  }

  private abortError(): Error {
    const error = new Error("The write was aborted.");
    error.name = "AbortError";
    return error;
  }

  private codedError(code: WriteErrorCode, message: string): Error {
    return Object.assign(new Error(message), { code });
  }

  private success(
    relativePath: string,
    bytes: number,
    sha256: string,
    metadata: Record<string, unknown>
  ): ToolResult {
    const message = metadata.changed === false
      ? `${relativePath} already contains the requested content (sha256: ${sha256}).`
      : `Wrote ${bytes} bytes to ${relativePath} (sha256: ${sha256}).`;
    return {
      success: true,
      content: message,
      metadata: { path: relativePath, bytes, sha256, ...metadata }
    };
  }

  private failure(code: WriteErrorCode, message: string, retryable = false): ToolResult {
    return {
      success: false,
      content: `${code}: ${message}`,
      error: { code, message, retryable }
    };
  }

  private mapError(error: unknown): ToolResult {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code && [
      "NOT_REGULAR_FILE",
      "EXISTING_FILE_TOO_LARGE"
    ].includes(code)) {
      return this.failure(code as WriteErrorCode, (error as Error).message);
    }
    if (code === "EACCES" || code === "EPERM" || code === "EROFS") {
      return this.failure("PERMISSION_DENIED", "Permission to write the requested file was denied.");
    }
    if (code === "EEXIST") {
      return this.failure("ALREADY_EXISTS", "The destination was created concurrently.");
    }
    if (code === "EISDIR" || code === "ELOOP") {
      return this.failure("NOT_REGULAR_FILE", "The destination is not a writable regular file.");
    }
    return this.failure(
      "WRITE_FAILED",
      "The file could not be written.",
      code === "EBUSY" || code === "EMFILE" || code === "ENFILE"
    );
  }
}
