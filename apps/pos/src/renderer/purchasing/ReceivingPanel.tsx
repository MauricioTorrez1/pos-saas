import { formatCents, formatUnitPriceE4, MoneyError, parseCents, parseQuantity, type Unit } from '@pos-saas/money';
import { useEffect, useRef, useState, type ChangeEvent, type KeyboardEvent, type ReactElement } from 'react';

import {
  addToLines,
  lineCostWithVatE6,
  MAX_SCAN_COUNT,
  otherInvoiceAmountCents,
  readScan,
  receiveEverythingOrdered,
  receivingTotals,
  startingCostE6,
  vatCentsOf,
  type FinishedReceipt,
  type ReceivingApi,
  type ReceivingDraft,
  type ReceivingDraftContent,
  type ReceivingLine,
  type ReceivingProduct,
} from '../../shared/fast-receiving';
import type { PosApi } from '../../shared/pos-api';
import { costWithoutTaxE6, type PricingApi } from '../../shared/pricing';
import { formatUnitCost, readUnitCost, unitCostText, type ProductAdminApi } from '../../shared/product-admin';
import { costChangeBasisPoints, MAX_DOCUMENT_FOLIO_LENGTH } from '../../shared/purchase-receipt';
import { formatFolio, orderLineCents } from '../../shared/supplier-order';
import { describeRefusal as describePriceRefusal } from '../pricing/PriceChangeDialog';
import { readNewPrice } from '../pricing/price-input';
import { NewProductDialog } from '../products/NewProductDialog';
import { newProductFormFor } from '../products/product-form';
import { formatQuantity, unitLabel } from '../sale/format';
import { describeTraceProblem, EMPTY_TRACE, readTypedTrace, TraceInputs, type TypedTrace } from './trace-input';
import { Field, Message, useAction } from '../ui/form-parts';
import { keepNumeric } from '../ui/numeric';
import { useWindowKeys } from '../ui/use-window-keys';
import { readCfdi } from './cfdi-invoice';
import { describeRefusal, quantityInputText } from './order-form';

/** How long the panel waits after the last change before it saves the draft. */
const SAVE_DELAY_MS = 500;

/** One unit, in thousandths: what `+` and `−` change. */
const ONE_UNIT_MILLI = 1_000;

/** Which box of a line is being typed in. */
type LineField = 'quantity' | 'withoutVat' | 'withVat';

/** The text of the box being typed in, kept as typed until the box loses the focus. */
interface Editing {
  readonly productId: string;
  readonly field: LineField;
  readonly text: string;
}

/** A code nobody knows, waiting for the owner to link it or to create the product. */
interface UnknownCode {
  readonly code: string;
  readonly addMilli: number;
  /** The cost the invoice gave it, when it came from an invoice. */
  readonly unitCostE6: number | null;
}

/** Several products to pick from, for a code they share or for words of a name. */
interface Choosing {
  readonly products: readonly ReceivingProduct[];
  readonly countMilli: number;
}

let soundContext: AudioContext | null = null;

/**
 * Plays a short high tone when a scan was found and a low longer one when it was not. The sound is a help, never a
 * requirement: a register without audio keeps working.
 *
 * @param isFound whether the code was found
 */
function beep(isFound: boolean): void {
  if (typeof window.AudioContext !== 'function') {
    return;
  }
  try {
    soundContext ??= new window.AudioContext();
    const oscillator = soundContext.createOscillator();
    const gain = soundContext.createGain();
    oscillator.frequency.value = isFound ? 1_400 : 320;
    gain.gain.value = 0.08;
    oscillator.connect(gain).connect(soundContext.destination);
    oscillator.start();
    oscillator.stop(soundContext.currentTime + (isFound ? 0.07 : 0.25));
  } catch {
    // No audio device: the highlight of the line still says what happened.
  }
}

/**
 * Reads how many times a scan counts («12*», «2.5*») into thousandths of the unit of the product, times what one scan adds.
 *
 * @param countText the count as typed
 * @param unitsPerScanMilli what one scan adds: one unit, or the pieces of a package
 * @param unit the unit of the product
 * @returns the quantity to add, or the problem in Spanish
 */
export function scanQuantity(countText: string, unitsPerScanMilli: number, unit: Unit): { readonly ok: true; readonly milli: number } | { readonly ok: false; readonly problem: string } {
  const countMilli = parseQuantity(countText, 'meter').milli;
  if (countMilli === 0 || countMilli > MAX_SCAN_COUNT * ONE_UNIT_MILLI) {
    return { ok: false, problem: `La cantidad antes de * va de 1 a ${MAX_SCAN_COUNT.toLocaleString('en-US')}.` };
  }
  const milli = (countMilli * unitsPerScanMilli) / ONE_UNIT_MILLI;
  if (!Number.isInteger(milli) || (unit === 'piece' && milli % ONE_UNIT_MILLI !== 0)) {
    return { ok: false, problem: 'Las piezas van enteras.' };
  }
  return { ok: true, milli };
}

