import type { PreloadPolicy } from './execution/model';
import type { Overrides, Settings, SettingValue } from './admin';

type SettingsGroup = {
  key: string;
  label: string;
  fields: readonly (readonly [string, string])[];
};

export const preloadModes = [
  { value: 'lazy', label: 'Lazy' },
  { value: 'parallel', label: 'After entry' },
  { value: 'before_join', label: 'On name screen' },
] as const;

export function readPreload(settings: Settings): PreloadPolicy {
  const mode = settings.values['code_execution.preload_mode'];
  const timeout = settings.values['code_execution.preload_timeout'];
  const retries = settings.values['code_execution.preload_retries'];
  if (
    (mode !== 'lazy' && mode !== 'parallel' && mode !== 'before_join') ||
    typeof timeout !== 'number' ||
    typeof retries !== 'number'
  )
    throw new TypeError('Invalid preload settings');
  return {
    preload_mode: mode,
    preload_timeout_ms: timeout,
    preload_retries: retries,
  };
}

export const settingsGroups = [
  {
    key: 'protection',
    label: 'Server protection',
    fields: [
      ['tracker_capacity', 'Tracked identities / issued verifications'],
      ['coarse_multiplier', 'Early IP budget multiplier'],
      ['idle_ttl', 'Idle identity retention (ms)'],
    ],
  },
  {
    key: 'protection.pow',
    label: 'Verification',
    fields: [
      ['create_enabled', 'Require verification to create rooms'],
      ['export_enabled', 'Require verification to export history'],
      ['create_cost', 'Creation work factor'],
      ['export_cost', 'Export work factor'],
      ['ttl', 'Verification lifetime (ms)'],
      ['max_concurrent', 'Concurrent server verifications'],
    ],
  },
  ...(
    [
      'create',
      'join',
      'reviewer',
      'reviewer_link',
      'admin_login',
      'api_auth',
      'telemetry',
      'execution',
      'execution_terminal',
      'challenge',
      'verify',
    ] as const
  ).map((scope) => ({
    key: `protection.limits.${scope}`,
    label: `Request budget: ${scope.replace(/_/g, ' ')}`,
    fields: [
      ['per_minute', 'Requests per minute'],
      ['burst', 'Burst requests'],
    ] as const,
  })),
  {
    key: 'code_execution',
    label: 'Code execution',
    fields: [
      ['preload_mode', 'Environment preparation'],
      ['preload_timeout', 'Preparation timeout (ms)'],
      ['preload_retries', 'Automatic retries'],
    ],
  },
  {
    key: 'creation',
    label: 'Room creation',
    fields: [['public_creation_enabled', 'Public room creation']],
  },
  {
    key: 'reviewer',
    label: 'Reviewer access',
    fields: [['secret_length', 'Reviewer secret length']],
  },
  {
    key: 'room_defaults',
    label: 'General',
    fields: [
      ['policy_id', 'Policy ID'],
      ['default_language', 'Default language'],
      ['allowed_languages', 'Allowed languages'],
      ['ttl', 'Room retention (ms)'],
      ['max_document_bytes', 'Document limit (bytes)'],
      ['max_participants', 'Participant limit'],
      ['max_selections_per_client', 'Selections per client'],
    ],
  },
  {
    key: 'room_defaults.sync',
    label: 'Synchronization',
    fields: [
      ['batch_interval', 'Edit push interval (ms)'],
      ['max_batch_updates', 'Updates per push'],
      ['max_batch_bytes', 'Push limit (bytes)'],
      ['pending_warning', 'Pending warning (ms)'],
    ],
  },
  {
    key: 'room_defaults.history',
    label: 'History',
    fields: [
      ['snapshot_every_revisions', 'Snapshot interval (revisions)'],
      ['group_pause', 'History group pause X (ms)'],
      ['group_max_age', 'History group maximum Y (ms)'],
    ],
  },
  {
    key: 'room_defaults.presence',
    label: 'Presence',
    fields: [
      ['update_interval', 'Presence update interval (ms)'],
      ['heartbeat_interval', 'Presence heartbeat (ms)'],
      ['ttl', 'Presence lifetime (ms)'],
      ['cursor_idle_timeout', 'Hide inactive cursors after (ms)'],
    ],
  },
  {
    key: 'room_defaults.analytics',
    label: 'Analytics',
    fields: [
      ['version', 'Analytics version'],
      ['large_addition_chars', 'Large addition (characters)'],
      ['large_paste_chars', 'Large paste (characters)'],
      ['rapid_input_chars', 'Rapid input (characters)'],
      ['rapid_input_window', 'Rapid input window (ms)'],
      ['large_deletion_ratio', 'Large deletion ratio'],
      ['inactivity', 'Inactivity window (ms)'],
      ['edits_bucket_seconds', 'Edits bucket (seconds)'],
      ['timeline_minor_tick_seconds', 'Minor timeline tick (seconds)'],
      ['timeline_major_tick_seconds', 'Major timeline tick (seconds)'],
    ],
  },
] satisfies SettingsGroup[];

export const settingFields = settingsGroups.flatMap(({ key: group, fields }) =>
  fields.map(([name, label]) => ({ group, key: `${group}.${name}`, label })),
);

export function sameSetting(left: SettingValue, right: SettingValue): boolean {
  return Array.isArray(left) && Array.isArray(right)
    ? left.length === right.length &&
        left.every((value, i) => value === right[i])
    : left === right;
}

export function pendingSetting(
  settings: Settings,
  key: string,
  value: SettingValue | null,
): SettingValue | null | undefined {
  if (value === null)
    return settings.sources[key] === 'admin' ? null : undefined;
  return sameSetting(settings.values[key], value) ? undefined : value;
}

export function reconcileDraft(
  settings: Settings,
  draft: Overrides,
): Overrides {
  const pending: Overrides = {};
  for (const [key, value] of Object.entries(draft)) {
    const change = pendingSetting(settings, key, value);
    if (change !== undefined) pending[key] = change;
  }
  return pending;
}

export function savedSettings(settings: Settings, includeEqual = false) {
  return settingFields.filter(
    ({ key }) =>
      settings.sources[key] === 'admin' &&
      (includeEqual ||
        !sameSetting(settings.values[key], settings.base_values[key])),
  );
}

export function invalidSettingNumber(
  key: string,
  value: SettingValue | null,
): boolean {
  return (
    typeof value === 'number' &&
    (!Number.isFinite(value) ||
      (!key.endsWith('_ratio') &&
        !key.endsWith('.per_minute') &&
        !Number.isSafeInteger(value)))
  );
}
