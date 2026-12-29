import { ApiError, getCapabilities } from './api';
import { getAvailability } from './classroom';
import type { Availability, RoomProtocol, Session } from './contracts';
import type { PreparationProgress, RuntimeKey } from './execution/model';
import { RuntimePool } from './execution/runtime';
import {
  currentRoomSession,
  enterRoom,
  joinRoom,
  takeReviewerFragment,
} from './session';

export interface EntryPreparation {
  status: 'idle' | 'loading' | 'ready' | 'failed';
  progress?: PreparationProgress;
}
export interface EntryState {
  readonly generation: number;
  readonly hasRuntimeCatalog: boolean;
  readonly pool: RuntimePool;
  readonly protocolVersion: RoomProtocol;
  readonly availability?: Availability;
  readonly availabilityReceivedAt: number;
  readonly runtimeKey?: RuntimeKey;
  readonly preparation: EntryPreparation;
  open(secret?: string, displayName?: string): Promise<Session | undefined>;
  join(name: string): Promise<Session>;
  refreshAvailability(): Promise<void>;
  preload(): Promise<void>;
  subscribe(changed: () => void): () => void;
  dispose(): void;
}
let nextGeneration = 0;

/** One route lifetime owns both admission and optional public preparation. */
export function createEntry(
  alias: string,
  signal: AbortSignal,
  pool = new RuntimePool(),
): EntryState {
  const generation = ++nextGeneration;
  const listeners = new Set<() => void>();
  let protocolVersion: RoomProtocol = 2;
  let hasRuntimeCatalog = false;
  let availability: Availability | undefined;
  let availabilityReceivedAt = 0;
  let availabilityRequest: Promise<void> | undefined;
  let runtimeKey: RuntimeKey | undefined;
  let preparation: EntryPreparation = { status: 'idle' };
  let negotiated: Promise<void> | undefined;
  let pending: Promise<void> | undefined;
  let disposed = signal.aborted;
  const publish = () => {
    if (!disposed) for (const changed of listeners) changed();
  };
  function alive() {
    signal.throwIfAborted();
    if (disposed) throw new DOMException('Entry disposed', 'AbortError');
  }
  function refreshAvailability(): Promise<void> {
    if (!availabilityRequest) {
      availabilityRequest = (async () => {
        const value = await getAvailability(alias, signal);
        alive();
        availabilityReceivedAt = performance.now();
        availability = value;
        protocolVersion = value.protocol_version === 3 ? 3 : 2;
        const runtime = value.runtime;
        if (
          runtimeKey?.language !== runtime?.language ||
          runtimeKey?.digest !== runtime?.manifest_digest
        ) {
          pool.dispose();
          pending = undefined;
          preparation = { status: 'idle' };
          runtimeKey = runtime
            ? {
                language: runtime.language,
                digest: runtime.manifest_digest,
                generation,
              }
            : undefined;
        }
        publish();
      })().finally(() => (availabilityRequest = undefined));
    }
    return availabilityRequest;
  }
  async function negotiate() {
    if (!negotiated)
      negotiated = (async () => {
        const capabilities = await getCapabilities(signal);
        hasRuntimeCatalog = Object.prototype.hasOwnProperty.call(
          capabilities,
          'runtime_profiles',
        );
        if (capabilities.supported_protocol_versions?.includes(3)) {
          await refreshAvailability();
        }
        alive();
        publish();
      })().catch((error) => {
        negotiated = undefined;
        throw error;
      });
    await negotiated;
  }
  const state: EntryState = {
    pool,
    get hasRuntimeCatalog() {
      return hasRuntimeCatalog;
    },
    get generation() {
      return generation;
    },
    get protocolVersion() {
      return protocolVersion;
    },
    get availability() {
      return availability;
    },
    get availabilityReceivedAt() {
      return availabilityReceivedAt;
    },
    refreshAvailability,
    get runtimeKey() {
      return runtimeKey;
    },
    get preparation() {
      return preparation;
    },
    async open(secret, displayName) {
      // Strip reviewer credentials before even the capability request.
      const fragment = takeReviewerFragment(alias);
      const reviewer = secret ?? fragment;
      await negotiate();
      alive();
      if (reviewer !== undefined)
        return enterRoom(
          alias,
          { secret: reviewer, displayName, protocolVersion },
          signal,
        );
      return currentRoomSession(alias, signal);
    },
    async join(name) {
      alive();
      if (!name.trim())
        throw new ApiError(
          400,
          'display_name_required',
          'Enter a display name.',
        );
      await negotiate();
      alive();
      // A room may be rescheduled after its opening was observed. Confirm an
      // explicit join against its current availability; unbounded rooms keep
      // their existing entry path.
      if (availability?.opens_at && availability.state !== 'scheduled')
        await refreshAvailability();
      alive();
      if (availability?.state === 'scheduled')
        throw new ApiError(
          409,
          'window_not_started',
          'This room has not opened yet.',
        );
      if (availability?.state === 'closed')
        throw new ApiError(410, 'room_closed', 'This room has ended.');
      try {
        return await joinRoom(alias, name, protocolVersion, signal);
      } catch (error) {
        if (error instanceof ApiError && error.code === 'window_not_started')
          await refreshAvailability().catch(() => undefined);
        throw error;
      }
    },
    preload() {
      const runtime = availability?.runtime;
      if (
        disposed ||
        !runtime ||
        !runtimeKey ||
        availability?.state === 'closed' ||
        runtime.preload_policy.preload_mode !== 'before_join'
      )
        return Promise.resolve();
      if (pending) return pending;
      preparation = { status: 'loading' };
      publish();
      const key = runtimeKey;
      pending = pool
        .preload(key, runtime.preload_policy, (progress) => {
          if (!disposed && runtimeKey === key) {
            preparation = { status: 'loading', progress };
            publish();
          }
        })
        .then(
          (observationSignal) => {
            if (!disposed && runtimeKey === key) {
              preparation = {
                status: observationSignal.aborted ? 'failed' : 'ready',
              };
              publish();
            }
          },
          () => {
            if (!disposed && runtimeKey === key) {
              preparation = { status: 'failed' };
              publish();
            }
          },
        )
        .finally(() => {
          if (runtimeKey === key) pending = undefined;
        });
      return pending;
    },
    subscribe(changed) {
      listeners.add(changed);
      return () => listeners.delete(changed);
    },
    dispose() {
      disposed = true;
      pool.dispose();
      listeners.clear();
    },
  };
  signal.addEventListener('abort', () => state.dispose(), { once: true });
  return state;
}
