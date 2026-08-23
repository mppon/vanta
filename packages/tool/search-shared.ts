import { promises as fs } from "node:fs";
import path from "node:path";
import type { ToolResult } from "./base";

export const MAX_PATH_LENGTH = 1_024;
export const DEFAULT_TIMEOUT_MS = 5_000;
export const DEFAULT_MAX_OUTPUT_BYTES = 128 * 1024;

export type SearchErrorCode =
  | "INVALID_INPUT"
  | "OUTSIDE_WORKSPACE"
  | "PROTECTED_PATH"
  | "PATH_NOT_FOUND"
  | "SYMLINK_NOT_ALLOWED"
  | "NOT_DIRECTORY"
  | "UNSUPPORTED_PATH_TYPE"
  | "PERMISSION_DENIED"
  | "DEPENDENCY_MISSING"
  | "INVALID_PATTERN"
  | "SEARCH_TIMEOUT"
  | "SEARCH_CANCELLED"
  | "SEARCH_FAILED";

export class SearchToolError extends Error {
  constructor(
    readonly code: SearchErrorCode,
    message: string,
    readonly retryable = false
  ) {
    super(message);
    this.name = "SearchToolError";
  }
}

export interface ResolvedSearchPath {
  workspaceRoot: string;
  absolutePath: string;
  relativePath: string;
  kind: "file" | "directory";
}

export interface SearchToolOptions {
  workspaceRoot?: string;
  timeoutMs?: number;
  maxOutputBytes?: number;
}

export function validateCommonOptions(options: Required<SearchToolOptions>): void {
  if (
    !Number.isInteger(options.timeoutMs)
    || options.timeoutMs < 1
    || !Number.isInteger(options.maxOutputBytes)
    || options.maxOutputBytes < 1_024
  ) {
    throw new Error("Invalid search tool options.");
  }
}

export function failure(
  code: SearchErrorCode,
  message: string,
  retryable = false
): ToolResult {
  return {
    success: false,
    content: `${code}: ${message}`,
    error: { code, message, retryable }
  };
}

export function mapSearchError(error: unknown): ToolResult {
  if (error instanceof SearchToolError) {
    return failure(error.code, error.message, error.retryable);
  }
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (code === "ENOENT") {
    return failure("PATH_NOT_FOUND", "The requested path does not exist.");
  }
  if (code === "EACCES" || code === "EPERM") {
    return failure("PERMISSION_DENIED", "Permission to inspect the requested path was denied.");
  }
  return failure("SEARCH_FAILED", "The search operation failed unexpectedly.", true);
}

export function isPlainObject(input: unknown): input is Record<string, unknown> {
  return typeof input === "object" && input !== null && !Array.isArray(input);
}

export function hasOnlyKeys(input: Record<string, unknown>, allowed: readonly string[]): boolean {
  const allowedKeys = new Set(allowed);
  return Object.keys(input).every(key => allowedKeys.has(key));
}

export function validPath(value: unknown): value is string {
  return typeof value === "string"
    && value.length > 0
    && value.length <= MAX_PATH_LENGTH
    && !value.includes("\0");
}

