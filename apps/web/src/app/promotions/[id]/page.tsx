import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { RuleForm } from '@/components/promotions/rule-form';
import type { Product } from '@/lib/catalog/types';
import { failureErrors } from '@/lib/promotions/messages';
import { valuesFromDefinition, type PickedProduct } from '@/lib/promotions/rule-form';
import { businessToday, nameOf, toRow } from '@/lib/promotions/rule-status';
import { getCoreApi, getPromotionsApi } from '@/lib/server';
import { searchProductsAction, updateRuleAction } from '../actions';

export const metadata: Metadata = { title: 'Editar promoción' };
export const dynamic = 'force-dynamic';

interface EditPromotionPageProps {
  params: Promise<{ id: string }>;
}

/** Reads the products of a rule from the catalog; one that was removed drops out and the page says so. */
async function pickedProducts(ids: readonly string[]): Promise<{ products: PickedProduct[]; missing: number }> {
  const api = await getCoreApi();
  const found = await Promise.all(ids.map((id) => api.getProduct(id)));
  const products = found
    .filter((result): result is { ok: true; data: Product } => result.ok && result.data.status === 'active')
    .map(({ data: { id, name, unitPrice, unit } }) => ({ id, name, unitPrice, unit }));
  return { products, missing: ids.length - products.length };
}

/**
 * Edits a promotion over the revision it was loaded with: if someone saves it first, the core answers 409 and the
 * form says to reload. A rule of a type this panel cannot edit yet sends the owner back to the list.
 */
export default async function EditPromotionPage({ params }: EditPromotionPageProps) {
  const { id } = await params;
  const listed = await (await getPromotionsApi()).list();
  if (!listed.ok) {
    return (
      <p className="notice notice--danger" role="alert">
        {failureErrors(listed, 'update').form}
      </p>
    );
  }
  const rule = listed.data.find((candidate) => candidate.id === id);
  if (!rule) {
    notFound();
  }
  const today = businessToday();
  const row = toRow(rule, today);
  if (row.definition === null || !row.editable) {
    return (
      <div className="panel stack">
        <p className="panel__value">«{row.name}» es de un tipo que este panel aún no edita.</p>
        <Link href="/promotions">Volver a las promociones</Link>
      </div>
    );
  }
  const { target } = row.definition;
  const { products, missing } = target.kind === 'products' ? await pickedProducts(target.productIds) : { products: [], missing: 0 };
  const others = listed.data.filter((candidate) => candidate.id !== id).map((other) => ({ id: other.id, name: nameOf(other.definition), definition: other.definition }));

  return (
    <>
      <div className="shell__heading">
        <h1>{row.name}</h1>
        <p>Los cambios llegan a las cajas en su siguiente sincronización.</p>
      </div>
      {missing > 0 && (
        <p className="notice" role="status">
          {missing === 1 ? 'Un producto de esta promoción ya no está' : `${missing} productos de esta promoción ya no están`} en el catálogo;
          al guardar, la promoción deja de incluirlos.
        </p>
      )}
      <section className="panel">
        <RuleForm
          initial={valuesFromDefinition(row.definition, products)}
          today={today}
          others={others}
          save={updateRuleAction.bind(null, rule.id, rule.revision)}
          search={searchProductsAction}
          submitLabel="Guardar cambios"
          doneHref="/promotions?saved=1"
        />
      </section>
    </>
  );
}
