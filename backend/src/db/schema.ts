import { pgTable, serial, text, integer, timestamp, index, uniqueIndex, primaryKey } from "drizzle-orm/pg-core";

export const stores = pgTable("stores", {
  id: serial("id").primaryKey(),
  organization_id: integer("organization_id").references(() => organizations.id),
  name: text("name").notNull(),
  code: text("code"),
  address: text("address"),
  city: text("city"),
  state: text("state"),
  country: text("country"),
  gst_number: text("gst_number"),
  phone: text("phone"),
  logo_url: text("logo_url"),
  currency: text("currency").default("INR").notNull(),
  timezone: text("timezone").default("Asia/Kolkata").notNull(),
  is_default: integer("is_default").default(0).notNull(),
  status: text("status").default("active").notNull(),
  created_at: timestamp("created_at").defaultNow().notNull(),
  updated_at: timestamp("updated_at").defaultNow().notNull(),
});

export const users = pgTable("users", {
  id: serial("id").primaryKey(),
  organization_id: integer("organization_id").references(() => organizations.id),
  name: text("name").notNull(),
  email: text("email").unique().notNull(),
  phone: text("phone"),
  password_hash: text("password_hash").notNull(),
  role: text("role").notNull(), // Admin, Manager, Cashier
  store_id: integer("store_id").references(() => stores.id).notNull(),
  is_active: integer("is_active").default(1).notNull(),
  status: text("status").default("active").notNull(),
  admin_pin_hash: text("admin_pin_hash"), // bcrypt of the 4-digit admin PIN
  security_questions: text("security_questions"), // JSON [{ q, a }] where a is bcrypt of the normalized answer
  pin_updated_at: timestamp("pin_updated_at"),
  created_at: timestamp("created_at").defaultNow().notNull(),
  updated_at: timestamp("updated_at").defaultNow().notNull(),
});

