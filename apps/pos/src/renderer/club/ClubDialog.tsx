import { formatCents, formatUnitPriceE4, parseUnitPriceE4 } from '@pos-saas/money';
import { useEffect, useState, type ReactElement } from 'react';

import {
  describePoints,
  type ClubApi,
  type ClubMember,
  type ClubReport,
  type ClubSettings,
  type PriceList,
} from '../../shared/club';
import type { CatalogProduct } from '../../shared/pos-api';
import { readTypedCents } from '../checkout/amount-input';
import { CheckField, Field, Message, useAction } from '../ui/form-parts';
import { Modal } from '../ui/Modal';
import { describeClubChange } from './ClubPanel';

type Tab = 'members' | 'lists' | 'points' | 'report';

const TAB_WORDS: Readonly<Record<Tab, string>> = { members: 'Miembros', lists: 'Listas de precios', points: 'Puntos', report: 'Reporte' };

interface ClubDialogProps {
  readonly api: ClubApi;
  /** Finds products for the special prices of a list. */
  readonly searchProducts: (text: string) => Promise<readonly CatalogProduct[]>;
  readonly isOwner: boolean;
  readonly onClose: () => void;
}

/**
 * The tradesmen club of the owner (F2-06): the members with their list, the price lists, the rules of the points and the
 * report of what the club sells and owes. Members are enrolled from the panel of each customer.
 *
 * @param props.api the bridge of the club
 * @param props.searchProducts finds products for the special prices
 * @param props.isOwner whether the owner is signed in; a cashier types the PIN of the owner to change anything
 * @param props.onClose closes the dialog
 * @returns the dialog
 */
export function ClubDialog({ api, searchProducts, isOwner, onClose }: ClubDialogProps): ReactElement {
  const [tab, setTab] = useState<Tab>('members');
  return (
    <Modal title="Club de maestros" className="customers club" onClose={onClose}>
      <nav className="club-tabs" aria-label="Secciones del club">
        {(Object.keys(TAB_WORDS) as Tab[]).map((key) => (
          <button key={key} type="button" className="button" aria-pressed={tab === key} onClick={() => setTab(key)}>
            {TAB_WORDS[key]}
          </button>
        ))}
      </nav>
      {tab === 'members' && <MembersTab api={api} />}
      {tab === 'lists' && <ListsTab api={api} searchProducts={searchProducts} isOwner={isOwner} />}
      {tab === 'points' && <PointsTab api={api} isOwner={isOwner} />}
      {tab === 'report' && <ReportTab api={api} />}
      <div className="order-actions">
        <button type="button" className="button" onClick={onClose}>
          Cerrar <kbd>Esc</kbd>
        </button>
      </div>
    </Modal>
  );
}

