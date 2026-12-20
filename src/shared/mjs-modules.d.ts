declare module '*.mjs' {
  export interface McpToolManifest {
    name: string;
    description: string;
    inputSchema: {
      type: string;
      properties?: Record<string, { type?: string; description?: string }>;
      required?: string[];
      additionalProperties?: boolean;
    };
    annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
  }
  export const auditTools: McpToolManifest[];
  export const automationTools: McpToolManifest[];
}
