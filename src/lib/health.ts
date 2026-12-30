import { request } from './api';

export interface HealthCheck {
  status: 'ok' | 'failed' | 'degraded' | 'disabled' | 'skipped' | 'unknown';
  reason?: string;
  last_success_at?: string;
}

export interface InstanceHealth {
  status: 'ok' | 'degraded' | 'unavailable';
  live: boolean;
  ready: boolean;
  checked_at: string;
  checks: Record<string, HealthCheck>;
}

export function getHealth(signal?: AbortSignal): Promise<InstanceHealth> {
  return request('/admin/health', { signal });
}

const reasonLabels: Record<string, string> = {
  starting: 'Application is starting',
  draining: 'Application is shutting down',
  database_unavailable: 'Database is unavailable',
  timeout: 'Check timed out',
  migrations_pending: 'Required migrations are pending',
  unknown_migrations: 'Unknown active migrations',
  migration_check_failed: 'Unable to inspect migration history',
  database_read_only: 'Database is read-only',
  write_check_failed: 'Unable to check database write mode',
  settings_unavailable: 'Runtime settings have not been loaded',
  unsupported: 'Check is unsupported for this database',
  last_run_failed: 'Last scheduled operation failed',
  stale: 'Scheduled operation has not completed recently',
  staging_unavailable: 'Export staging is unavailable',
};

export function healthReason(reason: string): string {
  return reasonLabels[reason] ?? 'Unknown reason';
}