export function isWithinRoot(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative === ""
    || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

export function hasGitMetadataSegment(relativePath: string): boolean {
  return relativePath.split(path.sep).includes(".git");
}

export async function resolveSearchPath(
  configuredRoot: string,
  inputPath: string,
  allowedKinds: ReadonlySet<"file" | "directory">
): Promise<ResolvedSearchPath> {
  const workspaceRoot = await fs.realpath(configuredRoot);
  const requestedPath = path.resolve(workspaceRoot, inputPath);
  if (!isWithinRoot(workspaceRoot, requestedPath)) {
    throw new SearchToolError("OUTSIDE_WORKSPACE", "The requested path is outside the workspace.");
  }

  const requestedRelative = path.relative(workspaceRoot, requestedPath);
  if (hasGitMetadataSegment(requestedRelative)) {
    throw new SearchToolError("PROTECTED_PATH", "Searching Git metadata is blocked.");
  }

  let requestedStat;
  try {
    requestedStat = await fs.lstat(requestedPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new SearchToolError("PATH_NOT_FOUND", "The requested path does not exist.");
    }
    throw error;
  }
  if (requestedStat.isSymbolicLink()) {
    throw new SearchToolError(
      "SYMLINK_NOT_ALLOWED",
      "A symbolic link cannot be used as the search root."
    );
  }

  const absolutePath = await fs.realpath(requestedPath);
  if (!isWithinRoot(workspaceRoot, absolutePath)) {
    throw new SearchToolError(
      "OUTSIDE_WORKSPACE",
      "The requested path resolves outside the workspace."
    );
  }
  if (absolutePath !== requestedPath) {
    throw new SearchToolError(
      "SYMLINK_NOT_ALLOWED",
      "The search root cannot contain symbolic-link path components."
    );
  }
  const relativePath = path.relative(workspaceRoot, absolutePath) || ".";
  if (hasGitMetadataSegment(relativePath)) {
    throw new SearchToolError("PROTECTED_PATH", "Searching Git metadata is blocked.");
  }

  const kind = requestedStat.isFile()
    ? "file"
    : requestedStat.isDirectory()
      ? "directory"
      : undefined;
  if (!kind) {
    throw new SearchToolError(
      "UNSUPPORTED_PATH_TYPE",
      "The requested path is neither a regular file nor a directory."
    );
  }
  if (!allowedKinds.has(kind)) {
    throw new SearchToolError("NOT_DIRECTORY", "The requested path is not a directory.");
  }

  return { workspaceRoot, absolutePath, relativePath, kind };
}

export interface OperationScope {
  signal: AbortSignal;
  didTimeOut: () => boolean;
  dispose: () => void;
}

export function createOperationScope(
  externalSignal: AbortSignal | undefined,
  timeoutMs: number
): OperationScope {
  const controller = new AbortController();
  let timedOut = false;
  const abortFromContext = () => controller.abort(externalSignal?.reason);
  if (externalSignal?.aborted) abortFromContext();
  else externalSignal?.addEventListener("abort", abortFromContext, { once: true });
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  timeout.unref();

  return {
    signal: controller.signal,
    didTimeOut: () => timedOut,
    dispose: () => {
      clearTimeout(timeout);
      externalSignal?.removeEventListener("abort", abortFromContext);
    }
  };
}

export function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new SearchToolError("SEARCH_CANCELLED", "The search operation was cancelled.", true);
  }
}

export function abortFailure(didTimeOut: boolean): ToolResult {
  return didTimeOut
    ? failure("SEARCH_TIMEOUT", "The search operation timed out.", true)
    : failure("SEARCH_CANCELLED", "The search operation was cancelled.", true);
}

export function truncateUtf8(value: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  if (Buffer.byteLength(value, "utf8") <= maxBytes) return value;
  return Buffer.from(value, "utf8")
    .subarray(0, maxBytes)
    .toString("utf8")
    .replace(/\uFFFD$/, "");
}

export function appendBoundedLine(
  lines: string[],
  line: string,
  currentBytes: number,
  maxBytes: number
): { appended: boolean; bytes: number } {
  const separatorBytes = lines.length === 0 ? 0 : 1;
  const lineBytes = Buffer.byteLength(line, "utf8");
  if (currentBytes + separatorBytes + lineBytes > maxBytes) {
    return { appended: false, bytes: currentBytes };
  }
  lines.push(line);
  return { appended: true, bytes: currentBytes + separatorBytes + lineBytes };
}

export function toPosixPath(value: string): string {
  return value.split(path.sep).join("/");
}

export function compileSafeGlob(pattern: string, caseSensitive: boolean): RegExp {
  let expression = "";
  for (let index = 0; index < pattern.length; index += 1) {
    const character = pattern[index];
    if (character === "*") {
      if (pattern[index + 1] === "*") {
        index += 1;
        if (pattern[index + 1] === "/") {
          index += 1;
          expression += "(?:.*/)?";
        } else {
          expression += ".*";
        }
      } else {
        expression += "[^/]*";
      }
    } else if (character === "?") {
      expression += "[^/]";
    } else {
      expression += character.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
    }
  }
  return new RegExp(`^${expression}$`, caseSensitive ? "" : "i");
}
