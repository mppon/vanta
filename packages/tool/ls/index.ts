import { promises as fs } from "node:fs";
import path from "node:path";
import { BaseTool, type ToolExecutionContext, type ToolResult } from "../base";
import {
  DEFAULT_MAX_OUTPUT_BYTES,
  DEFAULT_TIMEOUT_MS,
  abortFailure,
  appendBoundedLine,
  createOperationScope,
  failure,
  hasOnlyKeys,
  isPlainObject,
  mapSearchError,
  resolveSearchPath,
  throwIfAborted,
  toPosixPath,
  validPath,
  validateCommonOptions,
  type SearchToolOptions
} from "../search-shared";

interface LsInput {
  path?: string;
  include_hidden?: boolean;
  max_entries?: number;
}

interface LsToolOptions extends SearchToolOptions {
  defaultMaxEntries?: number;
  maxEntries?: number;
}

interface ListedEntry {
  name: string;
  relativePath: string;
  kind: "directory" | "file" | "symlink" | "other";
  size: number;
  modifiedAt: string;
}

const DEFAULT_MAX_ENTRIES = 200;
const MAX_ENTRIES = 2_000;

/** 列出工作区目录的直接子项及其基础文件系统元数据。 */
export class LsTool extends BaseTool<LsInput> {
  private readonly workspaceRoot: string;
  private readonly timeoutMs: number;
  private readonly maxOutputBytes: number;
  private readonly defaultMaxEntries: number;
  private readonly maxEntries: number;

  readonly definition = {
    name: "ls",
    description:
      "列出工作区目录的直接子项，返回类型、字节数、修改时间和相对路径；不会跟随符号链接。",
    input_schema: {
      type: "object",
      properties: {
        path: { type: "string", default: ".", description: "要列出的工作区目录" },
        include_hidden: { type: "boolean", default: false },
        max_entries: {
          type: "integer",
          minimum: 1,
          maximum: MAX_ENTRIES,
          default: DEFAULT_MAX_ENTRIES
        }
      },
      additionalProperties: false
    }
  };

  /** 初始化工作区、超时、最大条目数和最大输出字节数配置。 */
  constructor(options: LsToolOptions = {}) {
    super();
    this.workspaceRoot = path.resolve(options.workspaceRoot ?? process.cwd());
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
    this.defaultMaxEntries = options.defaultMaxEntries ?? DEFAULT_MAX_ENTRIES;
    this.maxEntries = options.maxEntries ?? MAX_ENTRIES;
    validateCommonOptions({
      workspaceRoot: this.workspaceRoot,
      timeoutMs: this.timeoutMs,
      maxOutputBytes: this.maxOutputBytes
    });
    if (
      !Number.isInteger(this.defaultMaxEntries)
      || !Number.isInteger(this.maxEntries)
      || this.defaultMaxEntries < 1
      || this.maxEntries < this.defaultMaxEntries
    ) {
      throw new Error("Invalid LsTool options.");
    }
  }

  /** 校验输入并在安全解析目录后执行单层列表操作。 */
  async execute(input: LsInput, context: ToolExecutionContext = {}): Promise<ToolResult> {
    const validationError = this.validateInput(input);
    if (validationError) return validationError;
    const scope = createOperationScope(context.signal, this.timeoutMs);

    try {
      if (scope.signal.aborted) return abortFailure(scope.didTimeOut());
      const target = await resolveSearchPath(
        this.workspaceRoot,
        input.path ?? ".",
        new Set(["directory"])
      );
      const result = await this.listDirectory(
        input,
        target.workspaceRoot,
        target.absolutePath,
        target.relativePath,
        scope.signal
      );
      if (scope.signal.aborted) return abortFailure(scope.didTimeOut());
      return result;
    } catch (error) {
      if (scope.signal.aborted) return abortFailure(scope.didTimeOut());
      return mapSearchError(error);
    } finally {
      scope.dispose();
    }
  }

