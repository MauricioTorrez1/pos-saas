/**
 * The promotion endpoints of the core (`/promotions/rules`, F3-10), in memory, for the Playwright tests of F3-16. It
 * keeps the contract the panel relies on: only the owner, the client's UUIDv7 as idempotency key, the revision for
 * changes (409 when it moved), a logical removal, and a 422 with the shared code. The full validation is the core's
 * own, tested by PromotionRuleParserTest and the shared cases.
 */
import type { IncomingMessage } from 'node:http';
import type { CoreContext } from './fake-core.ts';

/** A name the fake refuses with `invalid_name`, so a test sees a message mapped from the core. */
export const REFUSED_NAME = 'Rechazada por el núcleo';

interface StoredRule {
  id: string;
  revision: number;
  definition: Record<string, unknown>;
  updatedAt: string;
}

const rules = new Map<string, StoredRule>();

/** Forgets every rule. */
export function resetPromotions(): void {
  rules.clear();
}

function refusal(definition: Record<string, unknown>): string | null {
  if (definition.schemaVersion !== 1) {
    return 'unsupported_version';
  }
  return definition.name === REFUSED_NAME ? 'invalid_name' : null;
}

function save(id: string, revision: number, definition: Record<string, unknown>): StoredRule {
  const rule = { id, revision, definition, updatedAt: new Date().toISOString() };
  rules.set(id, rule);
  return rule;
}

/**
 * Serves `GET`/`POST /promotions/rules` and `PUT`/`DELETE /promotions/rules/{id}`.
 *
 * @returns `true` if it handled the request.
 */
export async function handlePromotions(request: IncomingMessage, url: URL, context: CoreContext): Promise<boolean> {
  const one = /^\/promotions\/rules\/([0-9a-f-]{36})$/.exec(url.pathname);
  if (url.pathname !== '/promotions/rules' && !one) {
    return false;
  }
  if (context.role === null) {
    context.send(401);
    return true;
  }
  if (context.role !== 'owner') {
    context.send(403, { detail: 'Forbidden' });
    return true;
  }
  if (!one && request.method === 'GET') {
    context.send(200, [...rules.values()].sort((a, b) => a.id.localeCompare(b.id)));
    return true;
  }
  if (!one && request.method === 'POST') {
    const body = JSON.parse(await context.readBody()) as { id: string; definition: Record<string, unknown> };
    const code = refusal(body.definition);
    const earlier = rules.get(body.id);
    if (code) {
      context.send(422, { detail: 'Refused. Nothing changed.', code });
    } else if (earlier) {
      const same = JSON.stringify(earlier.definition) === JSON.stringify(body.definition);
      context.send(same ? 200 : 409, same ? earlier : { detail: 'Another rule has this id', code: 'rule_conflict' });
    } else {
      context.send(201, save(body.id, 1, body.definition));
    }
    return true;
  }
  const rule = one ? rules.get(one[1]!) : undefined;
  if (one && request.method === 'PUT') {
    const body = JSON.parse(await context.readBody()) as { revision: number; definition: Record<string, unknown> };
    const code = refusal(body.definition);
    if (!rule) {
      context.send(404, { detail: 'No such rule', code: 'rule_not_found' });
    } else if (code) {
      context.send(422, { detail: 'Refused. Nothing changed.', code });
    } else if (rule.revision !== body.revision) {
      context.send(409, { detail: 'The rule changed', code: 'rule_conflict' });
    } else {
      context.send(200, save(rule.id, rule.revision + 1, body.definition));
    }
    return true;
  }
  if (one && request.method === 'DELETE') {
    rules.delete(one[1]!);
    context.send(204);
    return true;
  }
  context.send(405);
  return true;
}
