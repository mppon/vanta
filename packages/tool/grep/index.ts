import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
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
  toPosixPath,
  truncateUtf8,
  validPath,
  validateCommonOptions,
  type SearchToolOptions
} from "../search-shared";

interface GrepInput {
  pattern: string;
  path?: string;
  literal?: boolean;
  case_sensitive?: boolean;
  include_hidden?: boolean;
  include_ignored?: boolean;
  include?: string[];
  exclude?: string[];
  max_results?: number;
}

interface GrepToolOptions extends SearchToolOptions {
  rgPath?: string;
  maxFileBytes?: number;
  defaultMaxResults?: number;
  maxResults?: number;
}

interface RipgrepMatch {
  type?: string;
  data?: {
    path?: { text?: string };
    lines?: { text?: string };
    line_number?: number;
    submatches?: Array<{ start?: number }>;
  };
}

const MAX_PATTERN_LENGTH = 4_096;
const MAX_GLOB_LENGTH = 256;
const MAX_GLOBS = 32;
const DEFAULT_MAX_RESULTS = 100;
const MAX_RESULTS = 1_000;
const DEFAULT_MAX_FILE_BYTES = 2 * 1024 * 1024;
const PREVIEW_BYTES = 1_024;

/** 使用 ripgrep 在工作区内执行受约束的内容搜索。 */
export class GrepTool extends BaseTool<GrepInput> {
  private readonly workspaceRoot: string;
  private readonly timeoutMs: number;
  private readonly maxOutputBytes: number;
  private readonly rgPath: string;
  private readonly maxFileBytes: number;
  private readonly defaultMaxResults: number;
  private readonly maxResults: number;

