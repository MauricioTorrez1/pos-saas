import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './App';
import { ErrorBoundary } from './ui/ErrorBoundary';

const container = document.getElementById('root');
if (container === null) {
  throw new Error('The page has no #root element');
}

createRoot(container).render(
  <StrictMode>
    <ErrorBoundary>
      <App posApi={window.pos} pricingApi={window.pos} productApi={window.pos} dashboardApi={window.pos} purchasingApi={window.purchasing} receivingApi={window.receiving} orderReviewApi={window.orderReview} catalogApi={window.supplierCatalog} toolsApi={window.tools} missingApi={window.missing} exitApi={window.exit} catalogExportApi={window.catalogExport} expensesApi={window.expenses} quotesApi={window.quotes} repairsApi={window.repairs} repairPhotosApi={window.repairPhotos} customersApi={window.customers} accountsApi={window.accounts} layawaysApi={window.layaways} clubApi={window.club} traceabilityApi={window.traceability} transfersApi={window.transfers} diningApi={window.dining} cloudApi={window.cloud} />
    </ErrorBoundary>
  </StrictMode>,
);
