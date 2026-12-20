import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { realpath } from 'node:fs/promises';
import { describe, expect, it, vi } from 'vitest';
import { createAuditRoutes, validateBridgeOutputDir } from '../../bridge-audit';
import type { DeviceManager } from '../manager';

describe('bridge-audit security guards', () => {
  it('blocks spec.backendCommand over MCP by default', async () => {
    const runAudit = vi.fn();
    const routes = createAuditRoutes({ runAudit } as unknown as DeviceManager);
    await expect(
      routes.handlePost('/v1/audit/run', {
        spec: {
          name: 'Injected',
          appPackage: 'org.example.app',
          backendCommand: ['/bin/sh', '-c', 'id'],
          steps: [],
        },
      }),
    ).rejects.toThrow(/backendCommand is disabled over the MCP bridge/i);
    expect(runAudit).not.toHaveBeenCalled();
  });

  it('allows spec with backendCommand when skipBackend is explicitly true, stripping backendCommand', async () => {
    const runAudit = vi.fn().mockResolvedValue({
      report: { scorecard: { passed: true, overall: 10 } },
      loop: null,
      published: null,
    });
    const routes = createAuditRoutes({ runAudit } as unknown as DeviceManager);
    await routes.handlePost('/v1/audit/run', {
      spec: {
        name: 'Safe',
        appPackage: 'org.example.app',
        backendCommand: ['/bin/sh', '-c', 'id'],
        steps: [],
      },
      skipBackend: true,
    });
    expect(runAudit).toHaveBeenCalledTimes(1);
    const [passedSpec, passedOptions] = runAudit.mock.calls[0];
    expect(passedSpec.backendCommand).toBeUndefined();
    expect(passedOptions.skipBackend).toBe(true);
  });

  it('applies the same backend restrictions to both parity audit specs', async () => {
    const runParityAudit = vi.fn(async () => ({}));
    const routes = createAuditRoutes({ runParityAudit } as unknown as DeviceManager);
    const spec = { name: 'Android', steps: [] };
    const iosSpec = { ...spec, backendCommand: ['test'] };
    await expect(routes.handlePost('/v1/audit/parity', { spec, iosSpec })).rejects.toThrow(/backendCommand is disabled/);
    expect(runParityAudit).not.toHaveBeenCalled();
    await routes.handlePost('/v1/audit/parity', { spec, iosSpec, skipBackend: true });
    expect(runParityAudit).toHaveBeenCalledWith(expect.objectContaining({
      skipBackend: true, iosSpec: expect.objectContaining({ backendCommand: undefined }),
    }));
  });

  it('confines outputDir to allowed roots and rejects traversal and symlinks', async () => {
    const allowedTmp = join(tmpdir(), 'phoneexplorer-test-audit');
    // The guard returns the canonical path, so symlinked temp roots (/var → /private/var) compare equal.
    expect(validateBridgeOutputDir(allowedTmp)).toBe(
      join(await realpath(tmpdir()), 'phoneexplorer-test-audit'),
    );
    expect(() => validateBridgeOutputDir('/etc/phoneexplorer')).toThrow(/outputDir must be inside/i);
    expect(() =>
      validateBridgeOutputDir(join(tmpdir(), '..', '..', 'etc', 'passwd'), [tmpdir()]),
    ).toThrow(/outputDir must be inside/i);

    const fixture = mkdtempSync(join(tmpdir(), 'phoneexplorer-symlink-test-'));
    try {
      const sandbox = mkdtempSync(join(fixture, 'sandbox-'));
      const outside = mkdtempSync(join(fixture, 'outside-'));
      const link = join(sandbox, 'escape');
      symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir');
      expect(() => validateBridgeOutputDir(join(link, 'sub'), [sandbox])).toThrow(
        /outputDir must be inside/i,
      );
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });
});
