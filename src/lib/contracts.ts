import type {
  ExecutionBootstrap,
  ExecutionPolicy,
  PreloadPolicy,
  PublicPreload,
} from './execution/model';

export interface AliasRules {
  allow_custom: boolean;
  wordlist_id: string;
  word_count: number;
  min_length: number;
  max_length: number;
}

export interface RoomPolicy {
  code_execution?: ExecutionPolicy & Partial<PreloadPolicy>;
  settings_schema_version: number;
  settings_revision: number;
  policy_id: string;
  protocol_version: number;
  changes_format: string;
  default_language: string;
  allowed_languages: string[];
  sync: {
    batch_interval_ms: number;
    max_batch_updates: number;
    max_batch_bytes: number;
    pending_warning_ms: number;
  };
  limits: {
    max_document_bytes: number;
    max_participants: number;
    max_selections_per_client: number;
  };
  presence: {
    update_interval_ms: number;
    heartbeat_interval_ms: number;
    ttl_ms: number;
    cursor_idle_timeout_ms: number;
  };
  history?: {
    refresh_interval_ms: number;
    snapshot_every_revisions: number;
    group_pause_ms: number;
    group_max_age_ms: number;
  };
  analytics?: {
    edits_bucket_seconds?: number;
    timeline_minor_tick_seconds?: number;
    timeline_major_tick_seconds?: number;
    version: string;
    large_addition_chars: number;
    large_paste_chars: number;
    rapid_input_chars: number;
    rapid_input_window_ms: number;
    large_deletion_ratio: number;
    inactivity_ms: number;
  };
}

export type RoomProtocol = 2 | 3;
export type ClassroomState = 'scheduled' | 'waiting' | 'running' | 'closed';

export interface Availability {
  protocol_version: 1 | 2 | 3;
  state: ClassroomState;
  server_now: string;
  opens_at: string | null;
  runtime: PublicPreload | null;
}

export interface ExamState {
  protocol_version: 3;
  state: ClassroomState;
  server_now: string;
  opens_at: string | null;
  end_at: string | null;
  first_join_at: string | null;
  deadline_at: string | null;
  closed_at: string | null;
  close_reason: string | null;
  version: number;
}

export interface ReviewerExamState extends ExamState {
  admission_locked: boolean;
  max_users: number | null;
  active_seats: number;
}

export interface Capabilities {
  supported_protocol_versions?: number[];
  classroom_available?: boolean;
  stage: string;
  protocol_version: number;
  room_operations_available: boolean;
  public_creation_enabled: boolean;
  alias: AliasRules;
  suggested_room_alias?: string;
  languages: string[];
}

export interface Rights {
  can_edit: boolean;
  can_review: boolean;
  can_close: boolean;
  can_issue_reviewer_link: boolean;
}

export interface Session {
  participant_id: string;
  role: 'participant' | 'reviewer' | 'delegated_reviewer';
  display_name: string;
  expires_at: string;
  rights: Rights;
}

export interface RoomInfo {
  admission_locked?: boolean;
  id: string;
  alias: string;
  status: 'open' | 'closed';
  created_at: string;
}

export interface RoomSession {
  room: RoomInfo;
  session: Session;
}

export interface CreatedRoom extends RoomSession {
  room_url: string;
  reviewer_url: string;
  reviewer_secret: string;
}

export interface RoomDocument {
  text: string;
  language: string;
  revision: number;
  event_seq: number;
}

export interface Bootstrap {
  exam_state?: ExamState;
  report_context?: boolean;
  execution?: ExecutionBootstrap;
  sync_metrics_enabled?: boolean;
  client_id: string;
  initial_revision: number;
  initial_event_seq: number;
  room: RoomInfo;
  document: RoomDocument;
  settings: RoomPolicy;
  rights: Rights;
}