export const products = pgTable(
  "products",
  {
    id: serial("id").primaryKey(),
    organization_id: integer("organization_id").references(() => organizations.id),
    store_id: integer("store_id").references(() => stores.id).notNull(),
    name: text("name").notNull(),
    sku: text("sku").notNull(),
    barcode: text("barcode"),
    category: text("category"),
    purchase_price: integer("purchase_price").notNull(),
    selling_price: integer("selling_price").notNull(),
    stock: integer("stock").default(0).notNull(),
    minimum_stock: integer("minimum_stock").default(0).notNull(),
    gst: integer("gst").default(18).notNull(),
    is_kitchen_item: integer("is_kitchen_item").default(0).notNull(),
    is_active: integer("is_active").default(1).notNull(),
    image_url: text("image_url"),
    margin_percent: integer("margin_percent").default(0).notNull(),
    markup_percent: integer("markup_percent").default(0).notNull(),
    average_cost: integer("average_cost").default(0).notNull(),
    last_purchase_cost: integer("last_purchase_cost").default(0).notNull(),
    max_stock: integer("max_stock").default(0).notNull(),
    reorder_quantity: integer("reorder_quantity").default(0).notNull(),
    preferred_supplier_id: integer("preferred_supplier_id"),
    created_at: timestamp("created_at").defaultNow().notNull(),
    updated_at: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => ({
    orgIdx: index("idx_products_organization_id").on(table.organization_id),
    skuIdx: index("idx_products_sku").on(table.store_id, table.sku),
    barcodeIdx: index("idx_products_barcode").on(table.store_id, table.barcode),
    nameIdx: index("idx_products_name").on(table.name),
    categoryIdx: index("idx_products_category").on(table.category),
    storeActiveIdx: index("idx_products_store_active").on(table.store_id, table.is_active),
    kitchenIdx: index("idx_products_kitchen").on(table.store_id, table.is_kitchen_item),
  })
);

export const customers = pgTable(
  "customers",
  {
    id: serial("id").primaryKey(),
    organization_id: integer("organization_id").references(() => organizations.id),
    store_id: integer("store_id").references(() => stores.id).notNull(),
    name: text("name").notNull(),
    phone: text("phone"),
    email: text("email"),
    address: text("address"),
    notes: text("notes"),
    total_orders: integer("total_orders").default(0).notNull(),
    lifetime_value: integer("lifetime_value").default(0).notNull(),
    loyalty_points: integer("loyalty_points").default(0).notNull(),
    credit_balance: integer("credit_balance").default(0).notNull(), // paise the customer owes (udhaar)
    last_visit: timestamp("last_visit"),
    type: text("type").default("REGULAR").notNull(),
    is_system: integer("is_system").default(0).notNull(),
    is_protected: integer("is_protected").default(0).notNull(),
    is_active: integer("is_active").default(1).notNull(),
    created_at: timestamp("created_at").defaultNow().notNull(),
    updated_at: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => ({
    orgIdx: index("idx_customers_organization_id").on(table.organization_id),
    phoneIdx: index("idx_customers_phone").on(table.store_id, table.phone),
    nameIdx: index("idx_customers_name").on(table.name),
    storeActiveIdx: index("idx_customers_store_active").on(table.store_id, table.is_active),
  })
);


export const customer_payments = pgTable(
  "customer_payments",
  {
    id: serial("id").primaryKey(),
    organization_id: integer("organization_id").references(() => organizations.id).notNull(),
    store_id: integer("store_id").references(() => stores.id).notNull(),
    customer_id: integer("customer_id").references(() => customers.id).notNull(),
    amount: integer("amount").notNull(), // paise
    payment_method: text("payment_method").default("Cash").notNull(),
    notes: text("notes"),
    balance_after: integer("balance_after").notNull(),
    created_by: text("created_by"),
    created_at: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => ({
    customerIdx: index("idx_customer_payments_customer").on(table.customer_id, table.created_at),
  })
);

export const sales = pgTable(
  "sales",
  {
    id: serial("id").primaryKey(),
    organization_id: integer("organization_id").references(() => organizations.id),
    store_id: integer("store_id").references(() => stores.id).notNull(),
    invoice_number: text("invoice_number").notNull(),
    customer_id: integer("customer_id").references(() => customers.id),
    cashier_name: text("cashier_name"),
    payment_method: text("payment_method").notNull(), // Split, Cash, UPI, Card, Wallet, etc.
    payment_details: text("payment_details"), // JSON split breakdown
    subtotal: integer("subtotal").notNull(),
    discount: integer("discount").default(0).notNull(),
    gst: integer("gst").default(0).notNull(),
    grand_total: integer("grand_total").notNull(),
    paid_amount: integer("paid_amount").default(0).notNull(),
    balance: integer("balance").default(0).notNull(),
    loyalty_points_earned: integer("loyalty_points_earned").default(0).notNull(),
    loyalty_points_redeemed: integer("loyalty_points_redeemed").default(0).notNull(),
    loyalty_discount: integer("loyalty_discount").default(0).notNull(),
    credit_added: integer("credit_added").default(0).notNull(), // paise put on the customer's udhaar by this bill
    public_token: text("public_token"),
    pdf_url: text("pdf_url"),
    shared_at: timestamp("shared_at"),
    created_at: timestamp("created_at").defaultNow().notNull(),
    status: text("status").default("COMPLETED").notNull(),
    void_reason: text("void_reason"),
    voided_by: text("voided_by"),
    voided_at: timestamp("voided_at"),
  },
  (table) => ({
    orgIdx: index("idx_sales_organization_id").on(table.organization_id),
    invoiceUnique: uniqueIndex("idx_sales_store_invoice_unique").on(table.store_id, table.invoice_number),
    publicTokenIdx: uniqueIndex("idx_sales_public_token").on(table.public_token),
    createdIdx: index("idx_sales_created_at").on(table.created_at),
    customerIdx: index("idx_sales_customer_id").on(table.customer_id),
    storeCreatedIdx: index("idx_sales_store_created").on(table.store_id, table.created_at),
    storeStatusCreatedIdx: index("idx_sales_store_status_created").on(table.store_id, table.status, table.created_at),
  })
);

export const sale_items = pgTable(
  "sale_items",
  {
    id: serial("id").primaryKey(),
    organization_id: integer("organization_id").references(() => organizations.id),
    store_id: integer("store_id").references(() => stores.id),
    sale_id: integer("sale_id")
      .notNull()
      .references(() => sales.id, { onDelete: "cascade" }),
    product_id: integer("product_id")
      .notNull()
      .references(() => products.id),
    quantity: integer("quantity").notNull(),
    selling_price: integer("selling_price").notNull(),
    discount: integer("discount").default(0).notNull(),
    line_total: integer("line_total").notNull(),
  },
  (table) => ({
    orgIdx: index("idx_sale_items_organization_id").on(table.organization_id),
    storeIdx: index("idx_sale_items_store_id").on(table.store_id),
    saleIdx: index("idx_sale_items_sale_id").on(table.sale_id),
    productIdx: index("idx_sale_items_product_id").on(table.product_id),
    saleProdIdx: index("idx_sale_items_sale_product").on(table.sale_id, table.product_id),
  })
);

export const kots = pgTable(
  "kots",
  {
    id: serial("id").primaryKey(),
    organization_id: integer("organization_id").references(() => organizations.id),
    store_id: integer("store_id").references(() => stores.id).notNull(),
    sale_id: integer("sale_id")
      .notNull()
      .references(() => sales.id, { onDelete: "cascade" }),
    kot_number: integer("kot_number").notNull(),
    status: text("status").default("PENDING").notNull(), // PENDING, PREPARING, READY, SERVED, CANCELLED
    table_no: text("table_no"),
    order_type: text("order_type").default("DINE_IN").notNull(), // DINE_IN, TAKEAWAY, DELIVERY
    notes: text("notes"),
    printed_at: timestamp("printed_at"),
    reprint_count: integer("reprint_count").default(0).notNull(),
    created_at: timestamp("created_at").defaultNow().notNull(),
    updated_at: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => ({
    orgIdx: index("idx_kots_organization_id").on(table.organization_id),
    storeKotNumIdx: uniqueIndex("idx_kots_store_kot_number").on(table.store_id, table.kot_number),
    saleIdx: index("idx_kots_sale_id").on(table.sale_id),
    storeStatusIdx: index("idx_kots_store_status").on(table.store_id, table.status),
    storeCreatedIdx: index("idx_kots_store_created").on(table.store_id, table.created_at),
  })
);

export const kot_items = pgTable(
  "kot_items",
  {
    id: serial("id").primaryKey(),
    organization_id: integer("organization_id").references(() => organizations.id),
    store_id: integer("store_id").references(() => stores.id),
    kot_id: integer("kot_id")
      .notNull()
      .references(() => kots.id, { onDelete: "cascade" }),
    product_id: integer("product_id")
      .notNull()
      .references(() => products.id),
    quantity: integer("quantity").notNull(),
    product_name_snapshot: text("product_name_snapshot").notNull(),
    notes: text("notes"),
    created_at: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => ({
    orgIdx: index("idx_kot_items_organization_id").on(table.organization_id),
    storeIdx: index("idx_kot_items_store_id").on(table.store_id),
    kotIdx: index("idx_kot_items_kot_id").on(table.kot_id),
    productIdx: index("idx_kot_items_product_id").on(table.product_id),
  })
);

export const store_kot_sequences = pgTable(
  "store_kot_sequences",
  {
    id: serial("id").primaryKey(),
    store_id: integer("store_id").references(() => stores.id).notNull(),
    last_kot_number: integer("last_kot_number").default(0).notNull(),
    updated_at: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => ({
    storeSeqIdx: uniqueIndex("idx_store_kot_sequences_store_id").on(table.store_id),
  })
);

export const returns = pgTable(
  "returns",
  {
    id: serial("id").primaryKey(),
    organization_id: integer("organization_id").references(() => organizations.id),
    store_id: integer("store_id").references(() => stores.id).notNull(),
    original_sale_id: integer("original_sale_id").references(() => sales.id).notNull(),
    return_invoice_number: text("return_invoice_number").notNull(),
    subtotal: integer("subtotal").notNull(),
    discount: integer("discount").default(0).notNull(),
    gst: integer("gst").default(0).notNull(),
    grand_total: integer("grand_total").notNull(),
    created_at: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => ({
    orgIdx: index("idx_returns_organization_id").on(table.organization_id),
    returnInvoiceIdx: index("idx_returns_invoice_number").on(table.store_id, table.return_invoice_number),
  })
);

export const return_items = pgTable(
  "return_items",
  {
    id: serial("id").primaryKey(),
    organization_id: integer("organization_id").references(() => organizations.id),
    store_id: integer("store_id").references(() => stores.id),
    return_id: integer("return_id").references(() => returns.id, { onDelete: "cascade" }).notNull(),
    product_id: integer("product_id").references(() => products.id).notNull(),
    quantity: integer("quantity").notNull(),
    selling_price: integer("selling_price").notNull(),
    refund_amount: integer("refund_amount").notNull(),
  },
  (table) => ({
    orgIdx: index("idx_return_items_organization_id").on(table.organization_id),
    storeIdx: index("idx_return_items_store_id").on(table.store_id),
  })
);

export const inventory_logs = pgTable(
  "inventory_logs",
  {
    id: serial("id").primaryKey(),
    organization_id: integer("organization_id").references(() => organizations.id),
    product_id: integer("product_id").references(() => products.id).notNull(),
    store_id: integer("store_id").references(() => stores.id).notNull(),
    type: text("type").notNull(), // SALE, RETURN, PURCHASE, ADJUSTMENT
    quantity: integer("quantity").notNull(),
    before_stock: integer("before_stock").notNull(),
    after_stock: integer("after_stock").notNull(),
    reference: text("reference"), // invoice_number or return_invoice_number
    created_at: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => ({
    orgIdx: index("idx_inv_logs_organization_id").on(table.organization_id),
    productIdx: index("idx_inv_logs_product").on(table.product_id),
    storeIdx: index("idx_inv_logs_store").on(table.store_id),
  })
);

export const inventory_movements = pgTable(
  "inventory_movements",
  {
    id: serial("id").primaryKey(),
    organization_id: integer("organization_id").references(() => organizations.id),
    store_id: integer("store_id").references(() => stores.id).notNull(),
    movement_type: text("movement_type").notNull(),
    product_id: integer("product_id").references(() => products.id).notNull(),
    quantity: integer("quantity").notNull(),
    previous_stock: integer("previous_stock").notNull(),
    new_stock: integer("new_stock").notNull(),
    reference_type: text("reference_type"),
    reference_id: text("reference_id"),
    reason: text("reason"),
    created_by: text("created_by"),
    created_at: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => ({
    orgIdx: index("idx_inv_mov_organization_id").on(table.organization_id),
    productIdx: index("idx_inv_mov_product").on(table.product_id),
    storeIdx: index("idx_inv_mov_store").on(table.store_id),
    createdIdx: index("idx_inv_mov_created").on(table.created_at),
  })
);

export const sync_jobs = pgTable(
  "sync_jobs",
  {
    id: serial("id").primaryKey(),
    organization_id: integer("organization_id").references(() => organizations.id),
    store_id: integer("store_id").references(() => stores.id).notNull(),
    job_type: text("job_type").notNull(),
    payload: text("payload").notNull(),
    status: text("status").default("pending").notNull(),
    retry_count: integer("retry_count").default(0).notNull(),
    error_message: text("error_message"),
    created_at: timestamp("created_at").defaultNow().notNull(),
    updated_at: timestamp("updated_at").defaultNow().notNull(),
    last_attempt: timestamp("last_attempt"),
  },
  (table) => ({
    orgIdx: index("idx_sync_jobs_organization_id").on(table.organization_id),
    storeIdx: index("idx_sync_jobs_store_id").on(table.store_id),
    statusIdx: index("idx_sync_jobs_status").on(table.status),
  })
);

export const settings = pgTable(
  "settings",
  {
    store_id: integer("store_id").references(() => stores.id, { onDelete: "cascade" }).notNull(),
    key: text("key").notNull(),
    value: text("value").notNull(),
    updated_at: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.store_id, table.key] }),
  })
);

export const google_integrations = pgTable(
  "google_integrations",
  {
    id: serial("id").primaryKey(),
    organization_id: integer("organization_id").references(() => organizations.id).notNull(),
    store_id: integer("store_id").references(() => stores.id),
    google_user_id: text("google_user_id"),
    google_email: text("google_email"),
    refresh_token: text("refresh_token").notNull(),
    spreadsheet_id: text("spreadsheet_id"),
    spreadsheet_name: text("spreadsheet_name"),
    connected_at: timestamp("connected_at").defaultNow().notNull(),
    last_sync: timestamp("last_sync"),
    sync_enabled: integer("sync_enabled").default(1).notNull(),
    sync_method: text("sync_method").default("oauth").notNull(),
    created_at: timestamp("created_at").defaultNow().notNull(),
    updated_at: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => ({
    orgIdx: index("idx_google_integrations_org_id").on(table.organization_id),
    storeIdx: index("idx_google_integrations_store_id").on(table.store_id),
  })
);

// Supplier ERP
export const suppliers = pgTable(
  "suppliers",
  {
    id: serial("id").primaryKey(),
    organization_id: integer("organization_id").references(() => organizations.id),
    store_id: integer("store_id").references(() => stores.id).notNull(),
    supplier_code: text("supplier_code").notNull(),
    company_name: text("company_name").notNull(),
    contact_person: text("contact_person"),
    phone: text("phone"),
    email: text("email"),
    gst_number: text("gst_number"),
    pan_number: text("pan_number"),
    address: text("address"),
    city: text("city"),
    state: text("state"),
    country: text("country"),
    postal_code: text("postal_code"),
    opening_balance: integer("opening_balance").default(0).notNull(),
    current_balance: integer("current_balance").default(0).notNull(), // Paise
    payment_terms: text("payment_terms"),
    credit_limit: integer("credit_limit").default(0).notNull(),
    is_active: integer("is_active").default(1).notNull(),
    notes: text("notes"),
    created_at: timestamp("created_at").defaultNow().notNull(),
    updated_at: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => ({
    orgIdx: index("idx_suppliers_organization_id").on(table.organization_id),
    storeIdx: index("idx_suppliers_store_id").on(table.store_id),
    companyNameIdx: index("idx_suppliers_company_name").on(table.company_name),
    phoneIdx: index("idx_suppliers_phone").on(table.store_id, table.phone),
  })
);


export const purchase_orders = pgTable(
  "purchase_orders",
  {
    id: serial("id").primaryKey(),
    organization_id: integer("organization_id").references(() => organizations.id),
    store_id: integer("store_id").references(() => stores.id).notNull(),
    supplier_id: integer("supplier_id").references(() => suppliers.id).notNull(),
    po_number: text("po_number").unique().notNull(),
    status: text("status").default("COMPLETED").notNull(),
    expected_delivery: timestamp("expected_delivery"),
    subtotal: integer("subtotal").notNull(),
    discount: integer("discount").default(0).notNull(),
    gst: integer("gst").default(0).notNull(),
    grand_total: integer("grand_total").notNull(),
    invoice_number: text("invoice_number"),
    invoice_date: timestamp("invoice_date").defaultNow(),
    transport_charges: integer("transport_charges").default(0).notNull(),
    other_charges: integer("other_charges").default(0).notNull(),
    net_amount: integer("net_amount").default(0).notNull(),
    payment_status: text("payment_status").notNull(), // Pending, Paid, Partially Paid
    payment_method: text("payment_method").default("Cash"),
    void_reason: text("void_reason"),
    voided_by: text("voided_by"),
    voided_at: timestamp("voided_at"),
    created_by: text("created_by").default("System"),
    notes: text("notes"),
    created_at: timestamp("created_at").defaultNow().notNull(),
    updated_at: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => ({
    orgIdx: index("idx_purchase_orders_organization_id").on(table.organization_id),
    storeIdx: index("idx_purchase_orders_store_id").on(table.store_id),
    supplierIdx: index("idx_purchase_orders_supplier_id").on(table.supplier_id),
    poNumIdx: index("idx_purchase_orders_num").on(table.po_number),
  })
);

export const purchase_items = pgTable(
  "purchase_items",
  {
    id: serial("id").primaryKey(),
    organization_id: integer("organization_id").references(() => organizations.id),
    store_id: integer("store_id").references(() => stores.id),
    purchase_order_id: integer("purchase_order_id")
      .references(() => purchase_orders.id, { onDelete: "cascade" })
      .notNull(),
    product_id: integer("product_id").references(() => products.id).notNull(),
    quantity: integer("quantity").notNull(),
    received_quantity: integer("received_quantity").default(0).notNull(),
    purchase_price: integer("purchase_price").notNull(),
    discount: integer("discount").default(0).notNull(),
    gst: integer("gst").default(0).notNull(),
    line_total: integer("line_total").notNull(),
  },
  (table) => ({
    orgIdx: index("idx_purchase_items_organization_id").on(table.organization_id),
    storeIdx: index("idx_purchase_items_store_id").on(table.store_id),
    poIdx: index("idx_purchase_items_po_id").on(table.purchase_order_id),
    prodIdx: index("idx_purchase_items_prod_id").on(table.product_id),
  })
);

export const supplier_payments = pgTable(
  "supplier_payments",
  {
    id: serial("id").primaryKey(),
    organization_id: integer("organization_id").references(() => organizations.id),
    store_id: integer("store_id").references(() => stores.id).notNull(),
    supplier_id: integer("supplier_id").references(() => suppliers.id).notNull(),
    payment_number: text("payment_number").unique().notNull(),
    amount: integer("amount").notNull(), // Paise
    payment_method: text("payment_method").notNull(), // Cash, UPI, Bank Transfer, Cheque, Card, Other
    reference_number: text("reference_number"),
    notes: text("notes"),
    payment_date: timestamp("payment_date").defaultNow().notNull(),
    created_by: text("created_by").default("System").notNull(),
    created_at: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => ({
    orgIdx: index("idx_supplier_payments_organization_id").on(table.organization_id),
    storeIdx: index("idx_supplier_payments_store_id").on(table.store_id),
    supplierIdx: index("idx_supplier_payments_supplier_id").on(table.supplier_id),
    numIdx: index("idx_supplier_payments_number").on(table.payment_number),
  })
);

export const supplier_ledger = pgTable(
  "supplier_ledger",
  {
    id: serial("id").primaryKey(),
    organization_id: integer("organization_id").references(() => organizations.id),
    store_id: integer("store_id").references(() => stores.id).notNull(),
    supplier_id: integer("supplier_id").references(() => suppliers.id).notNull(),
    transaction_type: text("transaction_type").notNull(), // PURCHASE, PAYMENT, PURCHASE_CANCEL
    amount: integer("amount").notNull(), // Paise
    balance: integer("balance").notNull(), // Running balance in paise
    reference: text("reference"), // purchase_number or payment_number
    created_at: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => ({
    orgIdx: index("idx_supplier_ledger_organization_id").on(table.organization_id),
    storeIdx: index("idx_supplier_ledger_store_id").on(table.store_id),
    supplierIdx: index("idx_supplier_ledger_supplier_id").on(table.supplier_id),
  })
);

export const inventory_adjustments = pgTable("inventory_adjustments", {
  id: serial("id").primaryKey(),
  organization_id: integer("organization_id").references(() => organizations.id),
  store_id: integer("store_id").references(() => stores.id).notNull(),
  product_id: integer("product_id").references(() => products.id).notNull(),
  type: text("type").notNull(), // ADD, REMOVE
  quantity: integer("quantity").notNull(),
  reason: text("reason").notNull(), // Damage, Expired, Lost, Correction, Opening Stock, Audit
  before_stock: integer("before_stock").notNull(),
  after_stock: integer("after_stock").notNull(),
  created_at: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  orgIdx: index("idx_inv_adj_organization_id").on(table.organization_id),
  storeCreatedIdx: index("idx_inv_adj_store_created").on(table.store_id, table.created_at),
}));

// Expenses Module (Phase 6)
export const expense_categories = pgTable("expense_categories", {
  id: serial("id").primaryKey(),
  organization_id: integer("organization_id").references(() => organizations.id),
  store_id: integer("store_id").references(() => stores.id).notNull(),
  name: text("name").notNull(),
  created_at: timestamp("created_at").defaultNow().notNull(),
}, (table) => ({
  orgIdx: index("idx_expense_categories_organization_id").on(table.organization_id),
}));

export const expenses = pgTable("expenses", {
  id: serial("id").primaryKey(),
  organization_id: integer("organization_id").references(() => organizations.id),
  store_id: integer("store_id").references(() => stores.id).notNull(),
  category_id: integer("category_id").references(() => expense_categories.id).notNull(),
  amount: integer("amount").notNull(),
  payment_method: text("payment_method").notNull(), // Cash, UPI, Card, Bank, etc.
  vendor: text("vendor"),
  description: text("description"),
  date: timestamp("date").defaultNow().notNull(),
  receipt_image_url: text("receipt_image_url"),
  created_at: timestamp("created_at").defaultNow().notNull(),
  updated_at: timestamp("updated_at").defaultNow().notNull(),
}, (table) => ({
  orgIdx: index("idx_expenses_organization_id").on(table.organization_id),
  storeDateIdx: index("idx_expenses_store_date").on(table.store_id, table.date),
}));

// Offline-First Sync & Hardware profiles (Phase 7)
export const device_settings = pgTable("device_settings", {
  id: serial("id").primaryKey(),
  organization_id: integer("organization_id").references(() => organizations.id),
  store_id: integer("store_id").references(() => stores.id).notNull(),
  device_id: text("device_id").unique().notNull(),
  printer_profile: text("printer_profile"), // JSON config
  scanner_profile: text("scanner_profile"), // JSON config
  created_at: timestamp("created_at").defaultNow().notNull(),
  updated_at: timestamp("updated_at").defaultNow().notNull(),
});

export const backup_history = pgTable("backup_history", {
  id: serial("id").primaryKey(),
  organization_id: integer("organization_id").references(() => organizations.id),
  store_id: integer("store_id").references(() => stores.id).notNull(),
  filename: text("filename").notNull(),
  file_size: integer("file_size").notNull(),
  backup_type: text("backup_type").notNull(), // SQLITE, POSTGRES
  status: text("status").notNull(), // pending, completed, failed
  created_at: timestamp("created_at").defaultNow().notNull(),
});

export const audit_logs = pgTable("audit_logs", {
  id: serial("id").primaryKey(),
  organization_id: integer("organization_id").references(() => organizations.id),
  store_id: integer("store_id").references(() => stores.id).notNull(),
  user_id: integer("user_id").references(() => users.id),
  action: text("action").notNull(), // LOGIN, SALE, RETURN, INVENTORY_CHANGE, SYNC_EVENT, SETTINGS_CHANGE, BACKUP
  details: text("details"),
  created_at: timestamp("created_at").defaultNow().notNull(),
});

export const sync_history = pgTable("sync_history", {
  id: serial("id").primaryKey(),
  organization_id: integer("organization_id").references(() => organizations.id),
  store_id: integer("store_id").references(() => stores.id).notNull(),
  started_at: timestamp("started_at").defaultNow().notNull(),
  completed_at: timestamp("completed_at"),
  status: text("status").notNull(), // pending, completed, failed
  records_synced: integer("records_synced").default(0).notNull(),
  error_message: text("error_message"),
});

// SaaS Multi-Tenancy Expansion (Phases 6 & 8)
export const organizations = pgTable(
  "organizations",
  {
    id: serial("id").primaryKey(),
    name: text("name").notNull(),
    slug: text("slug").unique(),
    phone: text("phone"),
    email: text("email"),
    gst_number: text("gst_number"),
    pan_number: text("pan_number"),
    address: text("address"),
    logo_url: text("logo_url"),
    currency: text("currency").default("INR"),
    timezone: text("timezone").default("Asia/Kolkata"),
    invoice_prefix: text("invoice_prefix").default("INV-"),
    financial_year: text("financial_year").default("2026-2027"),
    receipt_info: text("receipt_info"),
    status: text("status").default("active").notNull(),
    billing_plan: text("billing_plan").default("Basic").notNull(), // Basic, Professional, Enterprise
    subscription_status: text("subscription_status").default("active").notNull(),
    razorpay_subscription_id: text("razorpay_subscription_id"),
    onboarding_completed: integer("onboarding_completed").default(0).notNull(),
    created_at: timestamp("created_at").defaultNow().notNull(),
    updated_at: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => ({
    slugIdx: uniqueIndex("idx_organizations_slug").on(table.slug),
  })
);

export const user_store_access = pgTable(
  "user_store_access",
  {
    id: serial("id").primaryKey(),
    user_id: integer("user_id").references(() => users.id).notNull(),
    store_id: integer("store_id").references(() => stores.id).notNull(),
    created_at: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => ({
    userStoreIdx: uniqueIndex("idx_user_store_access_user_store").on(table.user_id, table.store_id),
    userIdx: index("idx_user_store_access_user_id").on(table.user_id),
    storeIdx: index("idx_user_store_access_store_id").on(table.store_id),
  })
);

export const organization_invitations = pgTable("organization_invitations", {
  id: serial("id").primaryKey(),
  organization_id: integer("organization_id").references(() => organizations.id).notNull(),
  email: text("email").notNull(),
  role: text("role").default("Manager").notNull(), // Manager, Cashier
  token: text("token").unique().notNull(),
  status: text("status").default("pending").notNull(), // pending, accepted, expired
  created_at: timestamp("created_at").defaultNow().notNull(),
  expires_at: timestamp("expires_at").notNull(),
});

export const api_keys = pgTable("api_keys", {
  id: serial("id").primaryKey(),
  organization_id: integer("organization_id").references(() => organizations.id).notNull(),
  store_id: integer("store_id").references(() => stores.id).notNull(),
  name: text("name").notNull(),
  key_hash: text("key_hash").notNull(),
  prefix: text("prefix").notNull(),
  scopes: text("scopes"), // e.g. "read:sales,write:products"
  is_active: integer("is_active").default(1).notNull(),
  created_at: timestamp("created_at").defaultNow().notNull(),
  expires_at: timestamp("expires_at"),
});

export const support_tickets = pgTable("support_tickets", {
  id: serial("id").primaryKey(),
  organization_id: integer("organization_id").references(() => organizations.id).notNull(),
  store_id: integer("store_id").references(() => stores.id).notNull(),
  subject: text("subject").notNull(),
  description: text("description").notNull(),
  status: text("status").default("Open").notNull(), // Open, In Progress, Resolved, Closed
  priority: text("priority").default("Medium").notNull(), // Low, Medium, High, Urgent
  created_at: timestamp("created_at").defaultNow().notNull(),
});


// Profit Engine — cost snapshot log (Average Cost Method; FIFO-ready)
export const product_cost_history = pgTable(
  "product_cost_history",
  {
    id: serial("id").primaryKey(),
    organization_id: integer("organization_id").references(() => organizations.id),
    store_id: integer("store_id").references(() => stores.id).notNull(),
    product_id: integer("product_id").references(() => products.id).notNull(),
    average_cost: integer("average_cost").notNull(), // Paise
    effective_date: timestamp("effective_date").defaultNow().notNull(),
    created_at: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => ({
    orgIdx: index("idx_pch_organization_id").on(table.organization_id),
    storeIdx: index("idx_pch_store_id").on(table.store_id),
    productIdx: index("idx_pch_product_id").on(table.product_id),
    dateIdx: index("idx_pch_effective_date").on(table.effective_date),
  })
);
