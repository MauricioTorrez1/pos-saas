import type { Metadata } from 'next';
import type { StatementSection, StatementTotal } from '@/lib/accounting/accounting-api';
import { failureOf, failureText, formatCents, formatShare, parsePeriod } from '@/lib/accounting/accounting';
import { getAccountingApi } from '@/lib/server';
import { PeriodForm } from '../period-form';

export const metadata: Metadata = { title: 'Estado de resultados' };
export const dynamic = 'force-dynamic';

interface IncomeStatementPageProps {
  searchParams: Promise<{ from?: string; to?: string }>;
}

function SectionRows({ title, section }: { title: string; section: StatementSection }) {
  return (
    <>
      <tr>
        <th scope="row">{title}</th>
        <td className="table__number">{formatCents(section.total.cents)}</td>
        <td className="table__number">{formatShare(section.total.shareBp)}</td>
      </tr>
      {section.accounts.map((account) => (
        <tr key={account.number}>
          <td>
            {account.number} {account.name}
          </td>
          <td className="table__number">{formatCents(account.cents)}</td>
          <td />
        </tr>
      ))}
    </>
  );
}

function TotalRow({ title, total, testId }: { title: string; total: StatementTotal; testId: string }) {
  return (
    <tr data-testid={testId}>
      <th scope="row">
        <strong>{title}</strong>
      </th>
      <td className="table__number">
        <strong>{formatCents(total.cents)}</strong>
      </td>
      <td className="table__number">{formatShare(total.shareBp)}</td>
    </tr>
  );
}

/**
 * The income statement of a period from the journal (F5-13). It is the accounting view of the business: it counts the
 * cost of what was sold at average cost and every entry, also the ones typed by hand, so it may differ from the quick
 * statement of the register (E1-56), which reads the sales directly.
 */
export default async function IncomeStatementPage({ searchParams }: IncomeStatementPageProps) {
  const params = await searchParams;
  const period = parsePeriod(params.from, params.to);
  const result = await (await getAccountingApi()).incomeStatement(period.from, period.to);

  return (
    <>
      <div className="shell__heading">
        <h1>Estado de resultados</h1>
        <p>Ventas, costo y gastos del periodo según las pólizas. Los porcentajes son sobre las ventas netas.</p>
      </div>
      <PeriodForm action="/accounting/income-statement" period={period} />
      {!result.ok ? (
        <p className="notice notice--danger" role="alert">
          {failureText(failureOf(result.status))}
        </p>
      ) : (
        <div className="table-wrap">
          <table className="table" aria-label="Estado de resultados">
            <thead>
              <tr>
                <th>Concepto</th>
                <th className="table__number">Importe</th>
                <th className="table__number">% de ventas</th>
              </tr>
            </thead>
            <tbody>
                <SectionRows title="Ingresos" section={result.data.revenue} />
                <SectionRows title="Devoluciones y descuentos" section={result.data.deductions} />
                <TotalRow title="Ventas netas" total={result.data.netSales} testId="net-sales" />
                <SectionRows title="Costo de venta" section={result.data.costOfSales} />
                <TotalRow title="Utilidad bruta" total={result.data.grossProfit} testId="gross-profit" />
                <SectionRows title="Gastos generales" section={result.data.expenses} />
                <TotalRow title="Utilidad de operación" total={result.data.operatingProfit} testId="operating-profit" />
                <SectionRows title="Gastos financieros" section={result.data.financialExpenses} />
                <SectionRows title="Productos financieros" section={result.data.financialIncome} />
                <SectionRows title="Otros gastos" section={result.data.otherExpenses} />
                <SectionRows title="Otros productos" section={result.data.otherIncome} />
                <TotalRow title="Utilidad antes de impuestos" total={result.data.profitBeforeTax} testId="profit-before-tax" />
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
