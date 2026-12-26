import { parseCoupon, type CouponDefinition } from '../../shared/promotions';
import type { PromotionRuleRecord } from '../../shared/promotions';

const DEFAULT_TIMEOUT_MS = 8_000;
const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** A use of a coupon the core set aside for this register (F3-15, ADR 0153). */
export interface CouponClaim {
  readonly redemptionId: string;
  readonly expiresAt: string;
  readonly couponId: string;
  readonly couponRevision: number;
  readonly definition: CouponDefinition;
  /** The rule a coupon of a percent or an amount adds; none for a coupon that unlocks a rule. */
  readonly rules: readonly PromotionRuleRecord[];
  readonly unlockedRuleIds: readonly string[];
  readonly offlineAllowed: boolean;
}

/** What the core answered to a claim it understood. */
export type CouponClaimAnswer = { readonly status: 'claimed'; readonly claim: CouponClaim } | { readonly status: 'refused'; readonly code: string };

/** The core could not be asked, or did not answer as the contract says: the register decides offline. */
export class CouponUnreachableError extends Error {
  /**
   * @param message what went wrong, never with the credential of the register
   * @param options the error behind it
   */
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'CouponUnreachableError';
  }
}

/** Asks the core for coupons. */
export interface CouponClient {
  /**
   * Asks the core to set a use of a coupon aside.
   *
   * @param request the UUIDv7 of the use, which makes asking again safe, the code and the customer of the sale
   * @returns `claimed`, or `refused` with the code of the core
   * @throws CouponUnreachableError when the core could not be asked
   */
  claim(request: { readonly redemptionId: string; readonly code: string; readonly customerId?: string }): Promise<CouponClaimAnswer>;

  /**
   * Gives a use back. Giving back one that is gone, or was used, changes nothing.
   *
   * @param redemptionId the use
   * @throws CouponUnreachableError when the core could not be asked
   */
  release(redemptionId: string): Promise<void>;
}

/** What `HttpCouponClient` needs. */
export interface HttpCouponClientOptions {
  /** Address of the core, such as `https://core.example.com`. */
  readonly baseUrl: string;
  /** The device credential of this register; it goes only in `Authorization: Device <credential>`. */
  readonly deviceToken?: string;
  /** Longest the cashier waits before the register decides offline. */
  readonly timeoutMs?: number;
  /** Replaces `fetch`. Only tests pass it. */
  readonly fetchImpl?: typeof fetch;
}

/** Talks to `POST /coupons/redemptions` and `DELETE /coupons/redemptions/{id}` with the device credential (ADR 0153). */
export class HttpCouponClient implements CouponClient {
  readonly #url: string;
  readonly #timeoutMs: number;
  readonly #fetch: typeof fetch;
  readonly #auth: Record<string, string>;

  /** @param options where the core is and the credential of this register */
  constructor({ baseUrl, deviceToken, timeoutMs = DEFAULT_TIMEOUT_MS, fetchImpl = fetch }: HttpCouponClientOptions) {
    this.#url = `${baseUrl.replace(/\/+$/, '')}/coupons/redemptions`;
    this.#timeoutMs = timeoutMs;
    this.#fetch = fetchImpl;
    const token = deviceToken?.trim();
    this.#auth = token === undefined || token === '' ? {} : { Authorization: `Device ${token}` };
  }

  /** {@inheritDoc CouponClient.claim} */
  async claim(request: { readonly redemptionId: string; readonly code: string; readonly customerId?: string }): Promise<CouponClaimAnswer> {
    const response = await this.#send(this.#url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...this.#auth },
      body: JSON.stringify(request),
    });
    if (response.status === 422 || response.status === 409) {
      const code = await readProblemCode(response);
      return { status: 'refused', code: code ?? (response.status === 409 ? 'claim_conflict' : 'coupon_not_found') };
    }
    if (!response.ok) {
      throw new CouponUnreachableError(`The core answered ${response.status}`);
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch (cause) {
      throw new CouponUnreachableError('The answer of the core was cut off', { cause });
    }
    return { status: 'claimed', claim: parseClaim(body, request.redemptionId) };
  }

  /** {@inheritDoc CouponClient.release} */
  async release(redemptionId: string): Promise<void> {
    const response = await this.#send(`${this.#url}/${encodeURIComponent(redemptionId)}`, { method: 'DELETE', headers: { ...this.#auth } });
    if (!response.ok && response.status !== 404) {
      throw new CouponUnreachableError(`The core answered ${response.status}`);
    }
  }

  async #send(url: string, init: RequestInit): Promise<Response> {
    try {
      return await this.#fetch(url, { ...init, signal: AbortSignal.timeout(this.#timeoutMs) });
    } catch (cause) {
      throw new CouponUnreachableError('The core could not be reached', { cause });
    }
  }
}

async function readProblemCode(response: Response): Promise<string | null> {
  try {
    const body = (await response.json()) as unknown;
    const code = typeof body === 'object' && body !== null ? (body as Record<string, unknown>).code : undefined;
    return typeof code === 'string' && /^[a-z_]{1,40}$/.test(code) ? code : null;
  } catch {
    return null;
  }
}

/**
 * Reads the answer of a claim (coupon-claim-response.schema.json). An answer that breaks the contract is treated as no
 * answer, so the register never applies a discount it cannot explain.
 */
export function parseClaim(body: unknown, redemptionId: string): CouponClaim {
  const fail = (what: string): never => {
    throw new CouponUnreachableError(`The core answered a claim without ${what}`);
  };
  const record = (value: unknown, what: string): Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : fail(what);
  const answer = record(body, 'an object');
  if (answer.redemptionId !== redemptionId) {
    fail('the use it was asked for');
  }
  const coupon = record(answer.coupon, 'its coupon');
  const couponId = typeof coupon.id === 'string' && UUID_V7.test(coupon.id) ? coupon.id : fail('the id of its coupon');
  const couponRevision = Number.isSafeInteger(coupon.revision) && (coupon.revision as number) >= 1 ? (coupon.revision as number) : fail('a revision');
  let definition: CouponDefinition;
  try {
    definition = parseCoupon(coupon.definition);
  } catch (cause) {
    throw new CouponUnreachableError('The core answered a coupon this register cannot read', { cause });
  }
  const rules = (Array.isArray(answer.rules) ? answer.rules : fail('its rules')).map((value): PromotionRuleRecord => {
    const rule = record(value, 'a rule');
    const id = typeof rule.id === 'string' && UUID_V7.test(rule.id) ? rule.id : fail('the id of a rule');
    const revision = Number.isSafeInteger(rule.revision) && (rule.revision as number) >= 1 ? (rule.revision as number) : fail('the revision of a rule');
    return { id, revision, definition: rule.definition };
  });
  const unlocked = Array.isArray(answer.unlockedRuleIds) ? answer.unlockedRuleIds : fail('the rules it unlocks');
  const unlockedRuleIds = unlocked.map((id) => (typeof id === 'string' && UUID_V7.test(id) ? id : fail('the id of a rule it unlocks')));
  return {
    redemptionId,
    expiresAt: typeof answer.expiresAt === 'string' ? answer.expiresAt : fail('when it expires'),
    couponId,
    couponRevision,
    definition,
    rules,
    unlockedRuleIds,
    offlineAllowed: answer.offlineAllowed === true,
  };
}
