import type { Db } from './db.ts'
import type { AuditEntry } from './protocol.ts'

export interface Actor { id: string | null; label: string; ip: string }

/** Who did what, never what a note says. `target` is an id or a member's email. */
export function audit(db: Db, workspaceId: string, actor: Actor, action: string, target = ''): void {
  db.run(`INSERT INTO audit (workspace_id, actor_id, actor, action, target, ip, at) VALUES (:workspaceId, :id, :label, :action, :target, :ip, :at)`,
    { workspaceId, id: actor.id, label: actor.label, action, target, ip: actor.ip, at: Date.now() })
}

export function auditLog(db: Db, workspaceId: string, before = Number.MAX_SAFE_INTEGER, limit = 100): AuditEntry[] {
  return db.all<AuditEntry>('SELECT id, actor, action, target, ip, at FROM audit WHERE workspace_id = :workspaceId AND id < :before ORDER BY id DESC LIMIT :limit',
    { workspaceId, before, limit })
}