function MembersTab({ api }: { readonly api: ClubApi }): ReactElement {
  const [members, setMembers] = useState<readonly ClubMember[] | null>(null);
  useEffect(() => {
    let isCurrent = true;
    api
      .members()
      .then((found) => isCurrent && setMembers(found))
      .catch(() => isCurrent && setMembers([]));
    return () => {
      isCurrent = false;
    };
  }, [api]);
  if (members === null) {
    return <p className="empty">Cargando…</p>;
  }
  return (
    <>
      <p className="hint">Para inscribir a un maestro, búscalo en «Clientes» y abre «Club de …».</p>
      {members.length === 0 ? (
        <p className="empty">Todavía no hay miembros.</p>
      ) : (
        <table className="customer-history" aria-label="Miembros del club">
          <thead>
            <tr>
              <th>Maestro</th>
              <th>Oficio</th>
              <th>Lista</th>
              <th>Desde</th>
            </tr>
          </thead>
          <tbody>
            {members.map((member) => (
              <tr key={member.customerId} data-inactive={!member.isActive || undefined}>
                <td>
                  {member.customerName}
                  {!member.isActive && <span className="customer-badge"> · Salió</span>}
                </td>
                <td>{member.trade ?? ''}</td>
                <td>{member.priceListName ?? 'Precio público'}</td>
                <td>{new Date(member.joinedAt).toLocaleDateString('es-MX')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}

interface ListDraft {
  readonly priceListId?: string;
  readonly name: string;
  readonly discountText: string;
  readonly isActive: boolean;
  readonly specialPrices: readonly { readonly productId: string; readonly productName: string; readonly priceText: string }[];
}

const NEW_LIST: ListDraft = { name: '', discountText: '10', isActive: true, specialPrices: [] };

function toDraft(list: PriceList): ListDraft {
  return {
    priceListId: list.id,
    name: list.name,
    discountText: String(list.discountBp / 100),
    isActive: list.isActive,
    specialPrices: list.specialPrices.map((item) => ({
      productId: item.productId,
      productName: item.productName,
      priceText: formatUnitPriceE4(item.unitPriceE4).replace(/[$,]/gu, ''),
    })),
  };
}

/** Reads a percentage with up to two decimals, such as «12.5», into basis points. */
function readPercentBp(text: string): number | null {
  const cleaned = text.trim().replace('%', '');
  if (!/^\d{1,2}(\.\d{1,2})?$/u.test(cleaned)) {
    return null;
  }
  return Math.round(Number(cleaned) * 100);
}

function ListsTab({ api, searchProducts, isOwner }: { readonly api: ClubApi; readonly searchProducts: ClubDialogProps['searchProducts']; readonly isOwner: boolean }): ReactElement {
  const [lists, setLists] = useState<readonly PriceList[]>([]);
  const [draft, setDraft] = useState<ListDraft | null>(null);
  const [productText, setProductText] = useState('');
  const [pin, setPin] = useState('');
  const { isBusy, message, setMessage, run } = useAction();

  const load = async (): Promise<void> => setLists(await api.priceLists());
  useEffect(() => {
    run(load);
  }, [api]);

  const addProduct = (): void =>
    run(async () => {
      if (draft === null || productText.trim() === '') {
        return;
      }
      const [found] = await searchProducts(productText.trim());
      if (found === undefined) {
        setMessage(`No se encontró «${productText.trim()}».`);
        return;
      }
      if (draft.specialPrices.some(({ productId }) => productId === found.id)) {
        setMessage(`${found.name} ya tiene precio especial en esta lista.`);
        return;
      }
      setDraft({ ...draft, specialPrices: [...draft.specialPrices, { productId: found.id, productName: found.name, priceText: formatUnitPriceE4(found.unitPriceE4).replace(/[$,]/gu, '') }] });
      setProductText('');
    });

  const save = (): void =>
    run(async () => {
      if (draft === null) {
        return;
      }
      const discountBp = readPercentBp(draft.discountText);
      if (discountBp === null) {
        setMessage('Escribe el descuento como un porcentaje, por ejemplo 10 o 12.5.');
        return;
      }
      const specialPrices: { productId: string; unitPriceE4: number }[] = [];
      for (const item of draft.specialPrices) {
        let unitPriceE4: number;
        try {
          unitPriceE4 = parseUnitPriceE4(item.priceText);
        } catch {
          setMessage(`El precio de ${item.productName} no es válido.`);
          return;
        }
        specialPrices.push({ productId: item.productId, unitPriceE4 });
      }
      const result = await api.savePriceList({
        ...(draft.priceListId === undefined ? {} : { priceListId: draft.priceListId }),
        name: draft.name,
        discountBp,
        isActive: draft.isActive,
        specialPrices,
        ...(isOwner || pin === '' ? {} : { ownerPin: pin }),
      });
      const problem = describeClubChange(result);
      if (problem !== null) {
        setMessage(problem);
        return;
      }
      setDraft(null);
      setPin('');
      await load();
      setMessage(`Lista «${draft.name.trim()}» guardada.`);
    });

  if (draft !== null) {
    return (
      <form
        className="club-list-form"
        aria-label="Lista de precios"
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <Field label="Nombre de la lista" value={draft.name} onChange={(name) => setDraft({ ...draft, name })} maxLength={40} autoFocus />
        <Field
          label="Descuento sobre el precio público (%)"
          numeric="decimal"
          value={draft.discountText}
          onChange={(discountText) => setDraft({ ...draft, discountText })}
          hint="Nunca baja del costo ni sube del precio público."
        />
        <CheckField label="Lista activa" checked={draft.isActive} onChange={(isActive) => setDraft({ ...draft, isActive })} />
        <h4>Precios especiales</h4>
        {draft.specialPrices.map((item, index) => (
          <Field
            key={item.productId}
            label={`Precio de ${item.productName}`}
            numeric="decimal"
            value={item.priceText}
            onChange={(priceText) =>
              setDraft({ ...draft, specialPrices: draft.specialPrices.map((current, at) => (at === index ? { ...current, priceText } : current)) })
            }
          />
        ))}
        <Field label="Agregar producto (código o nombre)" value={productText} onChange={setProductText} onEnter={addProduct} />
        {!isOwner && <Field label="PIN del dueño" type="password" numeric="integer" value={pin} onChange={setPin} maxLength={8} />}
        <Message text={message} />
        <div className="order-actions">
          <button type="button" className="button" onClick={addProduct} disabled={isBusy}>
            Agregar precio especial
          </button>
          <button type="button" className="button" onClick={() => setDraft(null)}>
            Volver
          </button>
          <button type="submit" className="button button-primary" disabled={isBusy}>
            Guardar lista
          </button>
        </div>
      </form>
    );
  }
  return (
    <>
      {lists.length === 0 ? (
        <p className="empty">Sin listas. Crea una, por ejemplo «Maestro» con 10 % de descuento.</p>
      ) : (
        <ul className="customer-results" aria-label="Listas de precios">
          {lists.map((list) => (
            <li key={list.id}>
              <span className="customer-name">{list.name}</span> · {list.discountBp / 100} % menos
              {list.specialPrices.length > 0 && ` · ${list.specialPrices.length} precios especiales`}
              {!list.isActive && <span className="customer-badge"> · Inactiva</span>}
              <span className="order-actions">
                <button type="button" className="button" onClick={() => setDraft(toDraft(list))}>
                  Editar {list.name}
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
      <Message text={message} />
      <div className="order-actions">
        <button type="button" className="button button-primary" onClick={() => setDraft(NEW_LIST)}>
          Nueva lista
        </button>
      </div>
    </>
  );
}

function centsText(cents: number): string {
  return formatCents(cents).replace(/[$,]/gu, '');
}

function PointsTab({ api, isOwner }: { readonly api: ClubApi; readonly isOwner: boolean }): ReactElement {
  const [enabled, setEnabled] = useState(false);
  const [perPointText, setPerPointText] = useState('');
  const [valueText, setValueText] = useState('');
  const [monthsText, setMonthsText] = useState('');
  const [floorText, setFloorText] = useState('');
  const [pin, setPin] = useState('');
  const { isBusy, message, setMessage, run } = useAction();

  const show = (settings: ClubSettings): void => {
    setEnabled(settings.pointsEnabled);
    setPerPointText(centsText(settings.centsPerPoint));
    setValueText(centsText(settings.pointValueCents));
    setMonthsText(String(settings.expiryMonths));
    setFloorText(String(settings.marginFloorBp / 100));
  };
  useEffect(() => {
    run(async () => show(await api.settings()));
  }, [api]);

  const save = (): void =>
    run(async () => {
      const centsPerPoint = readTypedCents(perPointText);
      const pointValueCents = readTypedCents(valueText);
      const marginFloorBp = readPercentBp(floorText);
      const expiryMonths = /^\d{1,2}$/u.test(monthsText.trim()) ? Number(monthsText.trim()) : null;
      if (centsPerPoint === null || pointValueCents === null || marginFloorBp === null || expiryMonths === null) {
        setMessage('Revisa los números: pesos con hasta dos decimales, meses enteros y un porcentaje.');
        return;
      }
      const result = await api.saveSettings({
        settings: { pointsEnabled: enabled, centsPerPoint, pointValueCents, expiryMonths, marginFloorBp },
        ...(isOwner || pin === '' ? {} : { ownerPin: pin }),
      });
      const problem = describeClubChange(result);
      if (problem !== null) {
        setMessage(problem);
        return;
      }
      if (result.status === 'saved') {
        show(result.value);
      }
      setPin('');
      setMessage('Reglas de puntos guardadas.');
    });

  return (
    <form
      className="club-points-form"
      aria-label="Reglas de puntos"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <CheckField label="Los miembros ganan y canjean puntos" checked={enabled} onChange={setEnabled} />
      <Field label="Pesos de compra por punto" numeric="decimal" value={perPointText} onChange={setPerPointText} hint="100 = un punto por cada $100 pagados." />
      <Field label="Valor de un punto al canjear (pesos)" numeric="decimal" value={valueText} onChange={setValueText} />
      <Field label="Meses para que venzan (0 = nunca)" numeric="integer" value={monthsText} onChange={setMonthsText} />
      <Field
        label="Margen mínimo para ganar puntos (%)"
        numeric="decimal"
        value={floorText}
        onChange={setFloorText}
        hint="Lo vendido con menos margen no da puntos. Lo fiado da puntos cuando se paga."
      />
      {!isOwner && <Field label="PIN del dueño" type="password" numeric="integer" value={pin} onChange={setPin} maxLength={8} />}
      <Message text={message} />
      <div className="order-actions">
        <button type="submit" className="button button-primary" disabled={isBusy}>
          Guardar reglas
        </button>
      </div>
    </form>
  );
}

function ReportTab({ api }: { readonly api: ClubApi }): ReactElement {
  const [report, setReport] = useState<ClubReport | null>(null);
  useEffect(() => {
    let isCurrent = true;
    api
      .report()
      .then((found) => isCurrent && setReport(found))
      .catch(() => isCurrent && setReport({ memberCount: 0, outstandingPoints: 0, liabilityCents: 0, members: [] }));
    return () => {
      isCurrent = false;
    };
  }, [api]);
  if (report === null) {
    return <p className="empty">Cargando…</p>;
  }
  return (
    <>
      <p className="club-balance" aria-label="Resumen del club">
        <strong>{report.memberCount}</strong> miembros · {describePoints(report.outstandingPoints)} sin usar · se deben{' '}
        <strong>{formatCents(report.liabilityCents)}</strong> en puntos
      </p>
      {report.members.length > 0 && (
        <table className="customer-history" aria-label="Ventas por miembro">
          <thead>
            <tr>
              <th>Maestro</th>
              <th>Oficio</th>
              <th>Lista</th>
              <th>Ventas</th>
              <th>Importe</th>
              <th>Puntos</th>
            </tr>
          </thead>
          <tbody>
            {report.members.map((row) => (
              <tr key={row.customerId}>
                <td>{row.name}</td>
                <td>{row.trade ?? ''}</td>
                <td>{row.priceListName ?? 'Precio público'}</td>
                <td>{row.saleCount}</td>
                <td>{formatCents(row.salesCents)}</td>
                <td>{row.balancePoints}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
