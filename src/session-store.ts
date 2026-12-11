import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

export type Citation = { label: string; detail: string };
export type Message = { role: 'user' | 'assistant'; text: string; citations?: Citation[] };
export type Handoff = 'none' | 'offered' | 'accepted' | 'declined';
export type Decision = 'accept' | 'decline';

export type Session = {
  id: string;
  scenarioId: string;
  messages: Message[];
  handoff: Handoff;
  optedOut: boolean;
};

export type TurnAnswer = { answer: string; citations: Citation[]; offerHandoff: boolean };

type SessionRow = { id: string; scenario_id: string; handoff: Handoff; opted_out: number };
type MessageRow = { role: Message['role']; text: string; citations: string | null };

export class SessionStore {
  private readonly db: DatabaseSync;

  constructor(filename: string) {
    this.db = new DatabaseSync(filename);
    this.db.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        token TEXT NOT NULL UNIQUE,
        scenario_id TEXT NOT NULL,
        handoff TEXT NOT NULL DEFAULT 'none' CHECK (handoff IN ('none', 'offered', 'accepted', 'declined')),
        opted_out INTEGER NOT NULL DEFAULT 0 CHECK (opted_out IN (0, 1))
      );
      CREATE TABLE IF NOT EXISTS messages (
        seq INTEGER PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
        text TEXT NOT NULL,
        citations TEXT CHECK (citations IS NULL OR json_valid(citations))
      );
      CREATE INDEX IF NOT EXISTS messages_session_seq ON messages(session_id, seq);
    `);
  }

  close(): void {
    this.db.close();
  }

  create(scenarioId: string): { session: Session; token: string } {
    const id = randomUUID();
    const token = randomUUID();
    this.db.prepare('INSERT INTO sessions(id, token, scenario_id) VALUES (?, ?, ?)').run(id, token, scenarioId);
    return { session: { id, scenarioId, messages: [], handoff: 'none', optedOut: false }, token };
  }

  getByToken(token: string): Session | null {
    const row = this.db.prepare('SELECT id FROM sessions WHERE token = ?').get(token) as { id: string } | undefined;
    return row ? this.get(row.id) : null;
  }

  private get(id: string): Session | null {
    const row = this.db.prepare('SELECT id, scenario_id, handoff, opted_out FROM sessions WHERE id = ?')
      .get(id) as SessionRow | undefined;
    if (!row) return null;
    const messages = this.db.prepare('SELECT role, text, citations FROM messages WHERE session_id = ? ORDER BY seq')
      .all(id) as MessageRow[];
    return {
      id: row.id,
      scenarioId: row.scenario_id,
      messages: messages.map(({ role, text, citations }) => ({
        role,
        text,
        ...(citations ? { citations: JSON.parse(citations) as Citation[] } : {}),
      })),
      handoff: row.handoff,
      optedOut: Boolean(row.opted_out),
    };
  }

  appendTurn(id: string, message: string, answer: TurnAnswer): Session | null {
    return this.write(() => {
      if (!this.db.prepare('SELECT 1 FROM sessions WHERE id = ?').get(id)) return null;
      const append = this.db.prepare('INSERT INTO messages(session_id, role, text, citations) VALUES (?, ?, ?, ?)');
      append.run(id, 'user', message, null);
      append.run(id, 'assistant', answer.answer, answer.citations.length ? JSON.stringify(answer.citations) : null);
      if (answer.offerHandoff) {
        this.db.prepare(`UPDATE sessions SET handoff = 'offered'
          WHERE id = ? AND handoff = 'none' AND opted_out = 0`).run(id);
      }
      return this.get(id);
    });
  }

  decideHandoff(id: string, decision: Decision): Session | 'not_offered' | null {
    return this.write(() => {
      const session = this.get(id);
      if (!session) return null;
      const next = decision === 'accept' ? 'accepted' : 'declined';
      if (session.handoff === next) return session;
      if (session.handoff !== 'offered' || session.optedOut) return 'not_offered';
      this.db.prepare('UPDATE sessions SET handoff = ? WHERE id = ?').run(next, id);
      return { ...session, handoff: next };
    });
  }

  optOut(id: string): Session | null {
    return this.write(() => {
      this.db.prepare(`UPDATE sessions SET opted_out = 1,
        handoff = CASE WHEN handoff = 'offered' THEN 'declined' ELSE handoff END
        WHERE id = ?`).run(id);
      return this.get(id);
    });
  }

  private write<T>(run: () => T): T {
    // Take the write lock before reading a transition's current state.
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = run();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
}
