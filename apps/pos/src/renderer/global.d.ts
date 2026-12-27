import type { ExitApi } from '../shared/exit-api';
import type { CatalogExportApi } from '../shared/catalog-export';
import type { DashboardApi } from '../shared/dashboard-api';
import type { ExpensesApi } from '../shared/expenses';
import type { MissingItemsApi } from '../shared/missing-items';
import type { PosApi } from '../shared/pos-api';
import type { PricingApi } from '../shared/pricing';
import type { ProductAdminApi } from '../shared/product-admin';
import type { QuotesApi } from '../shared/quotes';
import type { RepairPhotosApi } from '../shared/repair-photos';
import type { RepairsApi } from '../shared/repairs';
import type { TraceabilityApi } from '../shared/traceability';
import type { TransfersApi } from '../shared/branches';
import type { DiningApi } from '../shared/dining';
import type { CutTicketApi } from '../shared/cut-ticket';
import type { AccountsApi, LayawaysApi } from '../shared/accounts';
import type { ClubApi } from '../shared/club';
import type { CloudApi } from '../shared/cloud-link';
import type { CustomersApi } from '../shared/customers';
import type { ToolsApi } from '../shared/register-tools';
import type { SupplierCatalogApi } from '../shared/supplier-catalog';
import type { PurchasingApi } from '../shared/supplier-order';
import type { ReceivingApi } from '../shared/fast-receiving';
import type { OrderReviewApi } from '../shared/order-review';

declare global {
  interface Window {
    /** Bridge from the preload script: the screen's only way to reach the main process. */
    readonly pos: PosApi & PricingApi & ProductAdminApi & DashboardApi;
    /** Bridge for the suppliers and the purchase orders (E1-44). */
    readonly purchasing: PurchasingApi;
    /** Bridge for the fast receiving panel (E1-77). */
    readonly receiving: ReceivingApi;
    /** Bridge for the order-day review (E1-70). */
    readonly orderReview: OrderReviewApi;
    /** Bridge for the price lists of the suppliers (E1-51), only for the owner. */
    readonly supplierCatalog: SupplierCatalogApi;
    /** Bridge for the keys, the ticket, the printer and the list of sales. */
    readonly tools: ToolsApi;
    /** Bridge for the log of missing items (E1-49). */
    readonly missing: MissingItemsApi;
    /** Bridge for closing the register with the cash still open (E1-54). */
    readonly exit: ExitApi;
    /** Bridge to save the whole catalog as a file (E1-55). */
    readonly catalogExport: CatalogExportApi;
    /** Bridge for the operating expenses (E1-56). */
    readonly expenses: ExpensesApi;
    /** Bridge for the quotes (F2-07). */
    readonly quotes: QuotesApi;
    /** Bridge for the repair orders (F2-17, F2-19). */
    readonly repairs: RepairsApi;
    readonly repairPhotos: RepairPhotosApi;
    /** Bridge for the lots, the serials and the products for adults (F4-16, F4-17, F4-20). */
    readonly traceability: TraceabilityApi;
    /** Bridge for the transfers between branches (F4-06). */
    readonly transfers: TransfersApi;
    /** Bridge for the tables and kitchen tickets of a restaurant (F4-19). */
    readonly dining: DiningApi;
    /** Bridge for the ticket of each cash cut (E1-69). */
    readonly cutTicket: CutTicketApi;
    /** Bridge for the customers (F2-04, F2-05). */
    readonly customers: CustomersApi;
    /** Bridge for the customer accounts (F2-09, F2-10). */
    readonly accounts: AccountsApi;
    /** Bridge for the layaways (F2-08). */
    readonly layaways: LayawaysApi;
    /** Bridge for the tradesmen club (F2-06). */
    readonly club: ClubApi;
    /** Bridge for «Conectar a la nube» (E1-82), only for the owner. */
    readonly cloud: CloudApi;
  }
}
