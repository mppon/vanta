export interface ToolResult {
  success: boolean;
  content: string;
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
  onResult?: (event: {
    toolName: string;
    durationMs: number;
    success: boolean;
    errorCode?: string;
  }) => void;
}
export abstract class BaseTool<TInput = unknown> {
  abstract readonly definition: ToolDefinition;
  abstract execute(
    input: TInput,
    context?: ToolExecutionContext
  ): Promise<ToolResult>;

}
