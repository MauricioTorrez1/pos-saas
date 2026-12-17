import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { UserSummary } from '../../shared/auth';
import type { ReviseCutRequest } from '../../shared/cut-revision';
import { AuditLog } from '../audit/audit-log';
import { AuthService } from '../auth/auth-service';
import { OwnerGate } from '../auth/owner-gate';
import { UserStore } from '../auth/user-store';
import { LocalStore } from '../local-store/local-store';
import { DashboardFixture } from '../reports/dashboard-fixtures';
import { DashboardService } from '../reports/dashboard-service';
import { contractErrorsOfPushRequest } from '../sync/fakes/contract-validator';
import { uuidV7 } from '../uuid-v7';
import { CashService } from './cash-service';
import { CashSessionStore } from './cash-session-store';
import { CutReportReader } from './cut-report-reader';
import { CutRevisions } from './cut-revisions';

const TENANT = 'tenant-a';
const MS_PER_DAY = 86_400_000;
const HAMMER_PRICE_E4 = 1_160_000;

let directory: string;
let store: LocalStore;
let auth: AuthService;
let cashStore: CashSessionStore;
let cash: CashService;
let fixture: DashboardFixture;
let reader: CutReportReader;
let revisions: CutRevisions;
let owner: UserSummary;
let cashier: UserSummary;
let hammer: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'cut-revisions-'));
  store = LocalStore.open({ path: join(directory, 'pos.db'), appVersion: '1.0.0' });
  auth = new AuthService(new UserStore(store, TENANT));
  owner = auth.setupOwner('Mauricio', '4321');
  auth.login(owner.id, '4321');
  cashier = auth.createUser('Ana', 'cashier', '5555');
  cashStore = new CashSessionStore(store, TENANT);
  cash = new CashService(cashStore, auth, new AuditLog(store, TENANT));
  fixture = new DashboardFixture(store, TENANT);
  reader = new CutReportReader(store, TENANT, new DashboardService(store, TENANT, new OwnerGate(auth, new AuditLog(store, TENANT))));
  revisions = revisionsAt(new Date());
  hammer = fixture.product('Martillo', 'piece', { priceE4: HAMMER_PRICE_E4 });
});

afterEach(() => {
  store.close();
  rmSync(directory, { recursive: true, force: true });
});

function revisionsAt(now: Date): CutRevisions {
  return new CutRevisions(store, TENANT, new OwnerGate(auth, new AuditLog(store, TENANT)), new AuditLog(store, TENANT), () => now);
}

/** Opens with $500, sells one $116 hammer in cash, and cuts counting $600 in a $500 bill and a $100 bill: $16 short. */
function cutWithShortage(): { cutId: string; sessionId: string } {
  cash.open(50_000);
  const sessionId = cash.openSessionId()!;
  fixture.sale({ at: new Date().toISOString(), sessionId, lines: [{ productId: hammer, milli: 1000 }], pay: ['cash'] });
  const result = cash.close({ counts: { 50000: 1, 10000: 1 }, cardCountedCents: 0, transferCountedCents: 0, reason: 'Faltan 16' });
  if (result.status !== 'closed') {
    throw new Error(`The cut did not close: ${result.status}`);
  }
  return { cutId: result.cut.id, sessionId };
}

function correction(cutId: string, overrides: Partial<ReviseCutRequest> = {}): ReviseCutRequest {
  return { cutId, kind: 'correction', cashCountedCents: 61_600, cardCountedCents: 0, transferCountedCents: 0, reason: 'Un billete de $20 se quedó bajo la charola', ...overrides };
}

function auditDetails(action: string): string[] {
  return (store.prepare('SELECT detail FROM audit_log WHERE action = ? ORDER BY rowid').all(action) as unknown as { detail: string }[]).map((row) => row.detail);
}

function originalCut(cutId: string): { counted_cash_cents: number; denominations: string; reason: string | null } {
  return store.prepare('SELECT counted_cash_cents, denominations, reason FROM cash_cut WHERE id = ?').get(cutId) as unknown as {
    counted_cash_cents: number;
    denominations: string;
    reason: string | null;
  };
}

function queued(type: string): { op_id: string; device_seq: number; type: string; schema_version: number; occurred_at: string; payload: string }[] {
  return store.prepare('SELECT op_id, device_seq, type, schema_version, occurred_at, payload FROM sync_outbox WHERE type = ? ORDER BY device_seq').all(type) as unknown as {
    op_id: string;
    device_seq: number;
    type: string;
    schema_version: number;
    occurred_at: string;
    payload: string;
  }[];
}

