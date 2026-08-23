import { promises as fs } from "node:fs";
import path from "node:path";
import { BaseTool, type ToolExecutionContext, type ToolResult } from "../base";
import {
  DEFAULT_MAX_OUTPUT_BYTES,
  DEFAULT_TIMEOUT_MS,
  abortFailure,
  appendBoundedLine,
  compileSafeGlob,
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

interface FindInput {
  pattern: string;
  path?: string;
  match?: "glob" | "substring" | "exact";
  type?: "any" | "file" | "directory" | "symlink";
  case_sensitive?: boolean;
  include_hidden?: boolean;
  include_node_modules?: boolean;
  max_depth?: number;
  max_results?: number;
}

interface FindToolOptions extends SearchToolOptions {
  defaultMaxDepth?: number;
  maxDepth?: number;
  defaultMaxResults?: number;
  maxResults?: number;
  maxScannedEntries?: number;
}

interface PendingDirectory {
  absolutePath: string;
  workspaceRelativePath: string;
  searchRelativePath: string;
  depth: number;
}

const MAX_PATTERN_LENGTH = 256;
const DEFAULT_MAX_DEPTH = 20;
const MAX_DEPTH = 100;
const DEFAULT_MAX_RESULTS = 200;
const MAX_RESULTS = 2_000;
const DEFAULT_MAX_SCANNED_ENTRIES = 20_000;

/** 在不跟随符号链接的前提下递归查找工作区文件系统条目。 */
export class FindTool extends BaseTool<FindInput> {
  private readonly workspaceRoot: string;
  private readonly timeoutMs: number;
  private readonly maxOutputBytes: number;
  private readonly defaultMaxDepth: number;
  private readonly maxDepth: number;
  private readonly defaultMaxResults: number;
  private readonly maxResults: number;
  private readonly maxScannedEntries: number;

  readonly definition = {
    name: "find",
    description:
      "按名称或相对路径查找工作区条目。支持安全 glob、子串、精确匹配和类型过滤；不会跟随符号链接。",
    input_schema: {
      type: "object",
      properties: {
        pattern: { type: "string", minLength: 1, maxLength: MAX_PATTERN_LENGTH },
        path: { type: "string", default: ".", description: "查找起点" },
        match: { type: "string", enum: ["glob", "substring", "exact"], default: "glob" },
        type: {
          type: "string",
          enum: ["any", "file", "directory", "symlink"],
          default: "any"
        },
        case_sensitive: { type: "boolean", default: true },
        include_hidden: { type: "boolean", default: false },
        include_node_modules: { type: "boolean", default: false },
        max_depth: {
          type: "integer",
          minimum: 0,
          maximum: MAX_DEPTH,
          default: DEFAULT_MAX_DEPTH
        },
        max_results: {
          type: "integer",
          minimum: 1,
          maximum: MAX_RESULTS,
          default: DEFAULT_MAX_RESULTS
        }
      },
      required: ["pattern"],
      additionalProperties: false
    }
  };

  /** 初始化遍历深度、扫描条目数、结果数和输出字节数等资源限制。 */
  constructor(options: FindToolOptions = {}) {
    super();
    this.workspaceRoot = path.resolve(options.workspaceRoot ?? process.cwd());
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
    this.defaultMaxDepth = options.defaultMaxDepth ?? DEFAULT_MAX_DEPTH;
    this.maxDepth = options.maxDepth ?? MAX_DEPTH;
    this.defaultMaxResults = options.defaultMaxResults ?? DEFAULT_MAX_RESULTS;
    this.maxResults = options.maxResults ?? MAX_RESULTS;
    this.maxScannedEntries = options.maxScannedEntries ?? DEFAULT_MAX_SCANNED_ENTRIES;
    validateCommonOptions({
      workspaceRoot: this.workspaceRoot,
      timeoutMs: this.timeoutMs,
      maxOutputBytes: this.maxOutputBytes
    });
    if (
      !Number.isInteger(this.defaultMaxDepth)
      || !Number.isInteger(this.maxDepth)
      || this.defaultMaxDepth < 0
      || this.maxDepth < this.defaultMaxDepth
      || !Number.isInteger(this.defaultMaxResults)
      || !Number.isInteger(this.maxResults)
      || this.defaultMaxResults < 1
      || this.maxResults < this.defaultMaxResults
      || !Number.isInteger(this.maxScannedEntries)
      || this.maxScannedEntries < 1
    ) {
      throw new Error("Invalid FindTool options.");
    }
  }

  /** 校验输入、解析安全搜索根目录，并在统一的超时和取消作用域中执行遍历。 */
  async execute(input: FindInput, context: ToolExecutionContext = {}): Promise<ToolResult> {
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
      const result = await this.walk(input, target.workspaceRoot, target.absolutePath, scope.signal);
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
   * 使用迭代式目录遍历执行 glob、子串或精确匹配；跳过受保护及默认忽略目录，
   * 并按深度、扫描量、结果量和输出字节预算及时截断。
   */
  private async walk(
    input: FindInput,
    workspaceRoot: string,
    startPath: string,
    signal: AbortSignal
  ): Promise<ToolResult> {
    const maxDepth = input.max_depth ?? this.defaultMaxDepth;
    const maxResults = input.max_results ?? this.defaultMaxResults;
    const requestedType = input.type ?? "any";
    const caseSensitive = input.case_sensitive ?? true;
    const patternHasPath = input.pattern.includes("/") || input.pattern.includes("\\");
    const normalizedPattern = input.pattern.replaceAll("\\", "/");
    const glob = input.match === undefined || input.match === "glob"
      ? compileSafeGlob(normalizedPattern, caseSensitive)
      : undefined;
    const comparablePattern = caseSensitive ? normalizedPattern : normalizedPattern.toLowerCase();
    const startWorkspaceRelative = path.relative(workspaceRoot, startPath);
    const directories: PendingDirectory[] = [{
      absolutePath: startPath,
      workspaceRelativePath: startWorkspaceRelative,
      searchRelativePath: "",
      depth: 0
    }];
    const output: string[] = [];
    let outputBytes = 0;
    let resultCount = 0;
    let scannedEntries = 0;
    let skippedErrors = 0;
    let truncated = false;

    while (directories.length > 0 && !truncated) {
      throwIfAborted(signal);
      const directory = directories.pop();
      if (!directory) break;
      let handle;
      try {
        handle = await fs.opendir(directory.absolutePath);
        for await (const entry of handle) {
          throwIfAborted(signal);
          if (entry.name === ".git") continue;
          if (input.include_hidden !== true && entry.name.startsWith(".")) continue;
          if (input.include_node_modules !== true && entry.name === "node_modules") continue;

          scannedEntries += 1;
          if (scannedEntries > this.maxScannedEntries) {
            truncated = true;
            break;
          }
          const depth = directory.depth + 1;
          if (depth > maxDepth) continue;
          const absolutePath = path.join(directory.absolutePath, entry.name);
          const searchRelative = directory.searchRelativePath
            ? path.join(directory.searchRelativePath, entry.name)
            : entry.name;
          const workspaceRelative = directory.workspaceRelativePath
            ? path.join(directory.workspaceRelativePath, entry.name)
            : entry.name;
          const kind = entry.isSymbolicLink()
            ? "symlink"
            : entry.isDirectory()
              ? "directory"
              : entry.isFile()
                ? "file"
                : "other";

          if (kind === "directory" && depth < maxDepth) {
            directories.push({
              absolutePath,
              workspaceRelativePath: workspaceRelative,
              searchRelativePath: searchRelative,
              depth
            });
          }
          if (kind === "other" || (requestedType !== "any" && requestedType !== kind)) continue;

          const candidate = patternHasPath ? toPosixPath(searchRelative) : entry.name;
          const comparableCandidate = caseSensitive ? candidate : candidate.toLowerCase();
          const matches = glob
            ? glob.test(candidate)
            : input.match === "exact"
              ? comparableCandidate === comparablePattern
              : comparableCandidate.includes(comparablePattern);
          if (!matches) continue;

          const marker = kind === "directory" ? "d" : kind === "file" ? "f" : "l";
          const suffix = kind === "directory" ? "/" : "";
          const rendered = `${marker}\t${toPosixPath(workspaceRelative)}${suffix}`;
          const appended = appendBoundedLine(output, rendered, outputBytes, this.maxOutputBytes);
          if (!appended.appended) {
            truncated = true;
            break;
          }
          outputBytes = appended.bytes;
          resultCount += 1;
          if (resultCount >= maxResults) {
            truncated = true;
            break;
          }
        }
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "EACCES" || code === "EPERM" || code === "ENOENT") {
          skippedErrors += 1;
        } else {
          throw error;
        }
      } finally {
        await handle?.close().catch(() => undefined);
      }
    }

    output.sort((left, right) => left.localeCompare(right));
    return {
      success: true,
      content: output.length > 0 ? output.join("\n") : "No paths found.",
      metadata: {
        path: startWorkspaceRelative || ".",
        result_count: resultCount,
        scanned_entries: scannedEntries,
        skipped_errors: skippedErrors,
        truncated
      }
    };
  }

  /** 对 find 的字段白名单、匹配模式、过滤类型和所有数值边界进行运行时校验。 */
  private validateInput(input: FindInput): ToolResult | undefined {
    if (!isPlainObject(input) || !hasOnlyKeys(input, [
      "pattern", "path", "match", "type", "case_sensitive", "include_hidden",
      "include_node_modules", "max_depth", "max_results"
    ])) {
      return failure("INVALID_INPUT", "Input must be an object with supported properties only.");
    }
    if (
      typeof input.pattern !== "string"
      || input.pattern.length === 0
      || input.pattern.length > MAX_PATTERN_LENGTH
      || input.pattern.includes("\0")
    ) {
      return failure("INVALID_INPUT", "pattern must be a non-empty path pattern.");
    }
    if (input.path !== undefined && !validPath(input.path)) {
      return failure("INVALID_INPUT", "path must be a non-empty workspace path.");
    }
    if (input.match !== undefined && !["glob", "substring", "exact"].includes(input.match)) {
      return failure("INVALID_INPUT", "match must be glob, substring, or exact.");
    }
    if (input.type !== undefined && !["any", "file", "directory", "symlink"].includes(input.type)) {
      return failure("INVALID_INPUT", "type must be any, file, directory, or symlink.");
    }
    for (const key of ["case_sensitive", "include_hidden", "include_node_modules"] as const) {
      if (input[key] !== undefined && typeof input[key] !== "boolean") {
        return failure("INVALID_INPUT", `${key} must be a boolean.`);
      }
    }
    if (
      input.max_depth !== undefined
      && (!Number.isInteger(input.max_depth) || input.max_depth < 0 || input.max_depth > this.maxDepth)
    ) {
      return failure("INVALID_INPUT", `max_depth must be between 0 and ${this.maxDepth}.`);
    }
    if (
      input.max_results !== undefined
      && (!Number.isInteger(input.max_results)
        || input.max_results < 1
        || input.max_results > this.maxResults)
    ) {
      return failure("INVALID_INPUT", `max_results must be between 1 and ${this.maxResults}.`);
    }
    return undefined;
  }
}
