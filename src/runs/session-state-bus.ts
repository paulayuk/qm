import type { EventBus } from "../util/event-bus.ts";

import type { ReplyNotice } from "../notifications/reply-notifications.ts";
import type { SessionStore } from "../sessions/session-store.ts";

type SessionState = "working" | "awaiting_approval" | "idle" | "metadata" | "ui" | "notify";

export type UiSignal =
  | { kind: "canvas" }
  | { kind: "ui-state"; key: string }
  | { kind: "observe"; callId: string; selector?: string; css?: boolean; screenshot?: boolean; preview?: boolean }
  | { kind: "desktop"; callId: string; stop?: boolean; list?: boolean; claude?: boolean };

export interface SessionStateEvent {
  tenantId?: string;
  threadRef: string;
  sessionId?: string;
  participants?: string[];
  participantsShed?: boolean;
  state: SessionState;
  ui?: UiSignal;
  notice?: ReplyNotice;
  at: number;
}

export type SessionStateBus = EventBus<SessionStateEvent>;

export async function announceMetadata(
  deps: { sessions: Pick<SessionStore, "participantsOf">; sessionStateBus: SessionStateBus },
  session: { id: string; threadRef: string },
  left: readonly string[] = [],
): Promise<void> {
  deps.sessionStateBus.emit({
    threadRef: session.threadRef,
    sessionId: session.id,
    participants: [...(await deps.sessions.participantsOf(session.id)), ...left],
    state: "metadata",
    at: Date.now(),
  });
}
