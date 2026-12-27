/**
 * The branch and transfer endpoints of the core (`/branches`, `/transfers`, F4-05 and F4-06), in memory, for the
 * Playwright tests. It keeps the contract the panel relies on: the owner and the manager read, only the owner creates or
 * renames (403 otherwise), a code is unique (409) and never changes, and the stock is per branch with what is in transit.
 * The ledger behind the numbers is the core's own, tested by BranchTransfersSyncTest.
 */
import type { CoreContext } from './fake-core.ts';
import type { IncomingMessage } from 'node:http';

export const MAIN_BRANCH_ID = '0192f3a4-7b1c-7e2d-8a3f-5c9d1e2b4b01';
export const NORTH_BRANCH_ID = '0192f3a4-7b1c-7e2d-8a3f-5c9d1e2b4b02';
export const TRANSFER_ID = '0192f3a4-7b1c-7e2d-8a3f-5c9d1e2b4b21';
const PRODUCT_ID = '0192f3a4-7b1c-7e2d-8a3f-5c9d1e2b4b11';
const CODE = /^[A-Z0-9]{1,10}$/;
/** A register code the fake refuses as if the plan had no room for another register (402, ADR 0156). */
export const OVER_PLAN_REGISTER = 'X9';

interface StoredBranch {
  id: string;
  code: string;
  name: string;
  main: boolean;
  registers: { id: string; code: string; name: string; enrolled: boolean; revoked: boolean }[];
}

let branches: StoredBranch[] = initialBranches();
let created = 0;

function initialBranches(): StoredBranch[] {
  return [
    { id: MAIN_BRANCH_ID, code: 'MATRIZ', name: 'Sucursal principal', main: true,
      registers: [{ id: '0192f3a4-7b1c-7e2d-8a3f-5c9d1e2b4b31', code: 'T1', name: 'Caja 1', enrolled: true, revoked: false }] },
    { id: NORTH_BRANCH_ID, code: 'NORTE', name: 'Sucursal norte', main: false, registers: [] },
  ];
}

function transfer() {
  return {
    id: TRANSFER_ID,
    sourceBranchId: MAIN_BRANCH_ID,
    destinationBranchId: NORTH_BRANCH_ID,
    sentBy: '0192f3a4-7b1c-7e2d-8a3f-5c9d1e2b4b41',
    sentAt: '2026-12-20T16:00:00Z',
    note: 'Pedido del lunes',
    status: 'received_with_differences',
    receivedBy: '0192f3a4-7b1c-7e2d-8a3f-5c9d1e2b4b42',
    receivedAt: '2026-12-20T19:00:00Z',
    receivedNote: 'Llegó un bulto roto',
    lines: [{ lineId: '0192f3a4-7b1c-7e2d-8a3f-5c9d1e2b4b22', productId: PRODUCT_ID, productName: 'Cemento gris 50 kg', unit: 'piece',
      quantityMilli: 5000, receivedMilli: 4000, lots: [], serials: [] }],
  };
}

/** Back to the two seeded branches. */
export function resetBranches(): void {
  branches = initialBranches();
  created = 0;
}

async function createBranch(context: CoreContext): Promise<void> {
  const body = JSON.parse((await context.readBody()) || '{}') as { code?: string; name?: string };
  if (typeof body.code !== 'string' || !CODE.test(body.code) || typeof body.name !== 'string' || body.name.trim() === '') {
    context.send(422, { code: 'invalid_request' });
  } else if (branches.some((branch) => branch.code === body.code)) {
    context.send(409, { code: 'code_taken' });
  } else {
    created += 1;
    const branch = { id: `0192f3a4-7b1c-7e2d-8a3f-5c9d1e2b4c${String(created).padStart(2, '0')}`, code: body.code, name: body.name, main: false, registers: [] };
    branches.push(branch);
    context.send(201, branch);
  }
}

