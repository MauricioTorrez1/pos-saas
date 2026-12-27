import type { Metadata } from 'next';
import { firstFreeCell, GRID, mapOf } from '@/lib/business/business';
import { getBranchesApi, getBusinessApi, getCoreApi } from '@/lib/server';
import { createStationAction, createTableAction, updateStationAction, updateTableAction } from '../actions';
import { Notices } from '../notices';

export const metadata: Metadata = { title: 'Mesas' };
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

interface TablesPageProps {
  searchParams: Promise<{ branch?: string; q?: string; saved?: string; failed?: string }>;
}

function CellSelect({ name, max, value, label }: { name: string; max: number; value: number; label: string }) {
  return (
    <label className="field">
      <span>{label}</span>
      <select name={name} defaultValue={String(value)}>
        {Array.from({ length: max }, (_, index) => (
          <option key={index} value={index}>
            {index + 1}
          </option>
        ))}
      </select>
    </label>
  );
}

/**
 * The map of the tables of a branch and the kitchen stations (F4-19, ADR 0157). The owner places each table on a grid of
 * 12 columns by 8 rows, and says which station prepares each product; the registers of the branch receive it on their
 * next sync.
 */
export default async function TablesPage({ searchParams }: TablesPageProps) {
  const params = await searchParams;
  const [business, branchesResult] = await Promise.all([getBusinessApi(), (await getBranchesApi()).list()]);
  const branches = branchesResult.ok ? branchesResult.data : [];
  const branch = branches.find((candidate) => candidate.id === params.branch) ?? branches.find((candidate) => candidate.main) ?? branches[0];
  const [tablesResult, stationsResult] = await Promise.all([
    branch === undefined ? null : business.tables(branch.id),
    business.stations(),
  ]);
  const tables = tablesResult?.ok ? tablesResult.data : [];
  const stations = stationsResult.ok ? stationsResult.data : [];
  const map = mapOf(tables);
  const free = firstFreeCell(tables) ?? { x: 0, y: 0 };
  const query = (params.q ?? '').trim();
  const found = query === '' ? [] : await (await getCoreApi()).listProducts(query, 0);
  const products = found !== null && !Array.isArray(found) && found.ok ? found.data.items : [];

  return (
    <>
      <div className="shell__heading">
        <h1>Mesas</h1>
        <p>Acomoda las mesas como están en el local. Una mesa con cuenta abierta en la caja conserva su cuenta aunque la cambies.</p>
      </div>
      <Notices saved={params.saved} failed={params.failed} />
      {branches.length > 1 && (
        <form className="form form--inline" aria-label="Sucursal">
          <label className="field">
            <span>Sucursal</span>
            <select name="branch" defaultValue={branch?.id}>
              {branches.map((candidate) => (
                <option key={candidate.id} value={candidate.id}>
                  {candidate.name}
                </option>
              ))}
            </select>
          </label>
          <button type="submit" className="button button--quiet">
            Ver
          </button>
        </form>
      )}
      {branch === undefined ? (
        <p className="notice notice--danger" role="alert">
          No pudimos leer las sucursales.
        </p>
      ) : (
        <>
          <div
            className="table-map"
            role="grid"
            aria-label={`Mapa de mesas de ${branch.name}`}
            style={{ display: 'grid', gridTemplateColumns: `repeat(${GRID.columns}, minmax(3rem, 1fr))`, gap: '0.25rem' }}
          >
            {map.flatMap((row, y) =>
              row.map((cell, x) => (
                <div key={`${x}-${y}`} role="gridcell" className={cell === null ? 'table-map__cell' : 'table-map__cell table-map__cell--table'} aria-label={cell === null ? `Casilla ${x + 1}, ${y + 1} libre` : `Mesa ${cell.name}`}>
                  {cell === null ? '' : `${cell.name} (${cell.seats})`}
                </div>
              )),
            )}
          </div>

          <form action={createTableAction} className="form form--inline" aria-label="Nueva mesa">
            <input type="hidden" name="branchId" value={branch.id} />
            <label className="field">
              <span>Nombre de la mesa</span>
              <input name="name" maxLength={40} required />
            </label>
            <label className="field">
              <span>Área (opcional)</span>
              <input name="area" maxLength={40} />
            </label>
            <label className="field">
              <span>Lugares</span>
              <input name="seats" type="number" min={1} max={30} defaultValue={4} required />
            </label>
            <CellSelect name="x" max={GRID.columns} value={free.x} label="Columna" />
            <CellSelect name="y" max={GRID.rows} value={free.y} label="Fila" />
            <button type="submit" className="button">
              Agregar mesa
            </button>
          </form>

          <ul className="stack" aria-label="Mesas">
            {tables
              .filter((table) => table.active)
              .map((table) => (
                <li key={table.id} className="panel" data-testid="table-row">
                  <form action={updateTableAction} className="form form--inline" aria-label={`Mesa ${table.name}`}>
                    <input type="hidden" name="id" value={table.id} />
                    <input type="hidden" name="branchId" value={branch.id} />
                    <label className="field">
                      <span>Nombre</span>
                      <input name="name" defaultValue={table.name} maxLength={40} required />
                    </label>
                    <label className="field">
                      <span>Área</span>
                      <input name="area" defaultValue={table.area ?? ''} maxLength={40} />
                    </label>
                    <label className="field">
                      <span>Lugares</span>
                      <input name="seats" type="number" min={1} max={30} defaultValue={table.seats} required />
                    </label>
                    <CellSelect name="x" max={GRID.columns} value={table.x} label="Columna" />
                    <CellSelect name="y" max={GRID.rows} value={table.y} label="Fila" />
                    <button type="submit" className="button button--quiet">
                      Guardar
                    </button>
                    <button type="submit" name="active" value="false" className="button button--quiet">
                      Quitar del mapa
                    </button>
                  </form>
                </li>
              ))}
          </ul>

          <h2>Estaciones de cocina</h2>
          <p>Cada producto se imprime en la comanda de su estación. Un producto sin estación va a la primera.</p>
          <form action={createStationAction} className="form form--inline" aria-label="Nueva estación">
            <input type="hidden" name="branchId" value={branch.id} />
            <label className="field">
              <span>Nombre de la estación</span>
              <input name="name" maxLength={40} required />
            </label>
            <button type="submit" className="button">
              Agregar estación
            </button>
          </form>
          <form className="form form--inline" aria-label="Buscar productos">
            <input type="hidden" name="branch" value={branch.id} />
            <label className="field">
              <span>Buscar productos para asignar</span>
              <input name="q" defaultValue={query} maxLength={60} />
            </label>
            <button type="submit" className="button button--quiet">
              Buscar
            </button>
          </form>
          <ul className="stack" aria-label="Estaciones">
            {stations
              .filter((station) => station.active)
              .map((station) => (
                <li key={station.id} className="panel stack" data-testid="station-row">
                  <form action={updateStationAction} className="stack" aria-label={`Estación ${station.name}`}>
                    <input type="hidden" name="id" value={station.id} />
                    <input type="hidden" name="branchId" value={branch.id} />
                    <input type="hidden" name="current" value={station.productIds.filter((id) => UUID.test(id)).join(',')} />
                    <input type="hidden" name="shown" value={products.map((product) => product.id).join(',')} />
                    <label className="field">
                      <span>Nombre</span>
                      <input name="name" defaultValue={station.name} maxLength={40} required />
                    </label>
                    <p className="panel__detail">{station.productIds.length} productos asignados.</p>
                    {products.map((product) => (
                      <label key={product.id} className="checkbox-field">
                        <input type="checkbox" name="product" value={product.id} defaultChecked={station.productIds.includes(product.id)} /> {product.name}
                      </label>
                    ))}
                    <div className="form form--inline">
                      <button type="submit" className="button button--quiet">
                        Guardar estación
                      </button>
                      <button type="submit" name="active" value="false" className="button button--quiet">
                        Quitar estación
                      </button>
                    </div>
                  </form>
                </li>
              ))}
          </ul>
        </>
      )}
    </>
  );
}