describe('correcting a cut (E1-78)', () => {
  it('adds a revision with the new count and keeps the original cut exactly as it was', () => {
    const { cutId } = cutWithShortage();

    const result = revisions.revise(correction(cutId), owner);

    expect(result.status).toBe('revised');
    if (result.status !== 'revised') {
      return;
    }
    expect(result.detail.counted).toEqual({ cashCents: 61_600, cardCents: 0, transferCents: 0 });
    expect(result.detail.expected).toEqual({ cashCents: 61_600, cardCents: 0, transferCents: 0 });
    expect(result.detail.versions.map((version) => version.kind)).toEqual(['original', 'correction']);
    expect(result.detail.versions[0]).toMatchObject({ by: 'Mauricio', counted: { cashCents: 60_000 }, reason: 'Faltan 16' });
    expect(result.detail.versions[1]).toMatchObject({ by: 'Mauricio', authorizedBy: 'Mauricio', reason: 'Un billete de $20 se quedó bajo la charola' });
    expect(originalCut(cutId)).toEqual({ counted_cash_cents: 60_000, denominations: JSON.stringify({ 50000: 1, 10000: 1 }), reason: 'Faltan 16' });
  });

  it('writes who, before, after and why in the audit log', () => {
    const { cutId } = cutWithShortage();

    revisions.revise(correction(cutId), owner);

    const [entry] = auditDetails('cash_cut.corrected');
    expect(entry).toContain('Mauricio corrigió el corte');
    expect(entry).toContain('aprobado por Mauricio');
    expect(entry).toContain('Antes: efectivo $600.00');
    expect(entry).toContain('Después: efectivo $616.00');
    expect(entry).toContain('Motivo: Un billete de $20 se quedó bajo la charola');
  });

  it('tells the core in the same transaction, with a payload that follows the contract', () => {
    const { cutId, sessionId } = cutWithShortage();

    revisions.revise(correction(cutId), owner);

    const rows = queued('cash_cut.revised');
    expect(rows).toHaveLength(1);
    expect(JSON.parse(rows[0]!.payload)).toMatchObject({
      cutId,
      sessionId,
      kind: 'correction',
      counted: { cashCents: 61_600 },
      previousCounted: { cashCents: 60_000 },
      denominations: null,
      revisedBy: owner.id,
      authorizedBy: owner.id,
    });
    const request = {
      registerId: uuidV7(),
      operations: rows.map((row) => ({
        opId: row.op_id,
        deviceSeq: row.device_seq,
        type: row.type,
        schemaVersion: row.schema_version,
        occurredAt: row.occurred_at,
        payload: JSON.parse(row.payload) as unknown,
      })),
    };
    expect(contractErrorsOfPushRequest(request)).toEqual([]);
  });

  it('shows the latest count on the list, the report and the ticket, with a note of the correction', () => {
    const { cutId } = cutWithShortage();

    revisions.revise(correction(cutId), owner);
    revisions.revise(correction(cutId, { cashCountedCents: 62_000, reason: 'Sobraron $4 de cambio' }), owner);

    expect(reader.list()[0]).toMatchObject({ cutId, cashDifferenceCents: 400, revision: 'correction', canRevise: true });
    const report = reader.read(cutId)!;
    expect(report.counted.cashCents).toBe(62_000);
    expect(report.denominations).toEqual([]);
    expect(report.revision).toMatchObject({ kind: 'correction', revisedBy: 'Mauricio', reason: 'Sobraron $4 de cambio', originalCounted: { cashCents: 60_000 } });
    expect(revisions.detail(cutId)!.versions).toHaveLength(3);
  });

  it('writes nothing when the correction counts what the cut already counts', () => {
    const { cutId } = cutWithShortage();

    expect(revisions.revise(correction(cutId, { cashCountedCents: 60_000 }), owner)).toEqual({ status: 'unchanged' });
    expect(queued('cash_cut.revised')).toHaveLength(0);
  });

  it('needs a reason', () => {
    const { cutId } = cutWithShortage();

    expect(() => revisions.revise(correction(cutId, { reason: '  ' }), owner)).toThrow(TypeError);
  });
});

describe('who may revise a cut', () => {
  it('asks a cashier for the PIN of the owner and writes the refusal down', () => {
    const { cutId } = cutWithShortage();

    expect(revisions.revise(correction(cutId), cashier)).toEqual({ status: 'authorization_required' });
    expect(revisions.revise(correction(cutId, { ownerPin: '0000' }), cashier)).toMatchObject({ status: 'wrong_pin' });
    expect(auditDetails('cash_cut.revision_denied')).toHaveLength(2);
    expect(revisions.detail(cutId)!.versions).toHaveLength(1);
  });

  it('lets a cashier revise with the PIN of the owner, who is written down as the one who approved', () => {
    const { cutId } = cutWithShortage();

    const result = revisions.revise(correction(cutId, { ownerPin: '4321' }), cashier);

    expect(result.status).toBe('revised');
    expect(revisions.detail(cutId)!.versions[1]).toMatchObject({ by: 'Ana', authorizedBy: 'Mauricio' });
  });
});