  readonly definition = {
    name: "grep",
    description:
      "在工作区文本文件中搜索内容。默认使用 ripgrep 正则语法并遵循忽略文件；支持固定字符串、glob、大小写和结果上限。",
    input_schema: {
      type: "object",
      properties: {
        pattern: {
          type: "string",
          minLength: 1,
          maxLength: MAX_PATTERN_LENGTH,
          description: "搜索表达式；默认按 ripgrep 正则解析"
        },
        path: { type: "string", default: ".", description: "搜索起点，默认工作区根目录" },
        literal: { type: "boolean", default: false, description: "将 pattern 视为固定字符串" },
        case_sensitive: { type: "boolean", default: true },
        include_hidden: { type: "boolean", default: false },
        include_ignored: { type: "boolean", default: false },
        include: {
          type: "array",
          maxItems: MAX_GLOBS,
          items: { type: "string", minLength: 1, maxLength: MAX_GLOB_LENGTH },
          description: "只搜索匹配这些 glob 的路径"
        },
        exclude: {
          type: "array",
          maxItems: MAX_GLOBS,
          items: { type: "string", minLength: 1, maxLength: MAX_GLOB_LENGTH },
          description: "排除匹配这些 glob 的路径"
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

  /** 初始化工作区路径、ripgrep 可执行文件位置以及各项资源上限。 */
  constructor(options: GrepToolOptions = {}) {
    super();
    this.workspaceRoot = path.resolve(options.workspaceRoot ?? process.cwd());
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
    this.rgPath = options.rgPath ?? "rg";
    this.maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
    this.defaultMaxResults = options.defaultMaxResults ?? DEFAULT_MAX_RESULTS;
    this.maxResults = options.maxResults ?? MAX_RESULTS;
    validateCommonOptions({
      workspaceRoot: this.workspaceRoot,
      timeoutMs: this.timeoutMs,
      maxOutputBytes: this.maxOutputBytes
    });
    if (
      this.rgPath.length === 0
      || !Number.isInteger(this.maxFileBytes)
      || this.maxFileBytes < 1
      || !Number.isInteger(this.defaultMaxResults)
      || !Number.isInteger(this.maxResults)
      || this.defaultMaxResults < 1
      || this.maxResults < this.defaultMaxResults
    ) {
      throw new Error("Invalid GrepTool options.");
    }
  }

  /** 校验输入、建立取消与超时作用域，并在安全解析搜索起点后执行搜索。 */
  async execute(input: GrepInput, context: ToolExecutionContext = {}): Promise<ToolResult> {
    const validationError = this.validateInput(input);
    if (validationError) return validationError;

    const scope = createOperationScope(context.signal, this.timeoutMs);
    try {
      if (scope.signal.aborted) return abortFailure(scope.didTimeOut());
      const target = await resolveSearchPath(
        this.workspaceRoot,
        input.path ?? ".",
        new Set(["file", "directory"])
      );
      if (scope.signal.aborted) return abortFailure(scope.didTimeOut());
      return await this.runRipgrep(input, target.workspaceRoot, target.relativePath, scope);
    } catch (error) {
      if (scope.signal.aborted) return abortFailure(scope.didTimeOut());
      return mapSearchError(error);
    } finally {
      scope.dispose();
    }
  }

  /**
   * 通过参数数组启动 ripgrep、解析 JSON 事件流，并在结果数或输出字节达到上限时
   * 终止子进程，最终返回稳定的匹配行和统计信息。
   */
  private async runRipgrep(
    input: GrepInput,
    workspaceRoot: string,
    relativeTarget: string,
    scope: ReturnType<typeof createOperationScope>
  ): Promise<ToolResult> {
    const maxResults = input.max_results ?? this.defaultMaxResults;
    const args = [
      "--json",
      "--color", "never",
      "--line-number",
      "--column",
      "--max-filesize", String(this.maxFileBytes),
      input.case_sensitive === false ? "--ignore-case" : "--case-sensitive"
    ];
    if (input.literal === true) args.push("--fixed-strings");
    if (input.include_hidden === true) args.push("--hidden");
    if (input.include_ignored === true) args.push("--no-ignore");
    args.push("--glob", "!**/.git/**");
    for (const glob of input.include ?? []) args.push("--glob", glob);
    for (const glob of input.exclude ?? []) args.push("--glob", `!${glob}`);
    args.push("--", input.pattern, relativeTarget);

    const child = spawn(this.rgPath, args, {
      cwd: workspaceRoot,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"]
    });
    const output: string[] = [];
    let outputBytes = 0;
    let matchCount = 0;
    let scannedFiles = 0;
    let truncated = false;
    let stderr = "";
    let spawnError: NodeJS.ErrnoException | undefined;

    /** 标记结果被截断并停止仍在运行的 ripgrep 子进程。 */
    const stopForLimit = () => {
      truncated = true;
      child.kill("SIGTERM");
    };
    const reader = createInterface({ input: child.stdout, crlfDelay: Infinity });
    reader.on("line", line => {
      if (truncated) return;
      let event: RipgrepMatch;
      try {
        event = JSON.parse(line) as RipgrepMatch;
      } catch {
        return;
      }
      if (event.type === "begin") {
        scannedFiles += 1;
        return;
      }
      if (event.type !== "match") return;
      const eventPath = event.data?.path?.text;
      const lineNumber = event.data?.line_number;
      const lineText = event.data?.lines?.text;
      if (eventPath === undefined || lineNumber === undefined || lineText === undefined) return;
      const column = (event.data?.submatches?.[0]?.start ?? 0) + 1;
      const relativePath = toPosixPath(path.relative(workspaceRoot, path.resolve(workspaceRoot, eventPath)));
      const preview = truncateUtf8(lineText.replace(/[\r\n]+$/, ""), PREVIEW_BYTES);
      const rendered = `${relativePath}:${lineNumber}:${column}: ${preview}`;
      const appended = appendBoundedLine(output, rendered, outputBytes, this.maxOutputBytes);
      if (!appended.appended) {
        stopForLimit();
        return;
      }
      outputBytes = appended.bytes;
      matchCount += 1;
      if (matchCount >= maxResults) stopForLimit();
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", chunk => {
      if (stderr.length < 8_192) stderr += String(chunk).slice(0, 8_192 - stderr.length);
    });
    /** 将工具取消信号传递给 ripgrep 子进程。 */
    const cancelChild = () => child.kill("SIGTERM");
    scope.signal.addEventListener("abort", cancelChild, { once: true });

    const exitCode = await new Promise<number | null>(resolve => {
      child.once("error", error => {
        spawnError = error;
      });
      child.once("close", code => resolve(code));
    });
    scope.signal.removeEventListener("abort", cancelChild);
    reader.close();

    if (scope.signal.aborted) return abortFailure(scope.didTimeOut());
    if (spawnError) {
      if (spawnError.code === "ENOENT") {
        return failure(
          "DEPENDENCY_MISSING",
          "The grep tool requires the ripgrep (rg) executable."
        );
      }
      return failure("SEARCH_FAILED", "The grep process could not be started.", true);
    }
    if (!truncated && exitCode !== 0 && exitCode !== 1) {
      const invalidPattern = exitCode === 2
        && /regex|pattern|glob|parse error|unclosed|invalid/i.test(stderr);
      return invalidPattern
        ? failure("INVALID_PATTERN", "The grep pattern or glob is invalid.")
        : failure("SEARCH_FAILED", "The grep process failed.", true);
    }

    return {
      success: true,
      content: output.length > 0 ? output.join("\n") : "No matches found.",
      metadata: {
        path: relativeTarget,
        result_count: matchCount,
        scanned_files: scannedFiles,
        truncated,
        engine: "ripgrep"
      }
    };
  }

  /** 对 grep 的运行时输入执行白名单字段、类型、长度和数量上限校验。 */
  private validateInput(input: GrepInput): ToolResult | undefined {
    if (!isPlainObject(input) || !hasOnlyKeys(input, [
      "pattern", "path", "literal", "case_sensitive", "include_hidden", "include_ignored",
      "include", "exclude", "max_results"
    ])) {
      return failure("INVALID_INPUT", "Input must be an object with supported properties only.");
    }
    if (
      typeof input.pattern !== "string"
      || input.pattern.length === 0
      || input.pattern.length > MAX_PATTERN_LENGTH
      || input.pattern.includes("\0")
    ) {
      return failure("INVALID_INPUT", "pattern must be a non-empty search expression.");
    }
    if (input.path !== undefined && !validPath(input.path)) {
      return failure("INVALID_INPUT", "path must be a non-empty workspace path.");
    }
    for (const key of ["literal", "case_sensitive", "include_hidden", "include_ignored"] as const) {
      if (input[key] !== undefined && typeof input[key] !== "boolean") {
        return failure("INVALID_INPUT", `${key} must be a boolean.`);
      }
    }
    for (const key of ["include", "exclude"] as const) {
      const globs = input[key];
      if (globs !== undefined && (
        !Array.isArray(globs)
        || globs.length > MAX_GLOBS
        || globs.some(glob => typeof glob !== "string"
          || glob.length === 0
          || glob.length > MAX_GLOB_LENGTH
          || glob.includes("\0"))
      )) {
        return failure("INVALID_INPUT", `${key} must contain at most ${MAX_GLOBS} valid globs.`);
      }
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
