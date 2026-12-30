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

// Keep the report inside the viewport without extending the dashboard's scroll area.
export function healthDetailsPosition(
  anchor: Pick<DOMRect, 'top' | 'bottom' | 'right'>,
  viewportWidth: number,
  viewportHeight: number,
): string | undefined {
  const edge = 12;
  if (
    viewportWidth <= edge * 2 ||
    viewportHeight <= edge * 2 ||
    anchor.bottom <= 0 ||
    anchor.top >= viewportHeight
  )
    return undefined;
  const width = Math.min(390, viewportWidth - edge * 2);
  const desiredHeight = Math.min(500, viewportHeight - edge * 2);
  const below = viewportHeight - anchor.bottom - edge;
  const above = anchor.top - edge;
  const downward = below >= desiredHeight || below >= above;
  const maxHeight = Math.min(desiredHeight, downward ? below : above);
  if (maxHeight <= 0) return undefined;
  const left = Math.max(
    edge,
    Math.min(anchor.right - width, viewportWidth - edge - width),
  );
  const vertical = downward
    ? `top:${anchor.bottom}px`
    : `bottom:${viewportHeight - anchor.top}px`;
  return `${vertical};left:${left}px;width:${width}px;max-height:${maxHeight}px`;
}
