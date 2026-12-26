import { parsePromotionRule } from '@pos-saas/promotions';
import type { Metadata } from 'next';
import { CouponForm, type CouponOnlyRule } from '@/components/promotions/coupon-form';
import { CouponRowActions } from '@/components/promotions/coupon-row-actions';
import { toCouponRow, type CouponRow } from '@/lib/promotions/coupon-form';
import { businessToday, nameOf, RULE_STATUSES } from '@/lib/promotions/rule-status';
import { getCouponsApi, getPromotionsApi } from '@/lib/server';
import { uuidv7 } from '@/lib/uuid7';
import { archiveCouponAction, createCouponAction, setCouponActiveAction } from './actions';

export const metadata: Metadata = { title: 'Cupones' };
export const dynamic = 'force-dynamic';

interface CouponsPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

function toggleOf(row: CouponRow): 'pause' | 'resume' | null {
  if (row.definition === null || row.status === 'expired') {
    return null;
  }
  return row.status === 'paused' ? 'resume' : 'pause';
}

/** Tells whether a stored rule is one a coupon may unlock: of version 3 and marked «Solo con cupón». */
function isCouponOnly(definition: unknown): boolean {
  try {
    return parsePromotionRule(definition).couponOnly === true;
  } catch {
    return false;
  }
}

/**
 * «Cupones» (F3-15, ADR 0153): the coupons of the business with how many sales used them, and the form that creates a
 * new one. A coupon of one use needs internet at the register; one of many uses without limits works offline too.
 */
export default async function CouponsPage({ searchParams }: CouponsPageProps) {
  const saved = (await searchParams).saved === '1';
  const [coupons, rules] = await Promise.all([(await getCouponsApi()).list(), (await getPromotionsApi()).list()]);
  const storedRules = rules.ok ? rules.data : [];
  const ruleNames = new Map(storedRules.map((rule) => [rule.id, nameOf(rule.definition)]));
  const couponOnly: CouponOnlyRule[] = storedRules.filter((rule) => isCouponOnly(rule.definition)).map((rule) => ({ id: rule.id, name: nameOf(rule.definition) }));
  const today = businessToday();
  const rows = coupons.ok ? coupons.data.map((coupon) => toCouponRow(coupon, today, ruleNames)) : [];

  return (
    <>
      <div className="shell__heading">
        <h1>Cupones</h1>
        <p>
          Un código que el cliente dice en la caja para llevarse un descuento o una promoción «Solo con cupón». La caja lo revisa
          con el sistema central, así que cada uso se cuenta una sola vez.
        </p>
      </div>
      {saved && (
        <p className="notice notice--ok" role="status">
          Cupón creado. Las cajas ya pueden aceptarlo.
        </p>
      )}

      {!coupons.ok ? (
        <p className="notice notice--danger" role="alert">
          {coupons.status === 403 ? 'Solo el dueño puede manejar cupones.' : 'El sistema central no respondió. Intenta de nuevo en un momento.'}
        </p>
      ) : rows.length === 0 ? (
        <div className="panel stack" data-testid="coupons-empty">
          <p className="panel__value">Aún no tienes cupones</p>
          <p className="panel__detail">Crea uno abajo para darlo en volantes, redes o a un cliente frecuente.</p>
        </div>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Cupón</th>
                <th scope="col">Da</th>
                <th scope="col">Usos</th>
                <th scope="col">Vigencia</th>
                <th scope="col" className="table__number">
                  Usado
                </th>
                <th scope="col">Estado</th>
                <th scope="col">
                  <span className="visually-hidden">Acciones</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const status = RULE_STATUSES.find((entry) => entry.status === row.status)!;
                return (
                  <tr key={row.id} data-testid="coupon-row">
                    <td>
                      <span className="table__strong">{row.code}</span>
                      <br />
                      <span className="table__hint">{row.name}</span>
                    </td>
                    <td>{row.benefit}</td>
                    <td>{row.usage}</td>
                    <td>{row.validity}</td>
                    <td className="table__number">
                      {row.redeemed}
                      {row.held > 0 && <span className="table__hint"> · {row.held} cobrándose</span>}
                    </td>
                    <td>
                      <span className={status.pill}>{status.label}</span>
                    </td>
                    <td>
                      <CouponRowActions
                        code={row.code}
                        toggle={toggleOf(row)}
                        setActive={setCouponActiveAction.bind(null, row.id, row.revision)}
                        archive={archiveCouponAction.bind(null, row.id)}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <section className="panel stack" aria-labelledby="new-coupon-title">
        <h2 id="new-coupon-title">Nuevo cupón</h2>
        <CouponForm rules={couponOnly} save={createCouponAction.bind(null, uuidv7())} />
      </section>
    </>
  );
}
