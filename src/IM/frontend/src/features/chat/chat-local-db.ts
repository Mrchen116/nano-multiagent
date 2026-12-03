import { desktopScopedKey } from '../../desktop/desktop-context';

/** Open the origin-scoped chat database without replacing in-flight legacy send attempts.
 *
 * Returns:
 *   A caller-owned connection. Account IDs remain part of every store key; IndexedDB's
 *   origin boundary supplies service isolation on Web, while Desktop scopes by `imOrigin`.
 */
export function openChatDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(desktopScopedKey('im-message-attempts'), 3);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('attempts')) {
        const attempts = db.createObjectStore('attempts', {keyPath: ['userId', 'conversationId', 'key']});
        attempts.createIndex('conversation', ['userId', 'conversationId']);
        attempts.createIndex('user', 'userId');
      }
      if (!db.objectStoreNames.contains('watermarks')) {
        const watermarks = db.createObjectStore('watermarks', {keyPath: ['userId', 'conversationId']});
        watermarks.createIndex('user', 'userId');
      }
      if (!db.objectStoreNames.contains('chat_snapshots')) {
        const snapshots = db.createObjectStore('chat_snapshots', {keyPath: ['userId', 'kind']});
        snapshots.createIndex('user', 'userId');
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
