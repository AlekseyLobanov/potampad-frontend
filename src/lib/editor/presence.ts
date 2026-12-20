export interface PresenceRange {
  anchor: number;
  head: number;
}

export interface Presence {
  selections: PresenceRange[];
  primary: number;
}

export interface PresenceUpdate extends Presence {
  client_id: string;
  presence_seq: number;
  revision: number;
}

export interface PresenceEntry {
  participant_id: string;
  display_name: string;
  client: PresenceUpdate;
}
