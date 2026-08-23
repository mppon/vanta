import { createHash } from "node:crypto";
import { constants, promises as fs } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import path from "node:path";
import { BaseTool, type ToolExecutionContext, type ToolResult } from "../base";
import { WriteFileTool } from "../write";

interface EditFileInput {
  path: string;
  old_text: string;
  new_text: string;
  replace_all?: boolean;
  expected_sha256?: string;
}

interface EditFileToolOptions {
  workspaceRoot?: string;
  maxFileBytes?: number;
  maxPatternBytes?: number;
  maxResultBytes?: number;
  timeoutMs?: number;
  protectGitMetadata?: boolean;
}

interface MatchRange {
  start_line: number;
  end_line: number;
}

const MAX_PATH_LENGTH = 1_024;
const DEFAULT_MAX_FILE_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_PATTERN_BYTES = 256 * 1024;
const DEFAULT_MAX_RESULT_BYTES = 2 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 5_000;
const SHA256_PATTERN = /^[a-fA-F0-9]{64}$/;

type EditErrorCode =
  | "INVALID_INPUT"
  | "OUTSIDE_WORKSPACE"
  | "PROTECTED_PATH"
  | "FILE_NOT_FOUND"
  | "NOT_REGULAR_FILE"
  | "FILE_TOO_LARGE"
  | "BINARY_FILE"
  | "TEXT_NOT_FOUND"
  | "AMBIGUOUS_MATCH"
  | "RESULT_TOO_LARGE"
  | "EDIT_CONFLICT"
  | "EDIT_TIMEOUT"
  | "EDIT_CANCELLED"
  | "PERMISSION_DENIED"
  | "EDIT_FAILED";

/** 通过精确文本匹配和版本冲突检测编辑工作区 UTF-8 文本文件。 */
export class EditFileTool extends BaseTool<EditFileInput> {
  private readonly workspaceRoot: string;
  private readonly maxFileBytes: number;
  private readonly maxPatternBytes: number;
  private readonly maxResultBytes: number;
  private readonly timeoutMs: number;
  private readonly protectGitMetadata: boolean;
  private readonly writer: WriteFileTool;

