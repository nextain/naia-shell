type Waiter = { write: boolean; grant: () => void };
type State = { readers: number; writer: boolean; queue: Waiter[] };
export class WorkspaceRwLockManager {
 private readonly locks = new Map<string, State>();
 private async run<T>(id: string, write: boolean, fn: () => Promise<T>): Promise<T> {
  let state = this.locks.get(id);
  if (!state) { state = { readers: 0, writer: false, queue: [] }; this.locks.set(id, state); }
  const s = state;
  const drain = () => {
   if (s.writer || !s.queue.length) return;
   if (s.queue[0].write) { if (s.readers) return; s.writer = true; s.queue.shift()!.grant(); return; }
   while (s.queue.length && !s.queue[0].write) { s.readers++; s.queue.shift()!.grant(); }
  };
  await new Promise<void>(resolve => { s.queue.push({ write, grant: resolve }); drain(); });
  try { return await fn(); } finally {
   if (write) s.writer = false; else s.readers--;
   drain();
   if (!s.writer && !s.readers && !s.queue.length) this.locks.delete(id);
  }
 }
 withWorkspaceReadLock<T>(workspaceId: string, fn: () => Promise<T>): Promise<T> { return this.run(workspaceId, false, fn); }
 withWorkspaceWriteLock<T>(workspaceId: string, fn: () => Promise<T>): Promise<T> { return this.run(workspaceId, true, fn); }
}
