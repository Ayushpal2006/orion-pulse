export interface CheckoutItemRequest {
  productId: number;
  quantity: number;
  discount?: number;
  unitPrice?: number;
  price?: number;
  discountPercent?: number;
  notes?: string;
}

export interface CheckoutRequest {
  customerId?: number;
  customerPhone: string;
  paymentMethod: "Cash" | "UPI" | "Card" | "Wallet" | "Split" | "Bank Transfer";
  cashierName: string;
  customerName?: string;
  items: CheckoutItemRequest[];
  discount?: number;
  subtotal?: number;
  paidAmount?: number;
  redeemPoints?: number;
  balance?: number;
  paymentDetails?: any;
  tableNo?: string;
  orderType?: "DINE_IN" | "TAKEAWAY" | "DELIVERY";
  notes?: string;
}

export interface Sale {
  id: number;
  invoice_number: string;
  organization_id?: number;
  store_id?: number;
  customer_id: number | null;
  cashier_name: string | null;
  payment_method: string;
  subtotal: number;
  discount: number;
  gst: number;
  grand_total: number;
  public_token?: string;
  pdf_url?: string;
  shared_at?: string;
  created_at: string;
  status: string;
  void_reason?: string | null;
  voided_by?: string | null;
  voided_at?: string | null;
}

export interface SaleItem {
  id: number;
  sale_id: number;
  product_id: number;
  quantity: number;
  selling_price: number;
  discount: number;
  line_total: number;
}

export interface CheckoutResponse {
  success: boolean;
  invoice: string;
  saleId: number;
  subtotal: number;
  discount: number;
  gst: number;
  grandTotal: number;
  paidAmount?: number;
  balance?: number;
  publicToken?: string;
  whatsappUrl?: string;
  whatsappPrepared?: boolean;
  whatsappError?: string;
  items: {
    productId: number;
    name: string;
    quantity: number;
    sellingPrice: number;
    lineTotal: number;
  }[];
  syncCustomer?: any;
  syncProducts?: any[];
  timings?: any;
  total?: number;
  kot?: any;
}

export interface SaleDetailResponse {
  sale: Sale;
  customer: {
    id: number;
    name: string;
    phone: string | null;
    email: string | null;
    address: string | null;
    notes: string | null;
  } | null;
  items: {
    id: number;
    sale_id: number;
    product_id: number;
    quantity: number;
    selling_price: number;
    discount: number;
    line_total: number;
    product_name: string;
    product_sku: string;
  }[];
  totals: {
    subtotal: number;
    discount: number;
    gst: number;
    grand_total: number;
  };
}
