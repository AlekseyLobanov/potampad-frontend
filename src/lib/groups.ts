import { randomBrowserUUID } from './browser-profile';
import { request } from './api';
import type {
  ClassroomPage,
  ManagedRoom,
  ManagedRoomInput,
  ManagedRoomSort,
} from './classroom';

export interface CreationPolicy {
  languages: string[];
  defaultLanguage: string;
  maxParticipants: number;
  maxDocumentBytes: number;
}
/** In-memory action state owned by the current administration page session. */
export type WindowBoundaryMode = 'keep' | 'set' | 'clear';
export interface GroupActionState {
  action:
    | 'close'
    | 'extend'
    | 'extend_both'
    | 'window'
    | 'deadline'
    | 'execution_enable'
    | 'execution_disable'
    | 'admission_enable'
    | 'admission_disable';
  minutes: string;
  begin: string;
  end: string;
  beginMode: WindowBoundaryMode;
  endMode: WindowBoundaryMode;
  busy: boolean;
  error: string;
  operationId?: string;
  operation?: import('./group-management').Operation;
  cursor?: string;
  pages: import('./group-management').Operation['items'];
  attempt?: CreationAttempt<
    import('./group-management').GroupAction,
    { operation_id: string }
  >;
}
export function newGroupActionState(): GroupActionState {
  return {
    action: 'close',
    minutes: '',
    begin: '',
    end: '',
    beginMode: 'keep',
    endMode: 'keep',
    busy: false,
    error: '',
    pages: [],
  };
}
export interface RoomDraft {
  title: string;
  notes: string;
  begin: string;
  end: string;
  minutes: string;
  maxUsers: string;
  language: string;
  content: string;
  runtime: string;
  prelude: string;
  postlude: string;
}

export function utcInput(value: string): string | null {
  if (!value) return null;
  const match =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?(Z|[+-]\d{2}:\d{2})?$/.exec(
      value,
    );
  if (!match)
    throw new Error('Enter a date and time, optionally with a UTC offset.');
  const [, y, m, d, h, n, s = '0', , offset] = match;
  const calendar = new Date(Date.UTC(+y, +m - 1, +d));
  if (
    calendar.getUTCFullYear() !== +y ||
    calendar.getUTCMonth() !== +m - 1 ||
    calendar.getUTCDate() !== +d ||
    +h > 23 ||
    +n > 59 ||
    +s > 59 ||
    (offset &&
      offset !== 'Z' &&
      (+offset.slice(1, 3) > 23 || +offset.slice(4) > 59))
  )
    throw new Error('Enter a valid calendar date and time.');
  const result = new Date(value);
  if (!Number.isFinite(result.getTime()))
    throw new Error('Enter a valid date and time.');
  // Reject nonexistent local clock times during a daylight-saving transition.
  if (!offset && (result.getHours() !== +h || result.getMinutes() !== +n))
    throw new Error('This local time does not exist.');
  const iso = result.toISOString();
  const tail = match[7]?.slice(3) ?? '';
  return tail ? iso.replace('Z', `${tail}Z`) : iso;
}
export function localDateInput(iso: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return '';
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}
export function relativeTime(iso: string, now: number): string {
  const minutes = (Date.parse(iso) - now) / 60000;
  const formatter = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
  if (Math.abs(minutes) < 60)
    return formatter.format(Math.round(minutes), 'minute');
  if (Math.abs(minutes) < 1440)
    return formatter.format(Math.round(minutes / 60), 'hour');
  return formatter.format(Math.round(minutes / 1440), 'day');
}
function text(value: string, label: string, bytes: number) {
  if (
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]|\0/.test(
      value,
    ) ||
    new TextEncoder().encode(value).length > bytes
  )
    throw new Error(
      `${label} contains invalid text or exceeds ${bytes} UTF-8 bytes.`,
    );
}
export function metadataInput(title: string, notes: string) {
  text(title, 'Title', 800);
  text(notes, 'Notes', 16384);
  if (Array.from(title).length > 200)
    throw new Error('Title must contain at most 200 characters.');
  return { title, notes };
}
export function profileChoices(value: {
  runtime_profiles?: unknown;
}): string[] {
  if (!Array.isArray(value.runtime_profiles)) return [];
  return [
    ...new Set(
      value.runtime_profiles
        .filter(
          (p) =>
            p &&
            p.language === 'python' &&
            ['python-base', 'python-numpy', 'python-ml'].includes(p.profile_id),
        )
        .map((p) => p.profile_id as string),
    ),
  ].sort();
}
export function utcBefore(begin: string, end: string): boolean {
  const order = (value: string) =>
    value.replace(
      /\.(\d+)Z$/,
      (_, fraction: string) => `.${fraction.padEnd(6, '0')}Z`,
    );
  return order(begin) < order(end);
}
export function roomInput(
  draft: RoomDraft,
  policy: CreationPolicy,
  profiles: string[] = [],
): ManagedRoomInput {
  const metadata = metadataInput(draft.title, draft.notes);
  const begin = utcInput(draft.begin),
    end = utcInput(draft.end);
  if (begin && end && !utcBefore(begin, end))
    throw new Error('The end must be after the beginning.');
  const limit = draft.minutes === '' ? null : Number(draft.minutes) * 60000;
  if (
    limit !== null &&
    (!Number.isSafeInteger(limit) || limit <= 0 || limit > 31536000000)
  )
    throw new Error('Duration must be positive and at most one year.');
  const seats = draft.maxUsers === '' ? null : Number(draft.maxUsers);
  if (
    seats !== null &&
    (!Number.isSafeInteger(seats) ||
      seats < 1 ||
      seats > policy.maxParticipants)
  )
    throw new Error(`Seats must be between 1 and ${policy.maxParticipants}.`);
  const content = draft.content.replace(/\r\n?/g, '\n');
  text(content, 'Task', policy.maxDocumentBytes);
  text(draft.prelude, 'Prelude', 65536);
  text(draft.postlude, 'Postlude', 65536);
  if (draft.runtime && !profiles.includes(draft.runtime))
    throw new Error('Choose an available Python profile.');
  const language =
    draft.runtime || draft.prelude || draft.postlude
      ? 'python'
      : draft.language;
  if (!policy.languages.includes(language))
    throw new Error('Choose a permitted language.');
  return {
    ...metadata,
    ...(begin ? { begin_at: begin } : {}),
    ...(end ? { end_at: end } : {}),
    ...(limit !== null ? { time_limit_ms: limit } : {}),
    ...(seats !== null ? { max_users: seats } : {}),
    ...(language !== policy.defaultLanguage ||
    draft.runtime ||
    draft.prelude ||
    draft.postlude
      ? { language }
      : {}),
    ...(content ? { content } : {}),
    ...(draft.runtime ? { runtime: draft.runtime } : {}),
    ...(draft.prelude ? { prelude: draft.prelude } : {}),
    ...(draft.postlude ? { postlude: draft.postlude } : {}),
  };
}