  /**
   * 流式读取目录项，通过 lstat 获取不跟随链接的元数据，隐藏受保护条目，
   * 排序后在条目数和输出字节预算内生成列表结果。
   */
  private async listDirectory(
    input: LsInput,
    workspaceRoot: string,
    directoryPath: string,
    relativeDirectory: string,
    signal: AbortSignal
  ): Promise<ToolResult> {
    const maxEntries = input.max_entries ?? this.defaultMaxEntries;
    const entries: ListedEntry[] = [];
    let protectedEntriesSkipped = 0;
    let inaccessibleEntriesSkipped = 0;
    let hasMoreEntries = false;
    const handle = await fs.opendir(directoryPath);
    try {
      for await (const entry of handle) {
        throwIfAborted(signal);
        if (entry.name === ".git") {
          protectedEntriesSkipped += 1;
          continue;
        }
        if (input.include_hidden !== true && entry.name.startsWith(".")) continue;
        if (entries.length >= maxEntries) {
          hasMoreEntries = true;
          break;
        }

        const absolutePath = path.join(directoryPath, entry.name);
        try {
          const stat = await fs.lstat(absolutePath);
          const kind = stat.isSymbolicLink()
            ? "symlink"
            : stat.isDirectory()
              ? "directory"
              : stat.isFile()
                ? "file"
                : "other";
          entries.push({
            name: entry.name,
            relativePath: path.relative(workspaceRoot, absolutePath),
            kind,
            size: stat.size,
            modifiedAt: stat.mtime.toISOString()
          });
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code === "EACCES" || code === "EPERM" || code === "ENOENT") {
            inaccessibleEntriesSkipped += 1;
            continue;
          }
          throw error;
        }
      }
    } finally {
      await handle.close().catch(() => undefined);
    }

    entries.sort((left, right) => {
      if (left.kind === "directory" && right.kind !== "directory") return -1;
      if (left.kind !== "directory" && right.kind === "directory") return 1;
      return left.name.localeCompare(right.name);
    });

    const output: string[] = [];
    let outputBytes = 0;
    let outputTruncated = false;
    for (const entry of entries) {
      const marker = entry.kind === "directory"
        ? "d"
        : entry.kind === "file"
          ? "f"
          : entry.kind === "symlink"
            ? "l"
            : "o";
      const size = entry.kind === "directory" ? "-" : String(entry.size);
      const suffix = entry.kind === "directory" ? "/" : "";
      const rendered = [
        marker,
        size,
        entry.modifiedAt,
        `${toPosixPath(entry.relativePath)}${suffix}`
      ].join("\t");
      const appended = appendBoundedLine(output, rendered, outputBytes, this.maxOutputBytes);
      if (!appended.appended) {
        outputTruncated = true;
        break;
      }
      outputBytes = appended.bytes;
    }

    return {
      success: true,
      content: output.length > 0 ? output.join("\n") : "Directory is empty.",
      metadata: {
        path: relativeDirectory,
        result_count: output.length,
        discovered_entries: entries.length,
        protected_entries_skipped: protectedEntriesSkipped,
        inaccessible_entries_skipped: inaccessibleEntriesSkipped,
        truncated: hasMoreEntries || outputTruncated
      }
    };
  }

  /** 对 ls 的字段白名单、路径、隐藏文件开关和最大条目数执行运行时校验。 */
  private validateInput(input: LsInput): ToolResult | undefined {
    if (!isPlainObject(input) || !hasOnlyKeys(input, ["path", "include_hidden", "max_entries"])) {
      return failure("INVALID_INPUT", "Input must be an object with supported properties only.");
    }
    if (input.path !== undefined && !validPath(input.path)) {
      return failure("INVALID_INPUT", "path must be a non-empty workspace path.");
    }
    if (input.include_hidden !== undefined && typeof input.include_hidden !== "boolean") {
      return failure("INVALID_INPUT", "include_hidden must be a boolean.");
    }
    if (
      input.max_entries !== undefined
      && (typeof input.max_entries !== "number"
        || !Number.isInteger(input.max_entries)
        || input.max_entries < 1
        || input.max_entries > this.maxEntries)
    ) {
      return failure("INVALID_INPUT", `max_entries must be between 1 and ${this.maxEntries}.`);
    }
    return undefined;
  }
}
