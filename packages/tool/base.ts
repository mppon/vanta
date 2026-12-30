export interface ToolImage {
  data: string;
  mimeType: string;
}

export interface ToolResult {
  success: boolean;
  content: string;
  images?: ToolImage[];
  error?: {
    code: string;
    message: string;
    retryable: boolean;
  };
  metadata?: Record<string, unknown>;
}
export interface ToolDefinition {
  name: string;
  description: string;
  input_schema: any;
}
export interface ToolExecutionContext {
  signal?: AbortSignal;
}
export abstract class BaseTool<TInput = unknown> {
  abstract readonly displayName: string;
  // 标记工具能否与其他调用并行执行，默认按有副作用处理
  readonly canRunInParallel: boolean = false;
  abstract readonly definition: ToolDefinition;
  abstract execute(
    input: TInput,
    context?: ToolExecutionContext
  ): Promise<ToolResult>;

}
