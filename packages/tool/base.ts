export interface ToolResult {
  success: boolean;
  content: string;
}
export interface ToolDefinition {
  name: string;
  description: string;
  input_schema: any;
}
export abstract class BaseTool<TInput = unknown> {
  abstract readonly definition: ToolDefinition;
  abstract execute(
    input: TInput
  ): Promise<ToolResult>;

}