/** A retry uses the exact key and body; editing deliberately starts a new request. */
export class CreationAttempt<I, O> {
  private body = '';
  private key = '';
  constructor(
    private operation: (
      input: I,
      key: string,
      signal: AbortSignal,
    ) => Promise<O>,
    private signal = new AbortController().signal,
  ) {}
  reset() {
    this.body = '';
    this.key = '';
  }
  submit(input: I) {
    const body = JSON.stringify(input);
    if (body !== this.body || !this.key) {
      this.body = body;
      this.key = randomBrowserUUID();
    }
    return this.operation(JSON.parse(this.body) as I, this.key, this.signal);
  }
}
export class ManagementPages<T extends { id: string }> {
  page: ClassroomPage<T> = { items: [], next_cursor: null };
  private query = '';
  private authoritative = new Map<string, T>();
  private lifetime = new AbortController();
  private busy = false;
  constructor(
    private read: (
      query: string,
      cursor: string | undefined,
      signal: AbortSignal,
    ) => Promise<ClassroomPage<T>>,
  ) {}
  private latest(item: T): T {
    const known = this.authoritative.get(item.id);
    if (!known) return item;
    const incomingVersion = (item as { version?: number }).version;
    const knownVersion = (known as { version?: number }).version;
    if (
      typeof incomingVersion === 'number' &&
      typeof knownVersion === 'number' &&
      incomingVersion > knownVersion
    ) {
      this.authoritative.set(item.id, item);
      return item;
    }
    return known;
  }
  /** Keep exact-resource metadata in the cache used by pending/future pages. */
  reconcile(item: T) {
    if (this.lifetime.signal.aborted) return;
    const value = this.latest(item);
    this.authoritative.set(item.id, value);
    this.page = {
      ...this.page,
      items: this.page.items.map((row) => (row.id === item.id ? value : row)),
    };
    return value;
  }
  async load(query: string, more = false) {
    if (
      this.busy ||
      this.lifetime.signal.aborted ||
      (more && !this.page.next_cursor)
    )
      return;
    this.busy = true;
    try {
      const response = await this.read(
        more ? this.query : query,
        more ? (this.page.next_cursor ?? undefined) : undefined,
        this.lifetime.signal,
      );
      if (this.lifetime.signal.aborted) return;
      this.query = more ? this.query : query;
      this.page = {
        items: [
          ...new Map(
            [...(more ? this.page.items : []), ...response.items].map((x) => [
              x.id,
              this.latest(x),
            ]),
          ).values(),
        ],
        next_cursor: response.next_cursor,
      };
    } finally {
      this.busy = false;
    }
  }
  dispose() {
    this.lifetime.abort();
    this.authoritative.clear();
  }
}
export function managedRooms(
  query: string,
  cursor: string | undefined,
  signal: AbortSignal,
  group?: string,
  sort?: ManagedRoomSort,
): Promise<ClassroomPage<ManagedRoom>> {
  const params = new URLSearchParams({
    limit: '50',
    ...(query ? { alias: query } : {}),
    ...(cursor ? { cursor } : {}),
    ...sort,
  });
  return request(
    `/manage/${group ? `groups/${encodeURIComponent(group)}/rooms` : 'rooms'}?${params}`,
    { signal },
  );
}
export function managedGroups(cursor: string | undefined, signal: AbortSignal) {
  return request<ClassroomPage<import('./classroom').ClassroomGroup>>(
    `/manage/groups?${new URLSearchParams({ limit: '50', ...(cursor ? { cursor } : {}) })}`,
    { signal },
  );
}
export function closeManagedRoom(
  id: string,
  signal: AbortSignal,
): Promise<void> {
  return request(`/manage/rooms/${encodeURIComponent(id)}/close`, {
    method: 'POST',
    signal,
  });
}
export class ReviewerAddress {
  value = '';
  private disposed = false;
  private generation = 0;
  begin() {
    this.clear();
    return this.generation;
  }
  show(value: string, generation: number) {
    if (!this.disposed && generation === this.generation) this.value = value;
  }
  clear() {
    this.generation++;
    this.value = '';
  }
  dispose() {
    this.clear();
    this.disposed = true;
  }
}
