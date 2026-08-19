import { promises as fs } from "fs";
import path from "path";
import { BaseTool, type ToolResult } from "../base";
interface ReadFileInput {
  path: string;
}
export class ReadFileTool extends BaseTool<ReadFileInput> {
  readonly definition = {
    name: "read_file",
    description:
      "读取指定文件的内容",
    input_schema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description:
            "文件路径，例如 src/index.ts"
        }
      },
      required: [
        "path"
      ]
    }
  };

  async execute(input: ReadFileInput): Promise<ToolResult> {
    try {
      const filePath = path.resolve(process.cwd(), input.path);
      const content = await fs.readFile(filePath, "utf-8");
      return {
        success: true,
        content
      };
    } catch (error) {
      return {
        success: false,
        content:
          error instanceof Error
            ? error.message
            : String(error)
      };
    }
  }
}