import type { Metadata } from 'next';
import { RegisterVersionBanner } from '@/components/promotions/register-version-banner';
import { RuleForm } from '@/components/promotions/rule-form';
import { EMPTY_RULE_FORM } from '@/lib/promotions/rule-form';
import { businessToday, nameOf } from '@/lib/promotions/rule-status';
import { getPromotionsApi } from '@/lib/server';
import { uuidv7 } from '@/lib/uuid7';
import { createRuleAction, searchProductsAction } from '../actions';

export const metadata: Metadata = { title: 'Nueva promoción' };
export const dynamic = 'force-dynamic';

/**
 * Creates a promotion. The page renders its UUIDv7, which the core takes as the idempotency key, and passes the other
 * rules so the preview can tell when one of them would win.
 */
export default async function NewPromotionPage() {
  const listed = await (await getPromotionsApi()).list();
  const others = listed.ok ? listed.data.map((rule) => ({ id: rule.id, name: nameOf(rule.definition), definition: rule.definition })) : [];
  return (
    <>
      <div className="shell__heading">
        <h1>Nueva promoción</h1>
        <p>Elige qué hace, a qué productos y cuándo. Abajo ves cómo se cobraría.</p>
      </div>
      <RegisterVersionBanner />
      <section className="panel">
        <RuleForm
          initial={EMPTY_RULE_FORM}
          today={businessToday()}
          others={others}
          save={createRuleAction.bind(null, uuidv7())}
          search={searchProductsAction}
          submitLabel="Crear promoción"
          doneHref="/promotions?saved=1"
        />
      </section>
    </>
  );
}