  readonly definition = {
    name: "edit_file",
    description:
      "精确替换工作区文本文件中的内容。默认要求 old_text 只匹配一次；多处替换必须显式设置 replace_all=true。",
    input_schema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          minLength: 1,
          maxLength: MAX_PATH_LENGTH,
          description: "工作区内的文件路径，例如 src/index.ts"
        },
        old_text: {
          type: "string",
          minLength: 1,
          maxLength: DEFAULT_MAX_PATTERN_BYTES,
          description: "必须与文件内容完全匹配的原文本"
        },
        new_text: {
          type: "string",
          maxLength: DEFAULT_MAX_RESULT_BYTES,
          description: "替换后的文本，可以为空字符串"
        },
        replace_all: {
          type: "boolean",
          default: false,
          description: "是否替换所有非重叠匹配；默认 false"
        },
        expected_sha256: {
          type: "string",
          pattern: "^[a-fA-F0-9]{64}$",
          description: "原文件必须匹配的 SHA-256；不匹配时拒绝编辑"
        }
      },
      required: ["path", "old_text", "new_text"],
      additionalProperties: false
    }
  };

  /** 初始化文件、匹配文本、编辑结果、超时和 Git 元数据保护配置。 */
  constructor(options: EditFileToolOptions = {}) {
    super();
    this.workspaceRoot = path.resolve(options.workspaceRoot ?? process.cwd());
    this.maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
    this.maxPatternBytes = options.maxPatternBytes ?? DEFAULT_MAX_PATTERN_BYTES;
    this.maxResultBytes = options.maxResultBytes ?? DEFAULT_MAX_RESULT_BYTES;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.protectGitMetadata = options.protectGitMetadata ?? true;

    if (
      !Number.isInteger(this.maxFileBytes)
      || this.maxFileBytes < 1
      || !Number.isInteger(this.maxPatternBytes)
      || this.maxPatternBytes < 1
      || !Number.isInteger(this.maxResultBytes)
      || this.maxResultBytes < 1
      || !Number.isInteger(this.timeoutMs)
      || this.timeoutMs < 1
    ) {
      throw new Error("Invalid EditFileTool options.");
    }

    this.writer = new WriteFileTool({
      workspaceRoot: this.workspaceRoot,
      maxContentBytes: this.maxResultBytes,
      maxExistingFileBytes: this.maxFileBytes,
      timeoutMs: this.timeoutMs,
      protectGitMetadata: this.protectGitMetadata
    });
  }

  /**
   * 读取一致性快照、定位精确匹配、生成替换结果，并复用 write_file 的原子写入和
   * SHA-256 前置条件提交编辑，避免覆盖并发变更。
   */
  async execute(input: EditFileInput, context: ToolExecutionContext = {}): Promise<ToolResult> {
    const validationError = this.validateInput(input);
    if (validationError) return validationError;

    const oldTextBytes = Buffer.byteLength(input.old_text, "utf8");
    const newTextBytes = Buffer.byteLength(input.new_text, "utf8");
    if (oldTextBytes > this.maxPatternBytes || newTextBytes > this.maxResultBytes) {
      return this.failure("INVALID_INPUT", "The edit text exceeds the configured size limit.");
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
      const snapshot = await this.readSnapshot(input.path, abortController.signal);
      const expectedSha256 = input.expected_sha256?.toLowerCase();
      if (expectedSha256 !== undefined && expectedSha256 !== snapshot.sha256) {
        return this.failure(
          "EDIT_CONFLICT",
          "The file changed since it was read; expected_sha256 does not match."
        );
      }

      const matchIndexes = this.findMatches(snapshot.content, input.old_text);
      if (matchIndexes.length === 0) {
        return this.failure("TEXT_NOT_FOUND", "old_text was not found in the file.");
      }
      if (matchIndexes.length > 1 && input.replace_all !== true) {
        return this.failure(
          "AMBIGUOUS_MATCH",
          `old_text matched ${matchIndexes.length} times; provide more context or set replace_all=true.`
        );
      }

      const selectedIndexes = input.replace_all === true
        ? matchIndexes
        : [matchIndexes[0]];
      const editedContent = this.replaceAtIndexes(
        snapshot.content,
        input.old_text,
        input.new_text,
        selectedIndexes
      );
      if (Buffer.byteLength(editedContent, "utf8") > this.maxResultBytes) {
        return this.failure(
          "RESULT_TOO_LARGE",
          `The edited file exceeds the ${this.maxResultBytes}-byte result limit.`
        );
      }

      const ranges = selectedIndexes.map(index =>
        this.matchRange(snapshot.content, index, input.old_text));
      const writeResult = await this.writer.execute({
        path: snapshot.relativePath,
        content: editedContent,
        overwrite: true,
        expected_sha256: snapshot.sha256
      }, { signal: abortController.signal });

      if (!writeResult.success) {
        if (abortController.signal.aborted) {
          return timedOut
            ? this.failure("EDIT_TIMEOUT", "The file edit timed out.", true)
            : this.failure("EDIT_CANCELLED", "The file edit was cancelled.", true);
        }
        return this.mapWriteFailure(writeResult);
      }

      const changed = writeResult.metadata?.changed !== false;
      return {
        ...writeResult,
        content: changed
          ? `Edited ${snapshot.relativePath}: replaced ${selectedIndexes.length} occurrence(s).`
          : `${snapshot.relativePath} already contains the requested edit result.`,
        metadata: {
          ...writeResult.metadata,
          replacement_count: selectedIndexes.length,
          ranges,
          original_sha256: snapshot.sha256
        }
      };
    } catch (error) {
      if (abortController.signal.aborted) {
        return timedOut
          ? this.failure("EDIT_TIMEOUT", "The file edit timed out.", true)
          : this.failure("EDIT_CANCELLED", "The file edit was cancelled.", true);
      }
      return this.mapError(error);
    } finally {
      clearTimeout(timeout);
      context.signal?.removeEventListener("abort", abortFromContext);
    }
  }

  /** 安全读取目标文本文件，并返回内容、工作区相对路径和 SHA-256 一致性快照。 */
  private async readSnapshot(
    inputPath: string,
    signal: AbortSignal
  ): Promise<{ content: string; relativePath: string; sha256: string }> {
    const workspaceRoot = await fs.realpath(this.workspaceRoot);
    const requestedPath = path.resolve(workspaceRoot, inputPath);
    if (!this.isWithinRoot(workspaceRoot, requestedPath)) {
      throw this.codedError("OUTSIDE_WORKSPACE", "The requested path is outside the workspace.");
    }

    const requestedRelativePath = path.relative(workspaceRoot, requestedPath);
    if (this.protectGitMetadata && this.hasGitMetadataSegment(requestedRelativePath)) {
      throw this.codedError("PROTECTED_PATH", "Editing Git metadata through edit_file is blocked.");
    }

    let requestedStat;
    try {
      requestedStat = await fs.lstat(requestedPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        throw this.codedError("FILE_NOT_FOUND", "The requested file does not exist.");
      }
      throw error;
    }
    if (!requestedStat.isFile() || requestedStat.isSymbolicLink()) {
      throw this.codedError("NOT_REGULAR_FILE", "The requested path is not a regular file.");
    }

    const realPath = await fs.realpath(requestedPath);
    if (!this.isWithinRoot(workspaceRoot, realPath)) {
      throw this.codedError("OUTSIDE_WORKSPACE", "The requested path resolves outside the workspace.");
    }
    const relativePath = path.relative(workspaceRoot, realPath);
    if (this.protectGitMetadata && this.hasGitMetadataSegment(relativePath)) {
      throw this.codedError("PROTECTED_PATH", "Editing Git metadata through edit_file is blocked.");
    }

    let handle: FileHandle | undefined;
    try {
      handle = await fs.open(
        realPath,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
      );
      const stat = await handle.stat();
      if (!stat.isFile()) {
        throw this.codedError("NOT_REGULAR_FILE", "The requested path is not a regular file.");
      }
      if (stat.size > this.maxFileBytes) {
        throw this.codedError(
          "FILE_TOO_LARGE",
          `The file exceeds the ${this.maxFileBytes}-byte edit limit.`
        );
      }
      const bytes = await handle.readFile({ signal });
      if (this.isBinary(bytes)) {
        throw this.codedError("BINARY_FILE", "The requested file is not valid UTF-8 text.");
      }
      return {
        content: new TextDecoder("utf-8", { fatal: true }).decode(bytes),
        relativePath,
        sha256: createHash("sha256").update(bytes).digest("hex")
      };
    } finally {
      await handle?.close().catch(() => undefined);
    }
  }

  /** 查找旧文本的所有非重叠精确匹配起始位置。 */
  private findMatches(content: string, oldText: string): number[] {
    const matches: number[] = [];
    let offset = 0;
    while (offset <= content.length - oldText.length) {
      const index = content.indexOf(oldText, offset);
      if (index < 0) break;
      matches.push(index);
      offset = index + oldText.length;
    }
    return matches;
  }

  /** 按升序匹配位置一次性拼接替换结果，避免连续修改导致索引偏移。 */
  private replaceAtIndexes(
    content: string,
    oldText: string,
    newText: string,
    indexes: number[]
  ): string {
    const parts: string[] = [];
    let offset = 0;
    for (const index of indexes) {
      parts.push(content.slice(offset, index), newText);
      offset = index + oldText.length;
    }
    parts.push(content.slice(offset));
    return parts.join("");
  }

  /** 将一个字符偏移范围转换为便于调用方理解的起止行号。 */
  private matchRange(content: string, index: number, oldText: string): MatchRange {
    const startLine = this.lineNumberAt(content, index);
    return {
      start_line: startLine,
      end_line: startLine + this.countNewlines(oldText)
    };
  }

  /** 计算指定字符偏移所在的 1 基行号。 */
  private lineNumberAt(content: string, index: number): number {
    return this.countNewlines(content.slice(0, index)) + 1;
  }

  /** 统计字符串中的换行符数量。 */
  private countNewlines(value: string): number {
    let count = 0;
    for (const character of value) {
      if (character === "\n") count += 1;
    }
    return count;
  }

  /** 通过空字节、严格 UTF-8 解码和控制字符比例判断内容是否为二进制。 */
  private isBinary(bytes: Buffer): boolean {
    if (bytes.includes(0)) return true;
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      return true;
    }
    if (bytes.length === 0) return false;

    let controlBytes = 0;
    for (const byte of bytes) {
      if (byte < 32 && byte !== 9 && byte !== 10 && byte !== 13) controlBytes += 1;
    }
    return controlBytes / bytes.length > 0.1;
  }

  /** 对 edit_file 的字段白名单、文本参数、替换标记和摘要格式进行运行时校验。 */
  private validateInput(input: EditFileInput): ToolResult | undefined {
    if (!input || typeof input !== "object") {
      return this.failure("INVALID_INPUT", "Input must be an object.");
    }
    const allowedKeys = new Set([
      "path",
      "old_text",
      "new_text",
      "replace_all",
      "expected_sha256"
    ]);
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
    if (typeof input.old_text !== "string" || input.old_text.length === 0) {
      return this.failure("INVALID_INPUT", "old_text must be a non-empty string.");
    }
    if (typeof input.new_text !== "string") {
      return this.failure("INVALID_INPUT", "new_text must be a string.");
    }
    if (input.replace_all !== undefined && typeof input.replace_all !== "boolean") {
      return this.failure("INVALID_INPUT", "replace_all must be a boolean.");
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

  /** 将底层 write_file 失败转换为 edit_file 对应的业务错误码。 */
  private mapWriteFailure(result: ToolResult): ToolResult {
    if (result.error?.code === "WRITE_CONFLICT") {
      return this.failure("EDIT_CONFLICT", "The file changed before the edit could be committed.");
    }
    if (result.error?.code === "WRITE_TIMEOUT") {
      return this.failure("EDIT_TIMEOUT", "The file edit timed out.", true);
    }
    if (result.error?.code === "WRITE_CANCELLED") {
      return this.failure("EDIT_CANCELLED", "The file edit was cancelled.", true);
    }
    if (result.error?.code === "CONTENT_TOO_LARGE") {
      return this.failure("RESULT_TOO_LARGE", result.error.message);
    }
    if (result.error?.code === "OUTSIDE_WORKSPACE") {
      return this.failure("OUTSIDE_WORKSPACE", result.error.message);
    }
    if (result.error?.code === "PROTECTED_PATH") {
      return this.failure("PROTECTED_PATH", result.error.message);
    }
    if (result.error?.code === "NOT_REGULAR_FILE") {
      return this.failure("NOT_REGULAR_FILE", result.error.message);
    }
    if (result.error?.code === "EXISTING_FILE_TOO_LARGE") {
      return this.failure("FILE_TOO_LARGE", result.error.message);
    }
    if (result.error?.code === "PERMISSION_DENIED") {
      return this.failure("PERMISSION_DENIED", result.error.message);
    }
    return this.failure("EDIT_FAILED", "The edit could not be committed.", result.error?.retryable);
  }

  /** 判断相对路径是否经过受保护的 .git 元数据目录，比较时忽略大小写。 */
  private hasGitMetadataSegment(relativePath: string): boolean {
    return relativePath.split(path.sep).some(segment => segment.toLowerCase() === ".git");
  }

  /** 判断目标路径规范化后是否仍位于工作区根目录内。 */
  private isWithinRoot(root: string, target: string): boolean {
    const relative = path.relative(root, target);
    return relative === ""
      || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
  }

  /** 在编辑操作已取消时立即抛出 AbortError。 */
  private throwIfAborted(signal: AbortSignal): void {
    if (signal.aborted) {
      const error = new Error("The edit was aborted.");
      error.name = "AbortError";
      throw error;
    }
  }

  /** 创建携带 edit_file 业务错误码的内部异常。 */
  private codedError(code: EditErrorCode, message: string): Error {
    return Object.assign(new Error(message), { code });
  }

  /** 构造带稳定错误码和重试标识的编辑失败结果。 */
  private failure(code: EditErrorCode, message: string, retryable = false): ToolResult {
    return {
      success: false,
      content: `${code}: ${message}`,
      error: { code, message, retryable }
    };
  }

  /** 将内部业务异常和底层文件系统异常映射为 edit_file 的稳定错误。 */
  private mapError(error: unknown): ToolResult {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code && [
      "OUTSIDE_WORKSPACE",
      "PROTECTED_PATH",
      "FILE_NOT_FOUND",
      "NOT_REGULAR_FILE",
      "FILE_TOO_LARGE",
      "BINARY_FILE"
    ].includes(code)) {
      return this.failure(code as EditErrorCode, (error as Error).message);
    }
    if (code === "ENOENT") {
      return this.failure("FILE_NOT_FOUND", "The requested file does not exist.");
    }
    if (code === "EACCES" || code === "EPERM") {
      return this.failure("PERMISSION_DENIED", "Permission to edit the requested file was denied.");
    }
    if (code === "EISDIR" || code === "ELOOP") {
      return this.failure("NOT_REGULAR_FILE", "The requested path is not an editable regular file.");
    }
    return this.failure("EDIT_FAILED", "The file could not be edited.", code === "EBUSY");
  }
}