async function issueCode(context: CoreContext): Promise<void> {
  if (context.role !== 'owner' && context.role !== 'manager') {
    context.send(context.role === null ? 401 : 403, { detail: 'Forbidden' });
    return;
  }
  const body = JSON.parse((await context.readBody()) || '{}') as { branchId?: string; registerCode?: string };
  const branch = branches.find((candidate) => candidate.id === body.branchId);
  if (!branch) {
    context.send(404, { code: 'not_found' });
  } else if (body.registerCode === OVER_PLAN_REGISTER) {
    context.send(402, { code: 'plan_limit_reached', resource: 'registers', limit: 1, used: 1, plan: 'free' });
  } else if (branches.some((candidate) => candidate.registers.some((register) => register.code === body.registerCode))) {
    context.send(409, { code: 'register_code_taken' });
  } else {
    context.send(201, { id: '0192f3a4-7b1c-7e2d-8a3f-5c9d1e2b4b51', code: 'ALTA-7Q2K-9XW4', expiresAt: '2026-12-27T18:00:00Z' });
  }
}

/**
 * Serves `POST /registers/enrollment-codes`, `/branches`, `/branches/{id}`, `/branches/stock`, `/branches/summary`, `/transfers` and `/transfers/{id}`.
 *
 * @returns `true` if it handled the request.
 */
export async function handleBranches(request: IncomingMessage, url: URL, context: CoreContext): Promise<boolean> {
  const path = url.pathname;
  if (path === '/registers/enrollment-codes' && request.method === 'POST') {
    await issueCode(context);
    return true;
  }
  if (path !== '/branches' && !path.startsWith('/branches/') && path !== '/transfers' && !path.startsWith('/transfers/')) {
    return false;
  }
  if (context.role === null) {
    context.send(401);
    return true;
  }
  const writes = request.method !== 'GET';
  if (context.role !== 'owner' && (writes || context.role !== 'manager')) {
    context.send(403, { detail: 'Forbidden' });
    return true;
  }
  const one = /^\/branches\/([0-9a-f-]{36})$/.exec(path);
  if (path === '/branches' && request.method === 'GET') {
    context.send(200, branches);
  } else if (path === '/branches' && request.method === 'POST') {
    await createBranch(context);
  } else if (one && request.method === 'PUT') {
    const branch = branches.find((candidate) => candidate.id === one[1]);
    const { name } = JSON.parse((await context.readBody()) || '{}') as { name?: string };
    if (!branch) {
      context.send(404, { code: 'not_found' });
    } else {
      branch.name = String(name ?? branch.name);
      context.send(200, branch);
    }
  } else if (path === '/branches/stock') {
    context.send(200, [{ productId: PRODUCT_ID, name: 'Cemento gris 50 kg', unit: 'piece',
      byBranchMilli: { [MAIN_BRANCH_ID]: 15_000, [NORTH_BRANCH_ID]: 4_000 }, inTransitMilli: 2_000, totalMilli: 21_000 }]);
  } else if (path === '/branches/summary') {
    const figures = (branchId: string | null, salesCents: number) => ({ branchId, salesCount: 3, salesCents, returnsCents: 0, cutsCount: 1, cutDifferenceCents: -500 });
    context.send(200, { from: url.searchParams.get('from'), to: url.searchParams.get('to'),
      branches: [figures(MAIN_BRANCH_ID, 150_000), figures(NORTH_BRANCH_ID, 45_050)],
      total: { ...figures(null, 195_050), salesCount: 6, cutsCount: 2, cutDifferenceCents: -1000 } });
  } else if (path === '/transfers') {
    const status = url.searchParams.get('status');
    context.send(200, [transfer()].filter((candidate) => !status || candidate.status === status));
  } else if (path === `/transfers/${TRANSFER_ID}`) {
    context.send(200, transfer());
  } else {
    context.send(404, { code: 'not_found' });
  }
  return true;
}