/**
 * Says how what was received compares with what the invoice says.
 *
 * @param invoiceCents what the invoice says, or null when it was not typed
 * @param receivedCents what the lines add up to
 * @returns «Coincide», the difference in words, or null with nothing to compare
 */
export function compareWithInvoice(invoiceCents: number | null, receivedCents: number): { readonly text: string; readonly matches: boolean } | null {
  if (invoiceCents === null) {
    return null;
  }
  const difference = receivedCents - invoiceCents;
  if (difference === 0) {
    return { text: 'Coincide con la factura.', matches: true };
  }
  return { text: `Lo recibido suma ${formatCents(Math.abs(difference))} ${difference > 0 ? 'más' : 'menos'} que la factura.`, matches: false };
}

/**
 * The change of a cost against the last one, as the panel shows it.
 *
 * @param previousCostE6 the last cost of the product, or null
 * @param unitCostE6 the cost of this receipt, or null
 * @returns the change in words and whether it went up, or null with nothing to compare
 */
export function costChange(previousCostE6: number | null, unitCostE6: number | null): { readonly text: string; readonly direction: 'up' | 'down' | 'same' } | null {
  if (previousCostE6 === null || previousCostE6 === 0 || unitCostE6 === null) {
    return null;
  }
  const basisPoints = costChangeBasisPoints(previousCostE6, unitCostE6);
  if (basisPoints === 0) {
    return { text: 'Igual', direction: 'same' };
  }
  return { text: `${basisPoints > 0 ? '▲ +' : '▼ −'}${(Math.abs(basisPoints) / 100).toFixed(2)} %`, direction: basisPoints > 0 ? 'up' : 'down' };
}

/**
 * Writes a price in ten-thousandths of a peso as the text of its box: at least two decimals, and the other two only when
 * the price has them. Integers only.
 *
 * @param unitPriceE4 the price with VAT, in ten-thousandths of a peso
 * @returns the price as typed, such as «12.50» or «3.1416»
 */
export function priceInputText(unitPriceE4: number): string {
  const pesos = Math.floor(unitPriceE4 / 10_000);
  const fraction = String(unitPriceE4 % 10_000).padStart(4, '0').replace(/0{1,2}$/, '');
  return `${pesos}.${fraction}`;
}

/** What the lot or serials of a saved line look like typed again, when a draft is opened. */
function typedTraceOf(line: ReceivingLine): TypedTrace {
  const lot = line.lots?.[0];
  return { lotCode: lot?.code ?? '', expiresOn: lot?.expiresOn ?? '', serials: (line.serials ?? []).join('\n') };
}

/**
 * Puts on each line the lot or serials typed for it, with the quantity that arrives now (F4-16, F4-17).
 *
 * @param lines the lines of the panel
 * @param typed what was typed, by product
 * @returns the lines to save, or the first problem in Spanish
 */
export function applyTypedTraces(lines: readonly ReceivingLine[], typed: Readonly<Record<string, TypedTrace>>): { readonly ok: true; readonly lines: ReceivingLine[] } | { readonly ok: false; readonly problem: string } {
  const traced: ReceivingLine[] = [];
  for (const line of lines) {
    const { lots: _lots, serials: _serials, ...plain } = line;
    const reading = readTypedTrace(line.tracking, typed[line.productId] ?? EMPTY_TRACE, line.quantityMilli);
    if (!reading.ok) {
      return { ok: false, problem: `${line.name}: ${reading.problem}` };
    }
    const { ok: _ok, ...trace } = reading;
    traced.push(line.quantityMilli === 0 ? plain : { ...plain, ...trace });
  }
  return { ok: true, lines: traced };
}

function centsText(cents: number | null): string {
  return cents === null ? '' : (cents / 100).toFixed(2);
}

function readCentsText(text: string): number | null | 'invalid' {
  if (text.trim() === '') {
    return null;
  }
  try {
    return parseCents(text.trim());
  } catch {
    return 'invalid';
  }
}

interface ReceivingPanelProps {
  readonly api: ReceivingApi;
  readonly draft: ReceivingDraft;
  /** The owner needs no PIN, and a cashier has to type the one of an owner to link a code or to finish. */
  readonly isOwner: boolean;
  /** To create a product for a code nobody knows; without them the panel only offers linking. */
  readonly posApi?: PosApi;
  readonly productApi?: ProductAdminApi;
  /** To change the sale price of a line, through the same change of price as F10 (E1-81); without it the price is only shown. */
  readonly pricingApi?: PricingApi;
  /** Called once the receipts are recorded. */
  readonly onFinished: (receipts: readonly FinishedReceipt[]) => void;
  /** Called after the draft is saved, to go back to the list of receipts. */
  readonly onLeave: () => void;
}

