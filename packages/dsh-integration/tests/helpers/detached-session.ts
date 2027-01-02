import { Context } from '@deepseek-ai/cordis';
import { checkSessionLog, type SessionEvent, type SessionHeader, type SessionId } from '@deepseek-ai/dsh-session';
import { ArraySessionData } from '@deepseek-ai/dsh-session-data';
import PersistedSessionData from '@deepseek-ai/dsh-session-data-persisted';
import { Session } from '@deepseek-ai/dsh-session-store';

/** Replay a test log without acquiring an on-disk writer. */
export function detachedSession(id: SessionId, events: SessionEvent[] = [], header?: SessionHeader) {
  const data = new ArraySessionData(checkSessionLog(id, header, events, undefined, 'snapshot'), new PersistedSessionData(new Context()));
  return Session.fromData(data, {mode: 'create'});
}
