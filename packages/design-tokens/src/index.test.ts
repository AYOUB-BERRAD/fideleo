import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { colors, designTokens, dimensions, elevation, radii, spacing, typography } from './index';

describe('@fideleo/design-tokens public API', () => {
  it('exports complete semantic roles and bounded scales', () => {
    expect(Object.keys(colors)).toEqual(
      expect.arrayContaining([
        'background',
        'surface',
        'surfaceElevated',
        'textPrimary',
        'textSecondary',
        'textDisabled',
        'border',
        'borderStrong',
        'focus',
        'interactive',
        'interactiveHover',
        'interactivePressed',
        'success',
        'warning',
        'danger',
        'information',
      ]),
    );
    expect(Object.values(spacing)).toEqual([...Object.values(spacing)].sort((a, b) => a - b));
    expect(Object.values(radii).every((value) => value >= 0)).toBe(true);
    expect(dimensions.touchTarget).toBeGreaterThanOrEqual(44);
    expect(typography.role.body.lineHeight).toBeGreaterThan(typography.role.body.fontSize);
    expect(elevation.raised.web).not.toBe('none');
    expect(designTokens.colors).toBe(colors);
  });

  it('remains a framework-free package', async () => {
    const packageJson = JSON.parse(
      await readFile(path.resolve('packages/design-tokens/package.json'), 'utf8'),
    ) as { dependencies?: Record<string, string> };
    expect(packageJson.dependencies).toBeUndefined();
  });
});
