import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/** Local SQLite file. The minutes table is what cannot be downloaded later: live side split and book lean. */
export class Store {
  constructor(file) {
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS minutes (
        market TEXT, t INTEGER, source TEXT, o REAL, h REAL, l REAL, c REAL, v REAL, buy REAL, sell REAL,
        book REAL, oi REAL, bias REAL, score REAL, PRIMARY KEY (market, t)
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS signals (
        id INTEGER PRIMARY KEY, at INTEGER, market TEXT, type TEXT, side INTEGER, price REAL, score REAL, tf TEXT,
        entry REAL, stop REAL, t1 REAL, t2 REAL, notes TEXT, result TEXT, closedAt INTEGER
      );
      CREATE INDEX IF NOT EXISTS signals_at ON signals (at);
    `);
    this.insMinute = this.db.prepare('INSERT OR REPLACE INTO minutes VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
    this.insSignal = this.db.prepare('INSERT INTO signals (at,market,type,side,price,score,tf,entry,stop,t1,t2,notes,result) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)');
  }

  addMinute(m, view) {
    const b = m.series[1].bars.at(-2); // the last finished minute
    if (!b) return;
    this.insMinute.run(m.cfg.id, b.t, m.feed.label, b.o, b.h, b.l, b.c, b.v, b.b, b.s, m.book, m.oi?.now ?? null, view.setup.bias, view.setup.score);
  }

  addSignal(s) {
    const r = this.insSignal.run(s.at, s.market, s.type, s.side, s.price, s.score, s.tf, s.entry, s.stop, s.t1, s.t2, s.notes, s.result);
    return { ...s, id: Number(r.lastInsertRowid) };
  }

  openSignals(market) {
    return this.db.prepare("SELECT * FROM signals WHERE market = ? AND result = 'OPEN'").all(market);
  }

  closeSignal(id, result, at) {
    this.db.prepare('UPDATE signals SET result = ?, closedAt = ? WHERE id = ?').run(result, at, id);
  }

  recentSignals(n = 40) {
    return this.db.prepare('SELECT * FROM signals ORDER BY at DESC, id DESC LIMIT ?').all(n);
  }

  tally() {
    return this.db.prepare(`SELECT market, SUM(result = 'TARGET') AS target, SUM(result = 'STOP') AS stop, SUM(result = 'OPEN') AS open
      FROM signals WHERE type = 'IN_ZONE' GROUP BY market`).all();
  }

  close() {
    this.db.close();
  }
}
