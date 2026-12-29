import { z } from "zod";

export interface ToolResult { text: string; isError?: boolean }
export interface Tool { name: string; description: string; input: z.ZodType }

export const ok = (text: string): ToolResult => ({ text });
/** The caller reads this and can do it right. It is not a failure of the app. */
export class Refused extends Error {}

export function describe(tools: Tool[]) {
  return tools.map((t) => {
    const { $schema: _, ...schema } = z.toJSONSchema(t.input, { target: "draft-7", io: "input" }) as Record<string, unknown>;
    return { name: t.name, description: t.description, inputSchema: schema };
  });
}

export async function callTool(tools: Tool[], name: string, args: unknown, call: (t: Tool, args: any) => Promise<ToolResult>): Promise<ToolResult> {
  const tool = tools.find((t) => t.name === name);
  if (!tool) return { text: `There is no tool called ${name}.`, isError: true };
  const parsed = tool.input.safeParse(args);
  if (!parsed.success) return { text: `Wrong arguments: ${z.prettifyError(parsed.error)}`, isError: true };
  try { return await call(tool, parsed.data); }
  catch (e) {
    if (!(e instanceof Refused)) console.error(`[tool ${name}]`, e);
    return { text: e instanceof Error ? e.message : String(e), isError: true };
  }
}
