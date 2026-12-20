import { describe, expect, it } from 'vitest';
import { auditTools } from '../../../../mcp/audit-tools.mjs';
import { automationTools } from '../../../../mcp/automation-tools.mjs';

const tools = [...auditTools, ...automationTools];

describe('MCP tool manifests', () => {
  it('have unique, snake_case names', () => {
    const names = tools.map((tool) => tool.name);
    expect(names.length).toBeGreaterThanOrEqual(15);
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) expect(name).toMatch(/^phone_[a-z][a-z0-9_]*$/);
  });

  it('describe every tool with an object schema and no stray required fields', () => {
    for (const tool of tools) {
      expect(tool.description.trim().length, tool.name).toBeGreaterThan(10);
      expect(tool.inputSchema.type, tool.name).toBe('object');
      const properties = tool.inputSchema.properties ?? {};
      for (const required of tool.inputSchema.required ?? []) {
        expect(properties[required], `${tool.name}.required.${required}`).toBeDefined();
      }
    }
  });

  it('marks mutating tools as actions and read tools as read-only', () => {
    const byName = new Map(tools.map((tool) => [tool.name, tool]));
    expect(byName.get('phone_cdp_targets')?.annotations).toMatchObject({ readOnlyHint: true });
    expect(byName.get('phone_ui_ground')?.annotations).toMatchObject({ readOnlyHint: false });
    expect(byName.get('phone_audit_run')?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
  });

  it('documents the MCP audit hardening on phone_audit_run', () => {
    const run = tools.find((tool) => tool.name === 'phone_audit_run');
    expect(run?.inputSchema.properties?.spec?.description).toMatch(/backendCommand is disabled/i);
    expect(run?.inputSchema.properties?.outputDir?.description).toMatch(/temp or the PhoneExplorer Artefacts folder/i);
  });
});
