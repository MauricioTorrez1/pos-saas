import type { ModelHealthView } from '@/lib/analytics/types';

/**
 * «Salud del modelo»: when the model was trained, how much history it had and, per segment, the champion against the
 * best baseline with their WAPE (weighted error). Read from the forecast `metadata.json` (ADR 0114, ADR 0124).
 */
export function ModelHealthCard({ health }: { health: ModelHealthView }) {
  return (
    <section className="panel stack stack--wide" aria-labelledby="model-health-title" data-testid="model-health">
      <div className="analytics__card-head">
        <h2 id="model-health-title" className="panel__label">
          Salud del modelo
        </h2>
        {health.insufficientHistory ? (
          <span className="pill pill--warn">Historia insuficiente</span>
        ) : (
          <span className="pill pill--ok">Con historia suficiente</span>
        )}
      </div>
      <dl className="figures">
        <div>
          <dt>Último entrenamiento</dt>
          <dd className="analytics__figure-text">{health.trainedAt}</dd>
        </div>
        <div>
          <dt>Semanas de historia</dt>
          <dd>
            {health.historyWeeks}
            <span className="analytics__figure-unit"> de {health.minHistoryWeeks} necesarias</span>
          </dd>
        </div>
        <div>
          <dt>Productos pronosticados</dt>
          <dd>{health.products}</dd>
        </div>
      </dl>
      {health.insufficientHistory && (
        <p className="notice" role="status">
          Con {health.historyWeeks} semanas de venta el modelo de aprendizaje todavía no se entrena: cada producto se
          pronostica con un método simple (promedios o Croston). Desde la semana {health.minHistoryWeeks} el modelo
          compite contra ellos y solo se usa si gana.
        </p>
      )}
      <div className="table-wrap">
        <table className="table" aria-label="Campeón contra método simple por segmento">
          <thead>
            <tr>
              <th scope="col">Segmento</th>
              <th scope="col">Productos</th>
              <th scope="col">Campeón</th>
              <th scope="col">Método simple</th>
              <th scope="col">Error del simple (WAPE)</th>
              <th scope="col">Error del modelo (WAPE)</th>
            </tr>
          </thead>
          <tbody>
            {health.segments.map((segment) => (
              <tr key={segment.segment}>
                <th scope="row">{segment.segment}</th>
                <td className="mono">{segment.products}</td>
                <td>
                  <strong>{segment.champion}</strong>
                  <span className="table__hint">{segment.reason}</span>
                </td>
                <td>{segment.baseline}</td>
                <td className="mono">{segment.baselineWape}</td>
                <td className="mono">{segment.challengerWape}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="panel__detail">
        WAPE (error ponderado): cuánto se equivocó el método al pronosticar semanas pasadas, en proporción a lo vendido.
        Menos es mejor. Versión {health.modelVersion}.
      </p>
    </section>
  );
}