describe('the window of 7 days', () => {
  it('lets the owner revise a cut of 7 days ago but not of 8', () => {
    const { cutId } = cutWithShortage();

    expect(revisionsAt(new Date(Date.now() + 7 * MS_PER_DAY)).revise(correction(cutId), owner).status).toBe('revised');
    expect(revisionsAt(new Date(Date.now() + 8 * MS_PER_DAY)).revise(correction(cutId, { cashCountedCents: 70_000 }), owner)).toEqual({ status: 'too_old' });
    expect(revisionsAt(new Date(Date.now() + 8 * MS_PER_DAY)).detail(cutId)!.canRevise).toBe(false);
    expect(new CutReportReader(store, TENANT, new DashboardService(store, TENANT, new OwnerGate(auth, new AuditLog(store, TENANT))), () => new Date(Date.now() + 8 * MS_PER_DAY)).list()[0]!.canRevise).toBe(false);
  });

  it('answers not found for a cut that does not exist', () => {
    expect(revisions.revise(correction(uuidV7()), owner)).toEqual({ status: 'not_found' });
  });
});

describe('voiding a cut and counting it again', () => {
  it('counts the bills and coins again, keeps them, and marks the cut as voided and redone', () => {
    const { cutId } = cutWithShortage();

    const result = revisions.revise(
      { cutId, kind: 'redo', counts: { 50000: 1, 10000: 1, 1000: 1, 500: 1, 100: 1 }, cardCountedCents: 0, transferCountedCents: 0, reason: 'Se contó mal' },
      owner,
    );

    expect(result).toMatchObject({ status: 'revised', detail: { counted: { cashCents: 61_600 } } });
    expect(auditDetails('cash_cut.voided_and_redone')[0]).toContain('anuló y rehizo');
    const report = reader.read(cutId)!;
    expect(report.denominations.map((line) => line.valueCents)).toEqual([50000, 10000, 1000, 500, 100]);
    expect(report.revision?.kind).toBe('redo');
    expect(reader.list()[0]).toMatchObject({ revision: 'redo', cashDifferenceCents: 0 });
    expect(JSON.parse(queued('cash_cut.revised')[0]!.payload)).toMatchObject({ kind: 'redo', denominations: { 50000: 1, 10000: 1, 1000: 1, 500: 1, 100: 1 } });
  });

  it('needs the bills and coins', () => {
    const { cutId } = cutWithShortage();

    expect(() => revisions.revise({ cutId, kind: 'redo', cardCountedCents: 0, transferCountedCents: 0, reason: 'Otra vez' }, owner)).toThrow(RangeError);
  });

  it('never touches what was sold after the cut, in the next session of the same day', () => {
    const { cutId, sessionId } = cutWithShortage();
    cash.open(20_000);
    const nextSession = cash.openSessionId()!;
    const later = fixture.sale({ at: new Date().toISOString(), sessionId: nextSession, lines: [{ productId: hammer, milli: 2000 }], pay: ['cash'] });
    const nextExpectedBefore = cash.status().expected;

    revisions.revise({ cutId, kind: 'redo', counts: { 50000: 1, 10000: 1, 1000: 1, 500: 1, 100: 1 }, cardCountedCents: 0, transferCountedCents: 0, reason: 'Se contó mal' }, owner);

    expect(revisions.detail(cutId)!.expected.cashCents).toBe(61_600);
    expect(cash.openSessionId()).toBe(nextSession);
    expect(cash.status().expected).toEqual(nextExpectedBefore);
    expect(store.prepare('SELECT cash_session_id FROM sale WHERE id = ?').get(later.saleId)).toEqual({ cash_session_id: nextSession });
    expect(store.prepare('SELECT closed_at IS NOT NULL AS closed FROM cash_session WHERE id = ?').get(sessionId)).toEqual({ closed: 1 });
  });
});

describe('the revisions in the database', () => {
  it('are never edited or deleted', () => {
    const { cutId } = cutWithShortage();
    revisions.revise(correction(cutId), owner);

    expect(() => store.prepare("UPDATE cash_cut_revision SET reason = 'otra'").run()).toThrow(/never changes/u);
    expect(() => store.prepare('DELETE FROM cash_cut_revision').run()).toThrow(/never deleted/u);
  });

  it('keep the bills and coins of a redo only', () => {
    const { cutId } = cutWithShortage();
    const insert = (kind: string, denominations: string | null): void => {
      store
        .prepare(
          `INSERT INTO cash_cut_revision (id, tenant_id, cut_id, kind, counted_cash_cents, counted_card_cents, counted_transfer_cents,
             previous_cash_cents, previous_card_cents, previous_transfer_cents, denominations, reason, revised_by, authorized_by, revised_at)
           VALUES (?, ?, ?, ?, 0, 0, 0, 0, 0, 0, ?, 'x', ?, ?, ?)`,
        )
        .run(uuidV7(), TENANT, cutId, kind, denominations, owner.id, owner.id, new Date().toISOString());
    };

    expect(() => insert('correction', '{}')).toThrow(/CHECK/u);
    expect(() => insert('redo', null)).toThrow(/CHECK/u);
  });
});
