import type { Bootstrap, Rights, RoomPolicy, Session } from './contracts';

// Keep participant state an explicit public projection. Server authorization
// remains responsible for ensuring private data never crosses the wire.
function pick<T, K extends keyof T>(source: T, keys: readonly K[]): Pick<T, K> {
  return Object.fromEntries(
    keys
      .filter((key) => Object.prototype.hasOwnProperty.call(source, key))
      .map((key) => [key, source[key]]),
  ) as Pick<T, K>;
}

function publicRights(rights: Rights): Rights {
  return pick(rights, [
    'can_edit',
    'can_review',
    'can_close',
    'can_issue_reviewer_link',
  ]);
}

export function publicSession(session: Session): Session {
  return {
    ...pick(session, ['participant_id', 'role', 'display_name', 'expires_at']),
    rights: publicRights(session.rights),
  };
}

function publicPolicy(settings: RoomPolicy): RoomPolicy {
  const policy: RoomPolicy = {
    ...pick(settings, [
      'settings_schema_version',
      'settings_revision',
      'policy_id',
      'protocol_version',
      'changes_format',
      'default_language',
      'allowed_languages',
    ]),
    sync: pick(settings.sync, [
      'batch_interval_ms',
      'max_batch_updates',
      'max_batch_bytes',
      'pending_warning_ms',
    ]),
    limits: pick(settings.limits, [
      'max_document_bytes',
      'max_participants',
      'max_selections_per_client',
    ]),
    presence: pick(settings.presence, [
      'update_interval_ms',
      'heartbeat_interval_ms',
      'ttl_ms',
      'cursor_idle_timeout_ms',
    ]),
  };
  if (settings.history)
    policy.history = pick(settings.history, [
      'snapshot_every_revisions',
      'group_pause_ms',
      'group_max_age_ms',
    ]);
  if (settings.analytics)
    policy.analytics = pick(settings.analytics, [
      'edits_bucket_seconds',
      'timeline_minor_tick_seconds',
      'timeline_major_tick_seconds',
      'version',
      'large_addition_chars',
      'large_paste_chars',
      'rapid_input_chars',
      'rapid_input_window_ms',
      'large_deletion_ratio',
      'inactivity_ms',
    ]);
  if (settings.code_execution)
    policy.code_execution = pick(settings.code_execution, [
      'preload_mode',
      'preload_timeout_ms',
      'preload_retries',
      'enabled_by_default',
      'reviewer_can_toggle',
      'allowed_languages',
      'execution_timeout_ms',
      'runtime_load_timeout_ms',
      'max_output_bytes',
      'min_run_interval_ms',
      'max_concurrent_runs',
    ]);
  return policy;
}

export function publicBootstrap(bootstrap: Bootstrap): Bootstrap {
  const result: Bootstrap = {
    ...pick(bootstrap, [
      'client_id',
      'initial_revision',
      'initial_event_seq',
      'report_context',
      'sync_metrics_enabled',
    ]),
    room: pick(bootstrap.room, [
      'id',
      'alias',
      'status',
      'created_at',
      'admission_locked',
    ]),
    document: pick(bootstrap.document, [
      'text',
      'language',
      'revision',
      'event_seq',
    ]),
    settings: publicPolicy(bootstrap.settings),
    rights: publicRights(bootstrap.rights),
  };
  if (bootstrap.execution) {
    result.execution = {
      ...pick(bootstrap.execution, ['enabled', 'show_active']),
      active_run: bootstrap.execution.active_run
        ? pick(bootstrap.execution.active_run, [
            'run_id',
            'participant_id',
            'author_display_name',
            'client_id',
            'revision',
            'language',
            'deadline',
          ])
        : null,
    };
  }
  return result;
}
