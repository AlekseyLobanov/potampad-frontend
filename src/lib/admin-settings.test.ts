import { describe, expect, it } from 'vitest';
import type { Settings } from './admin';
import {
  invalidSettingNumber,
  preloadModes,
  readPreload,
  pendingSetting,
  reconcileDraft,
  savedSettings,
} from './admin-settings';

const publicCreation = 'creation.public_creation_enabled';
const interval = 'room_defaults.sync.batch_interval';
const languages = 'room_defaults.allowed_languages';

const settings: Settings = {
  version: 3,
  values: {
    [publicCreation]: false,
    [interval]: 250,
    [languages]: ['python', 'go'],
  },
  base_values: {
    [publicCreation]: true,
    [interval]: 250,
    [languages]: ['python', 'go'],
  },
  sources: {
    [publicCreation]: 'admin',
    [interval]: 'admin',
    [languages]: 'toml',
  },
  base_sources: {
    [publicCreation]: 'default',
    [interval]: 'toml',
    [languages]: 'toml',
  },
};

describe('admin settings', () => {
  it('distinguishes differences from overrides with the same value', () => {
    expect(savedSettings(settings).map(({ key }) => key)).toEqual([
      publicCreation,
    ]);
    expect(savedSettings(settings, true).map(({ key }) => key)).toEqual([
      publicCreation,
      interval,
    ]);
  });

  it('drops reverted edits and keeps a reset even when the persisted override equals the base value', () => {
    expect(pendingSetting(settings, publicCreation, false)).toBeUndefined();
    expect(
      pendingSetting(settings, languages, ['python', 'go']),
    ).toBeUndefined();
    expect(pendingSetting(settings, languages, null)).toBeUndefined();
    expect(pendingSetting(settings, interval, null)).toBeNull();
  });

  it('retains pending edits when reloading after a conflict and drops edits already applied', () => {
    const refreshed: Settings = {
      ...settings,
      version: 4,
      values: { ...settings.values, [publicCreation]: true },
      sources: {
        ...settings.sources,
        [publicCreation]: 'default',
        [interval]: 'toml',
      },
    };
    expect(
      reconcileDraft(refreshed, {
        [publicCreation]: true,
        [interval]: null,
        [languages]: ['python'],
      }),
    ).toEqual({ [languages]: ['python'] });
  });
});

describe('preload-policy', () => {
  it.each([
    ['lazy', 'Lazy'],
    ['parallel', 'After entry'],
    ['before_join', 'On name screen'],
  ] as const)('reads %s with its exact label and retries=0', (mode, label) => {
    const current: Settings = {
      ...settings,
      values: {
        'code_execution.preload_mode': mode,
        'code_execution.preload_timeout': 120000,
        'code_execution.preload_retries': 0,
      },
    };
    expect(readPreload(current)).toEqual({
      preload_mode: mode,
      preload_timeout_ms: 120000,
      preload_retries: 0,
    });
    expect(preloadModes.find((item) => item.value === mode)?.label).toBe(label);
  });
  it('resets preload overrides with null without replacing zero retries', () => {
    const key = 'code_execution.preload_retries';
    const current: Settings = {
      ...settings,
      values: { [key]: 0 },
      base_values: { [key]: 2 },
      sources: { [key]: 'admin' },
      base_sources: { [key]: 'toml' },
    };
    expect(pendingSetting(current, key, null)).toBeNull();
    expect(reconcileDraft(current, { [key]: null })).toEqual({ [key]: null });
    expect(savedSettings(current).map(({ key }) => key)).toEqual([key]);
  });
});

it('accepts fractional request rates while keeping burst and time fields integral', () => {
  expect(invalidSettingNumber('protection.limits.create.per_minute', 0.5)).toBe(
    false,
  );
  expect(invalidSettingNumber('protection.limits.create.per_minute', 2.5)).toBe(
    false,
  );
  expect(
    invalidSettingNumber('protection.limits.create.per_minute', Infinity),
  ).toBe(true);
  expect(invalidSettingNumber('protection.limits.create.burst', 2.5)).toBe(
    true,
  );
  expect(invalidSettingNumber('protection.pow.ttl', 2.5)).toBe(true);
});

it('places every setting in one of five sections and keeps request budgets together', async () => {
  const { settingFields, settingsSections, settingsSection, settingIssues } =
    await import('./admin-settings');
  expect(settingsSections).toHaveLength(5);
  for (const field of settingFields)
    expect(settingsSection(field.group)).toBeDefined();
  const rate = settingFields.find(
    (field) => field.key === 'protection.limits.admin_login.burst',
  )!;
  expect(rate.group).toBe('protection.limits');
  expect(settingsSection(rate.group).advanced).toContain(rate.group);
  expect(
    settingFields.some((field) => field.key === 'context_tracking_enabled'),
  ).toBe(true);
  expect(
    settingIssues({
      issues: [
        { field: 'x', message: 'Problem', hint: 'Fix it' },
        { field: 1 },
      ],
    }),
  ).toEqual([{ field: 'x', message: 'Problem', hint: 'Fix it' }]);
  expect(settingIssues(null)).toEqual([]);
});
