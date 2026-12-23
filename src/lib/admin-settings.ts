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

export const requestScopes = [
  { key: 'create', label: 'Create rooms' },
  { key: 'join', label: 'Join rooms' },
  { key: 'reviewer', label: 'Reviewer access' },
  { key: 'reviewer_link', label: 'Reviewer links' },
  { key: 'admin_login', label: 'Admin login' },
  { key: 'api_auth', label: 'API authentication' },
  { key: 'telemetry', label: 'Telemetry' },
  { key: 'execution', label: 'Start execution' },
  { key: 'execution_terminal', label: 'Execution completion' },
  { key: 'challenge', label: 'Request verification' },
  { key: 'verify', label: 'Submit verification' },
];

export const settingsSections = [
  {
    key: 'access',
    label: 'Creation and access',
    groups: ['creation', 'reviewer'],
    advanced: [],
  },
  {
    key: 'rooms',
    label: 'Rooms',
    groups: ['room_defaults'],
    advanced: ['room_defaults.sync', 'room_defaults.presence'],
  },
  {
    key: 'execution',
    label: 'Code execution',
    groups: ['code_execution'],
    advanced: [],
  },
  {
    key: 'history',
    label: 'History and analytics',
    groups: ['tracking', 'room_defaults.history'],
    advanced: ['room_defaults.analytics'],
  },
  {
    key: 'protection',
    label: 'Protection',
    groups: ['protection.pow'],
    advanced: ['protection', 'protection.limits'],
  },
];

export function settingsSection(group: string) {
  return settingsSections.find((section) =>
    [...section.groups, ...section.advanced].includes(group),
  )!;
}

export interface SettingIssue {
  field: string;
  message: string;
  hint: string;
}

export function settingIssues(details: unknown): SettingIssue[] {
  if (
    !details ||
    typeof details !== 'object' ||
    !('issues' in details) ||
    !Array.isArray(details.issues)
  )
    return [];
  return details.issues.filter(
    (issue): issue is SettingIssue =>
      issue &&
      typeof issue === 'object' &&
      typeof issue.field === 'string' &&
      typeof issue.message === 'string' &&
      typeof issue.hint === 'string',
  );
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
  {
    key: 'protection.limits',
    label: 'Request budgets',
    fields: requestScopes.flatMap(
      ({ key, label }) =>
        [
          [`${key}.per_minute`, `${label}: requests per minute`],
          [`${key}.burst`, `${label}: burst requests`],
        ] as const,
    ),
  },
  {
    key: 'tracking',
    label: 'Participant context',
    fields: [
      ['context_tracking_enabled', 'Track tab visibility and connection loss'],
    ],
  },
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
      ['refresh_interval', 'History and timeline refresh interval (ms)'],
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
  fields.map(([name, label]) => ({
    group,
    key: group === 'tracking' ? name : `${group}.${name}`,
    label,
  })),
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
