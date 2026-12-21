import { describe, expect, it } from 'vitest';
import type { Settings } from './admin';
import {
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
