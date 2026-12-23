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
  readonly runtimeKey?: RuntimeKey;
  readonly preparation: EntryPreparation;
  open(secret?: string, displayName?: string): Promise<Session | undefined>;
  join(name: string): Promise<Session>;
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
  async function negotiate() {
    if (!negotiated)
      negotiated = (async () => {
        const capabilities = await getCapabilities(signal);
        hasRuntimeCatalog = Object.prototype.hasOwnProperty.call(
          capabilities,
          'runtime_profiles',
        );
        if (capabilities.supported_protocol_versions?.includes(3)) {
          const value = await getAvailability(alias, signal);
          alive();
          availability = value;
          protocolVersion = value.protocol_version === 3 ? 3 : 2;
          if (value.runtime)
            runtimeKey = {
              language: value.runtime.language,
              digest: value.runtime.manifest_digest,
              generation,
            };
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
      return joinRoom(alias, name, protocolVersion, signal);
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
      // M4 will remove this guard when package/profile preparation is supported.
      if (
        runtime.language === 'python' &&
        runtime.profile_id !== 'python-base'
      ) {
        preparation = { status: 'failed' };
        publish();
        return Promise.resolve();
      }
      if (pending) return pending;
      preparation = { status: 'loading' };
      publish();
      pending = pool
        .preload(runtimeKey, runtime.preload_policy, (progress) => {
          if (!disposed) {
            preparation = { status: 'loading', progress };
            publish();
          }
        })
        .then(
          (observationSignal) => {
            if (!disposed) {
              preparation = {
                status: observationSignal.aborted ? 'failed' : 'ready',
              };
              publish();
            }
          },
          () => {
            if (!disposed) {
              preparation = { status: 'failed' };
              publish();
            }
          },
        )
        .finally(() => {
          pending = undefined;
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