/**
 * The fast receiving panel (E1-77, ADR 0111). The box of the code always has the keyboard: each scan adds one (or the pieces
 * of a package), `12*code` adds twelve, and `+` and `−` change the line just scanned. Each line compares its cost with and
 * without VAT, and the last cost of the product; the totals compare with the invoice. Everything is saved as a draft while
 * the person works, and finishing records it as the receipts of F2-13.
 *
 * @param props.api bridge of the panel
 * @param props.draft the receipt in progress
 * @param props.isOwner whether the person at the register is the owner
 * @param props.posApi bridge of the register, to create a product
 * @param props.productApi bridge of the products, to create a product
 * @param props.pricingApi bridge of the prices, to change the sale price of a line
 * @param props.onFinished called with the receipts once they are recorded
 * @param props.onLeave called after saving, to go back
 * @returns the panel, to put inside a dialog
 */
export function ReceivingPanel({ api, draft, isOwner, posApi, productApi, pricingApi, onFinished, onLeave }: ReceivingPanelProps): ReactElement {
  const [content, setContent] = useState<ReceivingDraftContent>({
    lines: draft.lines,
    documentFolio: draft.documentFolio,
    documentSubtotalCents: draft.documentSubtotalCents,
    invoiceTotalCents: draft.invoiceTotalCents,
  });
  const [code, setCode] = useState('');
  const [selected, setSelected] = useState<number | null>(null);
  const [flash, setFlash] = useState(0);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [subtotalText, setSubtotalText] = useState(centsText(draft.documentSubtotalCents));
  const [totalText, setTotalText] = useState(centsText(draft.invoiceTotalCents));
  const [choosing, setChoosing] = useState<Choosing | null>(null);
  const [unknown, setUnknown] = useState<UnknownCode | null>(null);
  const [linkSearch, setLinkSearch] = useState('');
  const [linkOptions, setLinkOptions] = useState<readonly ReceivingProduct[]>([]);
  const [isCreating, setIsCreating] = useState(false);
  const [unmatched, setUnmatched] = useState<readonly UnknownCode[]>([]);
  const [pin, setPin] = useState('');
  const [traces, setTraces] = useState<Record<string, TypedTrace>>(() => Object.fromEntries(draft.lines.map((line) => [line.productId, typedTraceOf(line)])));
  /** The sale price being typed in a line, kept as typed until it is saved with Enter or by leaving the box. */
  const [pricing, setPricing] = useState<{ readonly productId: string; readonly text: string } | null>(null);
  const [saveState, setSaveState] = useState<'saved' | 'saving' | 'gone'>('saved');
  const { isBusy, message, setMessage, run } = useAction();
  const codeRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const rowRefs = useRef(new Map<string, HTMLTableRowElement>());
  const isFirstContent = useRef(true);

  const pinRequest = isOwner || pin === '' ? {} : { ownerPin: pin };
  const totals = receivingTotals(content.lines);
  const selectedLine = selected === null ? undefined : content.lines[selected];

  useEffect(() => {
    if (isFirstContent.current) {
      isFirstContent.current = false;
      return;
    }
    setSaveState('saving');
    const timer = setTimeout(() => {
      void api.saveDraft({ draftId: draft.id, content }).then((result) => setSaveState(result.status === 'saved' ? 'saved' : 'gone'));
    }, SAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [content]);

  useEffect(() => {
    const row = selectedLine === undefined ? undefined : rowRefs.current.get(selectedLine.productId);
    if (row !== undefined && typeof row.scrollIntoView === 'function') {
      row.scrollIntoView({ block: 'nearest' });
    }
  }, [flash]);

  const focusCode = (): void => codeRef.current?.focus();

  const addProduct = (product: ReceivingProduct, addMilli: number, unitCostE6: number | null = null): void => {
    setContent((previous) => {
      const added = addToLines(previous.lines, product, addMilli, startingCostE6(product));
      setSelected(added.index);
      const lines = unitCostE6 === null ? added.lines : added.lines.map((line, index) => (index === added.index ? { ...line, unitCostE6 } : line));
      return { ...previous, lines };
    });
    setFlash((count) => count + 1);
    beep(true);
  };

  const scan = (): void => {
    const reading = readScan(code);
    if (reading === null) {
      setMessage('Escanea o escribe un código. Para varias piezas: 12*código.');
      return;
    }
    run(async () => {
      const result = await api.lookup({ supplierId: draft.supplierId, text: reading.code });
      setCode('');
      if (result.status === 'unknown') {
        beep(false);
        const quantity = scanQuantity(reading.countText, ONE_UNIT_MILLI, 'meter');
        setUnknown({ code: reading.code, addMilli: quantity.ok ? quantity.milli : ONE_UNIT_MILLI, unitCostE6: null });
        setLinkSearch('');
        setLinkOptions([]);
        return;
      }
      if (result.status === 'choose') {
        setChoosing({ products: result.products, countMilli: parseQuantity(reading.countText, 'meter').milli });
        return;
      }
      const quantity = scanQuantity(reading.countText, result.unitsPerScanMilli, result.product.unit);
      if (!quantity.ok) {
        beep(false);
        setMessage(quantity.problem);
        return;
      }
      addProduct(result.product, quantity.milli);
      focusCode();
    });
  };

  const choose = (product: ReceivingProduct): void => {
    if (choosing === null) {
      return;
    }
    const milli = product.unit === 'piece' ? Math.max(ONE_UNIT_MILLI, Math.round(choosing.countMilli / ONE_UNIT_MILLI) * ONE_UNIT_MILLI) : choosing.countMilli;
    addProduct(product, milli);
    setChoosing(null);
    focusCode();
  };

  const changeLine = (index: number, change: (line: ReceivingLine) => ReceivingLine): void =>
    setContent((previous) => ({ ...previous, lines: previous.lines.map((line, position) => (position === index ? change(line) : line)) }));

  const adjustSelected = (deltaMilli: number): void => {
    if (selected === null || selectedLine === undefined) {
      return;
    }
    changeLine(selected, (line) => ({ ...line, quantityMilli: Math.max(0, line.quantityMilli + deltaMilli) }));
    setFlash((count) => count + 1);
  };

  const handleCodeKey = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter') {
      event.preventDefault();
      scan();
      return;
    }
    if (code !== '') {
      return;
    }
    if (event.key === '+') {
      event.preventDefault();
      adjustSelected(ONE_UNIT_MILLI);
    } else if (event.key === '-') {
      event.preventDefault();
      adjustSelected(-ONE_UNIT_MILLI);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const last = content.lines.length - 1;
      if (last >= 0) {
        setSelected((current) => (current === null ? 0 : Math.min(last, Math.max(0, current + (event.key === 'ArrowDown' ? 1 : -1)))));
      }
    }
  };

  const typeInLine = (index: number, line: ReceivingLine, field: LineField, text: string): void => {
    setEditing({ productId: line.productId, field, text });
    if (field === 'quantity') {
      try {
        const milli = text.trim() === '' ? 0 : parseQuantity(text.trim(), line.unit).milli;
        changeLine(index, (current) => ({ ...current, quantityMilli: milli }));
      } catch {
        // Kept as typed and marked: the stored quantity changes once the text is a quantity of the unit.
      }
      return;
    }
    if (text.trim() === '') {
      changeLine(index, (current) => ({ ...current, unitCostE6: null }));
      return;
    }
    const cost = readUnitCost(text);
    if (cost.ok) {
      const withoutVat = field === 'withoutVat' ? cost.unitCostE6 : costWithoutTaxE6(cost.unitCostE6, line.taxRate);
      changeLine(index, (current) => ({ ...current, unitCostE6: withoutVat }));
    }
  };

  const boxText = (line: ReceivingLine, field: LineField): string => {
    if (editing !== null && editing.productId === line.productId && editing.field === field) {
      return editing.text;
    }
    if (field === 'quantity') {
      return line.quantityMilli === 0 ? '' : quantityInputText(line.quantityMilli, line.unit);
    }
    const cost = field === 'withoutVat' ? line.unitCostE6 : lineCostWithVatE6(line);
    return cost === null ? '' : unitCostText(cost);
  };

  const isBoxInvalid = (line: ReceivingLine, field: LineField): boolean => {
    if (editing === null || editing.productId !== line.productId || editing.field !== field || editing.text.trim() === '') {
      return false;
    }
    if (field !== 'quantity') {
      return !readUnitCost(editing.text).ok;
    }
    try {
      parseQuantity(editing.text.trim(), line.unit);
      return false;
    } catch (error) {
      return error instanceof MoneyError || error instanceof RangeError;
    }
  };

  // Typing one amount of the invoice writes the other (E1-81). The other one is only written again when this one changes, so
  // what was typed by hand stays until the person edits the box beside it.
  const changeInvoiceAmount = (text: string, field: 'documentSubtotalCents' | 'invoiceTotalCents'): void => {
    const isSubtotal = field === 'documentSubtotalCents';
    (isSubtotal ? setSubtotalText : setTotalText)(text);
    const cents = readCentsText(text);
    if (cents === 'invalid') {
      return;
    }
    const other = cents === null ? null : otherInvoiceAmountCents(cents, isSubtotal ? 'subtotal' : 'total', content.lines);
    (isSubtotal ? setTotalText : setSubtotalText)(centsText(other));
    setContent((previous) => ({ ...previous, documentSubtotalCents: isSubtotal ? cents : other, invoiceTotalCents: isSubtotal ? other : cents }));
  };

  // The sale price goes through the change of price of F10, so the log, the history of prices and the sync are the same.
  const savePrice = (line: ReceivingLine): void => {
    if (pricing === null || pricing.productId !== line.productId || pricingApi === undefined) {
      return;
    }
    const typed = pricing.text;
    const reading = readNewPrice(typed);
    if (!reading.ok) {
      setMessage(`${line.name}: ${reading.message}`);
      return;
    }
    setPricing(null);
    if (reading.unitPriceE4 === line.unitPriceE4) {
      return;
    }
    run(async () => {
      const result = await pricingApi.changePrice({ productId: line.productId, previousUnitPriceE4: line.unitPriceE4, newUnitPriceE4: reading.unitPriceE4, ...pinRequest });
      if (result.status === 'changed' || result.status === 'stale') {
        const unitPriceE4 = result.product.unitPriceE4;
        setContent((previous) => ({ ...previous, lines: previous.lines.map((current) => (current.productId === line.productId ? { ...current, unitPriceE4 } : current)) }));
      }
      if (result.status === 'changed') {
        setMessage(`Precio de ${line.name}: ${formatUnitPriceE4(result.previousUnitPriceE4)} → ${formatUnitPriceE4(result.product.unitPriceE4)}.`);
        return;
      }
      if (result.status !== 'stale') {
        setPricing({ productId: line.productId, text: typed });
      }
      setMessage(`${line.name}: ${describePriceRefusal(result)}`);
    });
  };

  const receiveEverything = (): void => {
    if (draft.orderId === null) {
      return;
    }
    setContent((previous) => ({ ...previous, lines: receiveEverythingOrdered(previous.lines) }));
    setMessage(null);
    focusCode();
  };

  const importInvoice = (event: ChangeEvent<HTMLInputElement>): void => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file === undefined) {
      return;
    }
    run(async () => {
      const invoice = readCfdi(await file.text());
      if (invoice === null) {
        setMessage('Ese archivo no es una factura XML (CFDI) que se pueda leer.');
        return;
      }
      const missing: UnknownCode[] = [];
      let loaded = 0;
      for (const concept of invoice.concepts) {
        const result = concept.code === null ? { status: 'unknown' as const } : await api.lookup({ supplierId: draft.supplierId, text: concept.code });
        if (result.status === 'found') {
          addProduct(result.product, (concept.quantityMilli * result.unitsPerScanMilli) / ONE_UNIT_MILLI, concept.unitCostE6);
          loaded += 1;
        } else {
          missing.push({ code: concept.code ?? concept.description, addMilli: concept.quantityMilli, unitCostE6: concept.unitCostE6 });
        }
      }
      setContent((previous) => ({ ...previous, documentFolio: invoice.folio.slice(0, MAX_DOCUMENT_FOLIO_LENGTH), documentSubtotalCents: invoice.subtotalCents, invoiceTotalCents: invoice.totalCents }));
      setSubtotalText(centsText(invoice.subtotalCents));
      setTotalText(centsText(invoice.totalCents));
      setUnmatched(missing);
      setMessage(`Factura ${invoice.folio || 'sin folio'}: ${loaded} de ${invoice.concepts.length} conceptos cargados.${missing.length > 0 ? ' Liga los que faltan abajo.' : ''}`);
    });
  };

  const searchToLink = (): void => {
    if (linkSearch.trim() === '') {
      return;
    }
    run(async () => {
      const result = await api.lookup({ supplierId: draft.supplierId, text: linkSearch });
      setLinkOptions(result.status === 'found' ? [result.product] : result.status === 'choose' ? result.products : []);
      if (result.status === 'unknown') {
        setMessage('No encontramos ese producto. Prueba con otra palabra del nombre o créalo.');
      }
    });
  };

  const closeUnknown = (): void => {
    setUnknown(null);
    setLinkOptions([]);
    setLinkSearch('');
    focusCode();
  };

  const takeUnknown = (product: ReceivingProduct): void => {
    if (unknown === null) {
      return;
    }
    addProduct(product, product.unit === 'piece' ? Math.max(ONE_UNIT_MILLI, Math.round(unknown.addMilli / ONE_UNIT_MILLI) * ONE_UNIT_MILLI) : unknown.addMilli, unknown.unitCostE6);
    setUnmatched((previous) => previous.filter((item) => item.code !== unknown.code));
    closeUnknown();
  };

  const link = (product: ReceivingProduct): void => {
    if (unknown === null) {
      return;
    }
    run(async () => {
      const result = await api.linkCode({ supplierId: draft.supplierId, productId: product.productId, code: unknown.code, ...pinRequest });
      if (result.status === 'linked') {
        setMessage(`Listo. «${unknown.code}» quedó ligado a ${result.product.name}.`);
        takeUnknown(result.product);
      } else if (result.status === 'supplier_not_found' || result.status === 'product_not_found') {
        setMessage('Ya no existe ese producto o ese proveedor.');
      } else {
        setMessage(describeRefusal(result));
      }
    });
  };

  const takeCreated = (productId: string): void => {
    setIsCreating(false);
    if (unknown === null) {
      return;
    }
    run(async () => {
      const found = await api.lookup({ supplierId: draft.supplierId, text: unknown.code });
      if (found.status === 'found' && found.product.productId === productId) {
        takeUnknown(found.product);
        return;
      }
      const linked = await api.linkCode({ supplierId: draft.supplierId, productId, code: unknown.code, ...pinRequest });
      if (linked.status === 'linked') {
        takeUnknown(linked.product);
      } else {
        setMessage('El producto quedó creado, pero no se pudo ligar el código. Búscalo por su nombre.');
      }
    });
  };

  const discardLine = (index: number): void => {
    setContent((previous) => ({ ...previous, lines: previous.lines.filter((_line, position) => position !== index) }));
    setSelected(null);
    focusCode();
  };

  const leave = (): void => {
    run(async () => {
      await api.saveDraft({ draftId: draft.id, content });
      onLeave();
    });
  };

  const finish = (): void => {
    if (subtotalText !== '' && readCentsText(subtotalText) === 'invalid') {
      setMessage('Revisa el subtotal de la factura: pesos con hasta 2 decimales, sin signo ni comas.');
      return;
    }
    if (!isOwner && pin === '') {
      setMessage('Pídele al dueño que escriba su PIN para terminar.');
      return;
    }
    const traced = applyTypedTraces(content.lines, traces);
    if (!traced.ok) {
      setMessage(traced.problem);
      return;
    }
    run(async () => {
      const saved = await api.saveDraft({ draftId: draft.id, content: { ...content, lines: traced.lines } });
      if (saved.status === 'not_found') {
        setMessage('Esta recepción ya no existe: alguien la terminó o la descartó.');
        return;
      }
      const result = await api.finish({ draftId: draft.id, ...pinRequest });
      setPin('');
      switch (result.status) {
        case 'finished':
          onFinished(result.receipts);
          return;
        case 'empty':
          setMessage('Escanea o escribe lo que llegó de al menos un producto.');
          return;
        case 'missing_cost':
          setMessage(`Falta el costo de ${result.productName}.`);
          return;
        case 'order_not_open':
          setMessage('El pedido ya no está abierto para recibir. Sal y empieza otra recepción.');
          return;
        case 'not_found':
          setMessage('Esta recepción ya no existe: alguien la terminó o la descartó.');
          return;
        case 'trace_problem':
          setMessage(describeTraceProblem(result.productName, result.problem));
          return;
        default:
          setMessage(describeRefusal(result));
      }
    });
  };

  const escape = (): void => {
    if (isCreating) {
      return;
    }
    if (choosing !== null) {
      setChoosing(null);
      focusCode();
    } else if (unknown !== null) {
      closeUnknown();
    } else {
      leave();
    }
  };

  useWindowKeys(
    {
      F2: isCreating ? undefined : finish,
      F4: isCreating || draft.orderId === null ? undefined : receiveEverything,
      F6: isCreating ? undefined : () => fileRef.current?.click(),
      Escape: escape,
    },
    isBusy,
  );

  const subtotalCheck = compareWithInvoice(content.documentSubtotalCents, totals.subtotalCents);
  const totalCheck = compareWithInvoice(content.invoiceTotalCents, totals.totalCents);
  const title = draft.orderFolio === null ? `Recibir sin pedido · ${draft.supplierName}` : `Recibir ${formatFolio(draft.orderFolio)} · ${draft.supplierName}`;

  return (
    <>
      <h2 id="order-title">{title}</h2>
      <div className="receiving-scan">
        <label className="payment-field">
          <span>Código, código del proveedor o nombre</span>
          <input
            ref={codeRef}
            aria-label="Código para recibir"
            autoFocus
            autoComplete="off"
            spellCheck={false}
            maxLength={70}
            value={code}
            placeholder="Escanea · 12*código · + y − cambian el renglón marcado"
            onChange={(event) => setCode(event.target.value)}
            onKeyDown={handleCodeKey}
          />
        </label>
        <p className="receiving-save" aria-live="polite">
          {saveState === 'saving' ? 'Guardando…' : saveState === 'saved' ? 'Guardado' : 'Esta recepción ya no existe'}
        </p>
      </div>

      {choosing !== null && (
        <div className="receiving-choice" role="region" aria-label="Elige el producto">
          <p>¿Cuál producto es?</p>
          <ul className="cash-actions">
            {choosing.products.map((product) => (
              <li key={product.productId}>
                <button type="button" className="button" onClick={() => choose(product)}>
                  {product.name}
                  {product.supplierCode !== null && <small> · {product.supplierCode}</small>}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {unknown !== null && (
        <div className="receiving-choice" role="region" aria-label="Código desconocido">
          <p>
            No encontramos «{unknown.code}». Lígalo a un producto (queda como código de {draft.supplierName}) o crea el producto.
          </p>
          <Field label="Buscar el producto para ligar el código" value={linkSearch} onChange={setLinkSearch} onEnter={searchToLink} autoFocus maxLength={60} />
          {linkOptions.length > 0 && (
            <ul className="cash-actions">
              {linkOptions.map((product) => (
                <li key={product.productId}>
                  <button type="button" className="button" disabled={isBusy} onClick={() => link(product)}>
                    Ligar a {product.name}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="payment-actions">
            <button type="button" className="button" onClick={closeUnknown}>
              Cancelar <kbd>Esc</kbd>
            </button>
            {posApi !== undefined && productApi !== undefined && (
              <button type="button" className="button" onClick={() => setIsCreating(true)}>
                Crear producto nuevo
              </button>
            )}
          </div>
        </div>
      )}

      <div className="receiving-table">
        <table className="order-lines" aria-label="Lo que llega">
          <thead>
            <tr>
              <th scope="col">Producto</th>
              <th scope="col">Pedido</th>
              <th scope="col">Ya llegó</th>
              <th scope="col">Llega ahora</th>
              <th scope="col">Costo s/IVA</th>
              <th scope="col">Costo c/IVA</th>
              <th scope="col">Costo anterior s/IVA</th>
              <th scope="col">Importe c/IVA</th>
              <th scope="col">Existencia</th>
              <th scope="col">Precio de venta c/IVA</th>
              <th scope="col">
                <span className="visually-hidden">Quitar</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {content.lines.map((line, index) => {
              const change = costChange(line.previousCostE6, line.unitCostE6);
              const lineCents = line.unitCostE6 === null || line.quantityMilli === 0 ? null : orderLineCents(line.unitCostE6, line.quantityMilli);
              const isSelected = index === selected;
              return (
                <tr
                  key={line.productId}
                  ref={(row) => {
                    if (row === null) {
                      rowRefs.current.delete(line.productId);
                    } else {
                      rowRefs.current.set(line.productId, row);
                    }
                  }}
                  aria-label={line.name}
                  aria-selected={isSelected}
                  className={isSelected ? `receiving-line-selected receiving-flash-${flash % 2}` : undefined}
                  onClick={() => setSelected(index)}
                >
                  <td>
                    {line.name}
                    <small>{[line.supplierCode, line.barcode].filter((part) => part !== null).join(' · ') || 'Sin código'}</small>
                  </td>
                  <td>{line.orderedMilli === 0 ? (draft.orderId === null ? '—' : 'No pedido') : formatQuantity({ milli: line.orderedMilli, unit: line.unit })}</td>
                  <td>{line.alreadyReceivedMilli === 0 ? '—' : formatQuantity({ milli: line.alreadyReceivedMilli, unit: line.unit })}</td>
                  <td>
                    <input
                      className="order-input"
                      aria-label={`Llega de ${line.name}`}
                      aria-invalid={isBoxInvalid(line, 'quantity') ? true : undefined}
                      inputMode="decimal"
                      autoComplete="off"
                      maxLength={12}
                      value={boxText(line, 'quantity')}
                      onChange={(event) => typeInLine(index, line, 'quantity', keepNumeric(event.target.value, 'decimal'))}
                      onBlur={() => setEditing(null)}
                    />{' '}
                    {unitLabel(line.unit)}
                    <TraceInputs
                      tracking={line.tracking}
                      productName={line.name}
                      typed={traces[line.productId] ?? EMPTY_TRACE}
                      onChange={(patch) => setTraces((previous) => ({ ...previous, [line.productId]: { ...(previous[line.productId] ?? EMPTY_TRACE), ...patch } }))}
                    />
                    {line.orderedMilli > 0 && line.quantityMilli + line.alreadyReceivedMilli !== line.orderedMilli && line.quantityMilli > 0 && (
                      <small className="receiving-difference">{line.quantityMilli + line.alreadyReceivedMilli > line.orderedMilli ? 'De más' : 'Falta'}</small>
                    )}
                  </td>
                  <td>
                    <input
                      className="order-input"
                      aria-label={`Costo sin IVA de ${line.name}`}
                      aria-invalid={isBoxInvalid(line, 'withoutVat') ? true : undefined}
                      inputMode="decimal"
                      autoComplete="off"
                      maxLength={16}
                      placeholder="Sin costo"
                      value={boxText(line, 'withoutVat')}
                      onChange={(event) => typeInLine(index, line, 'withoutVat', keepNumeric(event.target.value, 'decimal'))}
                      onBlur={() => setEditing(null)}
                    />
                    {line.orderCostE6 !== null && <small>Pedido a {formatUnitCost(line.orderCostE6)}</small>}
                  </td>
                  <td>
                    <input
                      className="order-input"
                      aria-label={`Costo con IVA de ${line.name}`}
                      aria-invalid={isBoxInvalid(line, 'withVat') ? true : undefined}
                      inputMode="decimal"
                      autoComplete="off"
                      maxLength={16}
                      placeholder="Sin costo"
                      value={boxText(line, 'withVat')}
                      onChange={(event) => typeInLine(index, line, 'withVat', keepNumeric(event.target.value, 'decimal'))}
                      onBlur={() => setEditing(null)}
                    />
                    <small>{line.taxRate.factor === 'exempt' || line.taxRate.rateBp === 0 ? 'Sin IVA' : `IVA ${line.taxRate.rateBp / 100} %`}</small>
                  </td>
                  <td>
                    {line.previousCostE6 === null ? '—' : formatUnitCost(line.previousCostE6)}
                    {change !== null && (
                      <small className={`receiving-cost-${change.direction}`} aria-label={`Cambio de costo de ${line.name}`}>
                        {change.text}
                      </small>
                    )}
                  </td>
                  <td className="order-amount">{lineCents === null ? '—' : formatCents(lineCents + vatCentsOf(lineCents, line.taxRate))}</td>
                  <td aria-label={`Existencia de ${line.name}`}>
                    {formatQuantity({ milli: line.stockMilli, unit: line.unit })}
                    {line.quantityMilli > 0 && <small>Quedará en {formatQuantity({ milli: line.stockMilli + line.quantityMilli, unit: line.unit })}</small>}
                  </td>
                  <td>
                    {pricingApi === undefined ? (
                      formatUnitPriceE4(line.unitPriceE4)
                    ) : (
                      <input
                        className="order-input"
                        aria-label={`Precio de venta de ${line.name}`}
                        inputMode="decimal"
                        autoComplete="off"
                        maxLength={14}
                        value={pricing !== null && pricing.productId === line.productId ? pricing.text : priceInputText(line.unitPriceE4)}
                        onChange={(event) => setPricing({ productId: line.productId, text: keepNumeric(event.target.value, 'decimal') })}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') {
                            event.preventDefault();
                            event.stopPropagation();
                            savePrice(line);
                          }
                        }}
                        onBlur={() => savePrice(line)}
                      />
                    )}
                  </td>
                  <td>
                    {line.orderedMilli === 0 && (
                      <button type="button" className="button" tabIndex={-1} aria-label={`Quitar ${line.name}`} onClick={() => discardLine(index)}>
                        ×
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {content.lines.length === 0 && <p>Escanea el primer producto que llegó.</p>}
      </div>

      {unmatched.length > 0 && (
        <div className="receiving-choice" role="region" aria-label="Conceptos sin ligar">
          <p>Estos conceptos de la factura no se encontraron:</p>
          <ul className="cash-actions">
            {unmatched.map((item) => (
              <li key={item.code}>
                <button type="button" className="button" onClick={() => setUnknown(item)}>
                  Ligar «{item.code}»
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="receiving-totals" aria-label="Totales de lo recibido">
        <p>
          Subtotal s/IVA <strong>{formatCents(totals.subtotalCents)}</strong> · IVA <strong>{formatCents(totals.vatCents)}</strong> · Total c/IVA <strong>{formatCents(totals.totalCents)}</strong>
          {totals.linesWithoutCost > 0 && <span className="receiving-cost-up"> · {totals.linesWithoutCost} sin costo</span>}
        </p>
      </div>
      <div className="receipt-document">
        <Field label="Folio de la factura (opcional)" value={content.documentFolio} onChange={(text) => setContent((previous) => ({ ...previous, documentFolio: text }))} maxLength={MAX_DOCUMENT_FOLIO_LENGTH} />
        <div>
          <Field
            label="Subtotal de la factura s/IVA"
            numeric="decimal"
            value={subtotalText}
            onChange={(text) => changeInvoiceAmount(text, 'documentSubtotalCents')}
            maxLength={14}
            problem={readCentsText(subtotalText) === 'invalid' ? 'Pesos con hasta 2 decimales.' : undefined}
          />
          {subtotalCheck !== null && (
            <small className={subtotalCheck.matches ? 'receiving-match' : 'receiving-cost-up'} role="status" aria-label="Comparación del subtotal">
              {subtotalCheck.text}
            </small>
          )}
        </div>
        <div>
          <Field
            label="Total de la factura c/IVA"
            numeric="decimal"
            value={totalText}
            onChange={(text) => changeInvoiceAmount(text, 'invoiceTotalCents')}
            maxLength={14}
            problem={readCentsText(totalText) === 'invalid' ? 'Pesos con hasta 2 decimales.' : undefined}
          />
          {totalCheck !== null && (
            <small className={totalCheck.matches ? 'receiving-match' : 'receiving-cost-up'} role="status" aria-label="Comparación del total">
              {totalCheck.text}
            </small>
          )}
        </div>
      </div>
      <input ref={fileRef} type="file" accept=".xml,text/xml,application/xml" aria-label="Factura XML" hidden onChange={importInvoice} />
      {!isOwner && <Field label="PIN del dueño" numeric="integer" value={pin} onChange={setPin} type="password" maxLength={8} />}
      <Message text={message} />
      <div className="payment-actions">
        <button type="button" className="button" tabIndex={-1} onClick={escape}>
          Guardar y salir <kbd>Esc</kbd>
        </button>
        {draft.orderId !== null && (
          <button type="button" className="button" tabIndex={-1} disabled={isBusy} onClick={receiveEverything}>
            Recibir todo lo pedido <kbd>F4</kbd>
          </button>
        )}
        <button type="button" className="button" tabIndex={-1} disabled={isBusy} onClick={() => fileRef.current?.click()}>
          Importar factura XML <kbd>F6</kbd>
        </button>
        <button type="button" className="button button-primary" tabIndex={-1} disabled={isBusy} onClick={finish}>
          Terminar recepción <kbd>F2</kbd>
        </button>
      </div>
      {isCreating && unknown !== null && posApi !== undefined && productApi !== undefined && (
        <NewProductDialog posApi={posApi} productApi={productApi} isOwner={isOwner} initialValues={newProductFormFor(unknown.code, true)} onCreated={(product) => takeCreated(product.id)} onCancel={() => setIsCreating(false)} />
      )}
    </>
  );
}
