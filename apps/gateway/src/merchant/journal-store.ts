import { closeSync, constants, lstatSync, openSync, type Stats } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { FILE_MODES } from '@gyblos/config/limits';
import { P2P_ROLES, type P2PRole } from '@gyblos/protocol/constants';
import { ControlError, controlHex } from '@gyblos/protocol/control-validation';
import {
  PaymentSessionError,
  SESSION_CODES,
  sessionFail,
} from '@gyblos/protocol/payment-session';
import { hasPrivateMode, WINDOWS } from '@gyblos/runtime/private-mode';

import { DIAGNOSTICS } from '../constants';
import { fault } from '../native-log';
import { JOURNAL_SETTINGS, JOURNAL_PHASE as PHASE } from './journal-constants';

export interface JournalSettings {
  path: string;
  role: P2PRole;
  buyerNodeId: string;
  sellerNodeId: string;
}
export function invalid(): never {
  return sessionFail(SESSION_CODES.BINDING);
}
function privateFile(info: Stats) {
  if (
    !info.isFile() ||
    info.nlink !== 1 ||
    !hasPrivateMode(info, FILE_MODES.privateFile)
  )
    invalid();
}
function stage(path: string) {
  if (!isAbsolute(path) || resolve(path) !== path) invalid();
  let directory = dirname(path);
  const parent = lstatSync(directory);
  if (
    !parent.isDirectory() ||
    !hasPrivateMode(parent, FILE_MODES.privateDirectory)
  )
    invalid();
  while (directory !== dirname(directory)) {
    const info = lstatSync(directory);
    if (info.isSymbolicLink() && (WINDOWS || info.uid !== 0)) invalid();
    directory = dirname(directory);
  }
  const attached = ['-journal', '-wal', '-shm'];
  const existing = lstatSync(path, { throwIfNoEntry: false });
  for (const suffix of attached) {
    const side = lstatSync(path + suffix, { throwIfNoEntry: false });
    if (side) {
      if (!existing) invalid();
      privateFile(side);
    }
  }
  if (existing) {
    privateFile(existing);
    if (!existing.size) invalid();
    return false;
  }
  closeSync(
    openSync(
      path,
      constants.O_WRONLY |
        constants.O_NOFOLLOW |
        constants.O_CREAT |
        constants.O_EXCL,
      FILE_MODES.privateFile,
    ),
  );
  return true;
}
function initialize(db: DatabaseSync, settings: JournalSettings) {
  db.exec(`
 CREATE TABLE identity (
   singleton INTEGER PRIMARY KEY CHECK(singleton=1), version INTEGER NOT NULL,
   role TEXT NOT NULL, buyer TEXT NOT NULL, seller TEXT NOT NULL
 ) STRICT;
 CREATE TABLE batches (
   sequence INTEGER PRIMARY KEY,batch TEXT UNIQUE NOT NULL,
   channel TEXT NOT NULL, base TEXT NOT NULL,phase TEXT NOT NULL,cumulative TEXT
 ) STRICT;
 CREATE UNIQUE INDEX active_batch ON batches(channel)
 WHERE phase NOT IN ('${PHASE.ACKNOWLEDGED}','${PHASE.DECLINED}');
 CREATE INDEX recent_batch ON batches(channel,sequence);
 CREATE TABLE lines (
   request TEXT PRIMARY KEY, batch TEXT NOT NULL REFERENCES batches(batch),
   digest TEXT NOT NULL, maximum TEXT NOT NULL,
   started INTEGER NOT NULL DEFAULT 0 CHECK(started IN (0,1)),
   unsent INTEGER CHECK(unsent IN (0,1)), input INTEGER,output INTEGER,charge TEXT,
   model TEXT, reason TEXT
 ) STRICT;
 CREATE INDEX batch_lines ON lines(batch, request);
 `);
  db.prepare('INSERT INTO identity VALUES(1,?,?,?,?)').run(
    JOURNAL_SETTINGS.version,
    settings.role,
    settings.buyerNodeId,
    settings.sellerNodeId,
  );
}
function verify(db: DatabaseSync, settings: JournalSettings) {
  const row = db.prepare('SELECT * FROM identity WHERE singleton=1').get();
  if (
    !row ||
    row.version !== JOURNAL_SETTINGS.version ||
    row.role !== settings.role ||
    row.buyer !== settings.buyerNodeId ||
    row.seller !== settings.sellerNodeId
  )
    invalid();
}
function cleanup(run: () => void) {
  try {
    run();
  } catch {
    fault(DIAGNOSTICS.phase.CLOSE);
  }
}
function unavailable(error: unknown): never {
  if (error instanceof PaymentSessionError) throw error;
  if (error instanceof ControlError) invalid();
  fault(DIAGNOSTICS.phase.REQUEST);
  return sessionFail(SESSION_CODES.UNAVAILABLE);
}
export function atomic<T>(db: DatabaseSync, action: () => T, write = true) {
  try {
    db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
    const value = action();
    db.exec('COMMIT');
    return value;
  } catch (error) {
    if (db.isOpen && db.isTransaction) cleanup(() => db.exec('ROLLBACK'));
    return unavailable(error);
  }
}
export function openStore(settings: JournalSettings) {
  const { path, role, buyerNodeId, sellerNodeId } = settings;
  if (
    !Object.values(P2P_ROLES).includes(role) ||
    controlHex(buyerNodeId) === controlHex(sellerNodeId)
  )
    invalid();
  let handle: DatabaseSync | undefined;
  try {
    const created = stage(path);
    const db = new DatabaseSync(path, {
      timeout: JOURNAL_SETTINGS.timeoutMs,
      defensive: true,
    });
    handle = db;
    db.exec(
      'PRAGMA trusted_schema=OFF;PRAGMA synchronous=EXTRA;PRAGMA fullfsync=ON;PRAGMA foreign_keys=ON',
    );
    atomic(db, () => {
      if (created) initialize(db, settings);
      else verify(db, settings);
      if (
        !db
          .prepare(
            "SELECT 1 FROM pragma_table_info('lines') WHERE name='cached_input'",
          )
          .get()
      )
        db.exec('ALTER TABLE lines ADD COLUMN cached_input INTEGER');
    });
    db.exec('PRAGMA journal_mode=WAL');
    return db;
  } catch (error) {
    cleanup(() => handle?.close());
    return unavailable(error);
  }
}
export function closeStore(db: DatabaseSync) {
  if (db.isOpen) cleanup(() => db.close());
}
