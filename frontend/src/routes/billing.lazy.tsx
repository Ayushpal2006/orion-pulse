import { createLazyFileRoute } from "@tanstack/react-router";
import { useMemo, useState, useEffect, useRef, useCallback } from "react";
import {
  ScanBarcode,
  Search,
  X,
  Plus,
  Minus,
  Trash2,
  User,
  ArrowRight,
  CheckCircle2,
  Loader2,
  PauseCircle,
  Zap,
  Banknote,
  Package,
  Pencil,
} from "lucide-react";
import { toast } from "sonner";
import { QRCodeSVG } from "qrcode.react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cartTotals, useApp, type Payment, type Product } from "@/lib/store";
import { inr } from "@/lib/format";
import { cn } from "@/lib/utils";
import { ParkedSalesPopover } from "@/components/parked-sales";
import { EditProductPriceDialog } from "@/components/edit-product-price-dialog";
import {
  getProducts,
  getCustomers,
  searchProducts,
  searchCustomers,
  checkout as checkoutApi,
  getSaleReceipt,
  printSaleReceipt,
  downloadSalePdf,
  getSalePublicLink,
  API_BASE_URL,
  apiFetch,
  logSaleAudit,
  getSettingsApi,
} from "@/lib/api";
import { shareInvoiceToWhatsApp } from "@/lib/invoice-share";
import { queueOfflineSale } from "@/lib/offline-db";
import { refreshPendingCount } from "@/lib/sync-engine";
import { printQueue } from "@/lib/print-queue";
import { printBenchmark } from "@/lib/print-benchmark";
import { createCanonicalReceiptModel } from "@/lib/receipt-model";
import { getPrintAdapter, printPdfFallback } from "@/lib/print-adapter";
import { printerService } from "@/lib/printer.service";
import { printerProfileService } from "@/lib/printer-profile.service";
import { ReceiptBarcode } from "@/components/receipt-templates";
import { Skeleton } from "@/components/ui/skeleton";
import { useQueryClient, useQuery } from "@tanstack/react-query";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";

// Cash note quick-tender denominations
const CASH_NOTES = [50, 100, 200, 500, 1000, 2000] as const;

export const Route = createLazyFileRoute("/billing")({
  component: Billing,
});

const payments: { label: Payment; hint: string }[] = [
  { label: "Cash", hint: "Drawer" },
  { label: "UPI", hint: "Scan QR" },
  { label: "Card", hint: "POS terminal" },
  { label: "Wallet", hint: "Pay later" },
];

const CHECKOUT_STEPS = [
  "Validating stock",
  "Creating local SQLite entry",
  "Generating invoice",
  "Preparing thermal print",
  "Queueing WhatsApp receipt",
] as const;

function ProductGridSkeleton() {
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4 animate-pulse">
      {Array.from({ length: 8 }).map((_, i) => (
        <div key={i} className="card-soft flex flex-col p-4 text-left border border-border">
          <Skeleton className="size-12 rounded-xl" />
          <Skeleton className="mt-3 h-4 w-3/4" />
          <Skeleton className="mt-1 h-3 w-1/2" />
          <div className="mt-3 flex justify-between items-center">
            <Skeleton className="h-4 w-12" />
            <Skeleton className="h-3 w-14" />
          </div>
        </div>
      ))}
    </div>
  );
}

function Billing() {
  const queryClient = useQueryClient();
  const products = useApp((s) => s.products);
  const setProducts = useApp((s) => s.setProducts);
  const setCustomers = useApp((s) => s.setCustomers);
  const customers = useApp((s) => s.customers);
  const cart = useApp((s) => s.cart);
  const addToCart = useApp((s) => s.addToCart);
  const inc = useApp((s) => s.incQty);
  const dec = useApp((s) => s.decQty);
  const remove = useApp((s) => s.removeLine);
  const setLineDiscount = useApp((s) => s.setLineDiscount);
  const clearCart = useApp((s) => s.clearCart);
  const payment = useApp((s) => s.payment);
  const setPayment = useApp((s) => s.setPayment);
  const mobile = useApp((s) => s.customerMobile);
  const setMobile = useApp((s) => s.setCustomerMobile);
  const name = useApp((s) => s.customerName);
  const setName = useApp((s) => s.setCustomerName);
  const parkSale = useApp((s) => s.parkSale);

  const [q, setQ] = useState("");
  const [loadingProducts, setLoadingProducts] = useState(products.length === 0);
  const [step, setStep] = useState(-1);
  const [showSlip, setShowSlip] = useState(false);
  const [checkoutResult, setCheckoutResult] = useState<any>(null);
  const [scanFlash, setScanFlash] = useState(false);
  const [tenderAmount, setTenderAmount] = useState<string>("");
  // Udhaar: "Due / Credit" payment takes what the customer pays now; the rest goes on their account.
  const [paidNow, setPaidNow] = useState<string>("");
  const [redeemPoints, setRedeemPoints] = useState<string>("");

  // Cart / Bill-level discount states
  const [cartDiscount, setCartDiscount] = useState<string>("");
  const [discountMode, setDiscountMode] = useState<"percent" | "fixed">("percent");

  // Direct Product Price Editing state
  const [quickPriceProduct, setQuickPriceProduct] = useState<Product | null>(null);
  const [quickPriceOpen, setQuickPriceOpen] = useState(false);

  // Customer search states
  const [customerQuery, setCustomerQuery] = useState("");
  const [customerSuggestions, setCustomerSuggestions] = useState<any[]>([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [searchingCustomer, setSearchingCustomer] = useState(false);
  const [selectedCustomer, setSelectedCustomer] = useState<any | null>(null);
  const requireCustomerBeforeCheckout = useApp((s) => s.requireCustomerBeforeCheckout);
  const { data: storeSettings } = useQuery({ queryKey: ["store-settings"], queryFn: getSettingsApi, staleTime: 5 * 60_000 });
  const loyaltyOn = storeSettings?.loyalty_enabled === "1";
  const pointValue = Number(storeSettings?.loyalty_point_value || 1) || 1;
  const selectedCustomerId = selectedCustomer?.id ? Number(selectedCustomer.id) : 0;
  const { data: customerAccount } = useQuery({
    queryKey: ["customer-account", selectedCustomerId],
    enabled: selectedCustomerId > 0,
    staleTime: 30_000,
    queryFn: async () => {
      const json = await (await apiFetch(`${API_BASE_URL}/customers/${selectedCustomerId}`)).json();
      return { points: Number(json?.data?.loyalty_points ?? 0), due: Number(json?.data?.credit_balance ?? 0) / 100 };
    },
  });
  const [isChangingCustomer, setIsChangingCustomer] = useState(false);
  const [showCustomerRequiredAlert, setShowCustomerRequiredAlert] = useState(false);

  const searchInputRef = useRef<HTMLInputElement>(null);

  const loadProducts = async () => {
    setLoadingProducts(true);
    try {
      const data = await queryClient.fetchQuery({ queryKey: ["products"], queryFn: getProducts });
      setProducts(data);
    } catch (err: any) {
      toast.error(err.message || "Failed to load products");
    } finally {
      setLoadingProducts(false);
    }
  };

  const filteredProducts = useMemo(() => {
    const query = q.trim().toLowerCase();
    if (!query) return products;
    return products.filter((p) => {
      const matchesName = p.name.toLowerCase().includes(query);
      const matchesSku = p.sku.toLowerCase().includes(query);
      const matchesBarcode = p.barcode?.toLowerCase().includes(query);
      const matchesCategory = p.category?.toLowerCase().includes(query);
      return matchesName || matchesSku || matchesBarcode || matchesCategory;
    });
  }, [products, q]);

  const runCustomerSearch = async (query: string) => {
    setSearchingCustomer(true);
    try {
      const results = await searchCustomers(query);
      setCustomerSuggestions(results);
    } catch (err: any) {
      // Silently ignore search error
    } finally {
      setSearchingCustomer(false);
    }
  };

  useEffect(() => {
    if (products.length === 0) {
      loadProducts();
    } else {
      setLoadingProducts(false);
    }
    // Auto-focus search bar only on large desktop screens so Android/iOS soft keyboard doesn't pop up
    if (typeof window !== "undefined" && window.innerWidth >= 1024) {
      setTimeout(() => searchInputRef.current?.focus(), 200);
    }
    // Mount-only bootstrap: loadProducts is not memoised and `products.length` is only
    // an initial emptiness check, so listing either would re-load in a loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Flash green border on search bar when barcode scanner triggers (fast keystroke burst)
  const triggerScanFlash = useCallback(() => {
    setScanFlash(true);
    setTimeout(() => setScanFlash(false), 700);
  }, []);

  // Global keyboard shortcut system
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName?.toLowerCase();
      const isInput = tag === "input" || tag === "textarea" || tag === "select";

      // F2 — Focus product search bar
      if (e.key === "F2") {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        return;
      }

      // F8 — Instant cash checkout (only when no modal is open)
      if (e.key === "F8" && !showSlip && step < 0 && !showCustomerRequiredAlert) {
        e.preventDefault();
        if (payment !== "Cash") setPayment("Cash");
        runCheckout();
        return;
      }

      // Escape — Close dialogs / clear search
      if (e.key === "Escape") {
        if (showSlip) {
          return;
        } // Let dialog handle
        if (showCustomerRequiredAlert) {
          setShowCustomerRequiredAlert(false);
          return;
        }
        if (q && !isInput) {
          setQ("");
          return;
        }
        return;
      }

      // Slash (/) — Focus search
      if (e.key === "/" && !isInput) {
        e.preventDefault();
        searchInputRef.current?.focus();
        return;
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showSlip, step, showCustomerRequiredAlert, payment, q]);

  useEffect(() => {
    if (!customerQuery.trim()) {
      setCustomerSuggestions([]);
      return;
    }
    const timer = setTimeout(() => {
      runCustomerSearch(customerQuery);
    }, 300);
    return () => clearTimeout(timer);
  }, [customerQuery]);

  // Check if phone number exists in DB when mobile changes to 10 digits
  useEffect(() => {
    if (mobile.length === 10) {
      const found = customers.find((c) => c.mobile === mobile);
      if (found) {
        setSelectedCustomer(found);
      } else {
        apiFetch(`${API_BASE_URL}/customers/phone/${mobile}`)
          .then((res) => res.json())
          .then((json) => {
            if (json.success && json.data) {
              const c = json.data;
              const mapped = {
                id: String(c.id),
                name: c.name,
                mobile: c.phone,
                ltv: (c.lifetime_value ?? 0) / 100,
                visits: c.total_orders ?? 0,
                lastVisit: c.last_visit
                  ? new Date(c.last_visit).toLocaleDateString("en-IN", {
                      day: "numeric",
                      month: "short",
                      timeZone: "Asia/Kolkata",
                    })
                  : "Never",
                since: c.created_at
                  ? new Date(c.created_at).toLocaleDateString("en-IN", {
                      month: "short",
                      year: "numeric",
                      timeZone: "Asia/Kolkata",
                    })
                  : "Recently",
                email: c.email || undefined,
                address: c.address || undefined,
                notes: c.notes || undefined,
              };
              setSelectedCustomer(mapped);
              useApp.getState().addCustomer(mapped);
            }
          })
          .catch(() => {});
      }
    }
  }, [mobile, customers]);

  const handleCustomerQueryChange = (value: string) => {
    setCustomerQuery(value);
    setShowSuggestions(true);

    const sanitized = value.replace(/\D/g, "");
    if (sanitized.length === 10) {
      setMobile(sanitized);
      const found = customers.find((c) => c.mobile === sanitized);
      if (found) {
        setSelectedCustomer(found);
        setName(found.name);
      } else {
        setSelectedCustomer(null);
      }
    } else {
      setSelectedCustomer(null);
      if (!value.trim()) {
        setMobile("");
        setName("");
      } else {
        setName(value);
      }
    }
  };

  const knownCustomer = useMemo(() => {
    if (selectedCustomer && selectedCustomer.mobile === mobile) return selectedCustomer;
    return customers.find((c) => c.mobile === mobile);
  }, [mobile, customers, selectedCustomer]);

  const roundOffEnabled = useApp((s) => s.roundOffEnabled);
  const invPrefix = useApp((s) => s.invPrefix);
  const acceptedPaymentModes = useApp((s) => s.acceptedPaymentModes);

  const numericCartDiscount = parseFloat(cartDiscount) || 0;
  const totals = useMemo(() => {
    return cartTotals(cart, numericCartDiscount, discountMode, roundOffEnabled);
  }, [cart, numericCartDiscount, discountMode, roundOffEnabled]);
  const hasSelectedCustomer = mobile.length >= 10 && (name || knownCustomer);

  // Barcode scanners type the code and press Enter: add the exact barcode/SKU match (or the only result).
  const addFromSearch = () => {
    const code = q.trim().toLowerCase();
    if (!code) return;
    const exact = products.find((p) => p.barcode?.toLowerCase() === code || p.sku.toLowerCase() === code);
    const p = exact || (filteredProducts.length === 1 ? filteredProducts[0] : undefined);
    if (!p) {
      if (!filteredProducts.length) toast.error(`No product with code ${q.trim()}`);
      return;
    }
    if (p.stock <= 0) {
      toast.error(`${p.name} is out of stock`);
      return;
    }
    addToCart(p);
    setQ("");
    toast.success(`Added: ${p.name}`, { description: p.sku });
  };

  const getActiveCashierName = () => {
    try {
      const cached = localStorage.getItem("apka_cached_session");
      if (cached) {
        const parsed = JSON.parse(cached);
        if (parsed?.user?.name) return parsed.user.name;
      }
    } catch (_) {}
    return "Cashier";
  };

  const isOfflineOrNetworkFailure = (err: any) => {
    if (typeof navigator !== "undefined" && !navigator.onLine) return true;
    const msg = String(err?.message || "").toLowerCase();
    return (
      msg.includes("offline mode") ||
      msg.includes("network error") ||
      msg.includes("unavailable") ||
      msg.includes("failed to fetch") ||
      msg.includes("timeout") ||
      msg.includes("http error! status: 5")
    );
  };

  const runCheckout = async () => {
    console.log("[Checkout Flow] Checkout Started");
    if (cart.length === 0) {
      toast.error("Cart is empty");
      return;
    }

    const sanitizedMobile = (mobile || "").replace(/\D/g, "");
    const isCustomerMissing = sanitizedMobile.length < 10;
    if (payment === "Wallet" && isCustomerMissing) {
      toast.error("Udhaar needs the customer's mobile number.");
      return;
    }
    if (requireCustomerBeforeCheckout && isCustomerMissing) {
      setShowCustomerRequiredAlert(true);
      return;
    }

    try {
      setStep(1);
      const currentCustomerPhone = isCustomerMissing ? "0000000000" : sanitizedMobile;
      const currentCustomerName = isCustomerMissing
        ? "Walk-in Customer"
        : name.trim() || selectedCustomer?.name || `Customer - ${sanitizedMobile}`;
      const activeCashier = getActiveCashierName();

      const dto = {
        customerId:
          selectedCustomer && selectedCustomer.mobile === sanitizedMobile
            ? Number(selectedCustomer.id)
            : undefined,
        customerPhone: currentCustomerPhone,
        paymentMethod: payment,
        cashierName: activeCashier,
        subtotal: totals.subtotal,
        discount: totals.discount,
        gst: totals.gst,
        grandTotal: totals.total,
        // Server charges the full bill unless this is udhaar; points are taken off on the server.
        ...(payment === "Wallet" ? { paidAmount: Math.max(0, Number(paidNow) || 0) } : {}),
        ...(Number(redeemPoints) > 0 ? { redeemPoints: Math.floor(Number(redeemPoints)) } : {}),
        items: cart.map((l) => ({
          productId: Number(l.productId),
          quantity: l.qty,
          unitPrice: l.price,
          price: l.price,
          discount: l.discount,
          discountPercent: l.discount,
        })),
        customerName: currentCustomerName,
      };

      console.log("[Checkout Flow] API Request", dto);
      let res: any;
      try {
        res = await checkoutApi(dto);
      } catch (networkErr: any) {
        if (!isOfflineOrNetworkFailure(networkErr)) {
          throw networkErr;
        }
        if (payment === "Wallet" || Number(redeemPoints) > 0) {
          throw new Error("Udhaar and loyalty points need internet. Connect and try again, or take full payment.");
        }
        console.warn(
          "[Checkout Flow] Offline / network unreachable, saving to Offline Sales Queue:",
          networkErr,
        );
        const offlineId = `OFF-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
        const prefixClean = (invPrefix || "INV-").replace(/-+$/, "");
        const offlineInvoice = `${prefixClean}-OFF-${Date.now()}`;
        const offlineSalePayload: any = {
          offlineId,
          invoice_number: offlineInvoice,
          organization_id:
            typeof window !== "undefined" ? localStorage.getItem("currentOrgId") || "" : "",
          store_id:
            typeof window !== "undefined" ? localStorage.getItem("currentStoreId") || "" : "",
          customer_id:
            selectedCustomer && selectedCustomer.mobile === sanitizedMobile
              ? Number(selectedCustomer.id)
              : undefined,
          customer_phone: currentCustomerPhone,
          customer_name: currentCustomerName,
          cashier_name: activeCashier,
          items: cart.map((i: any) => ({
            product_id: Number(i.productId || i.id),
            name: i.name,
            unit_price: i.price,
            quantity: i.qty,
            discount: i.discount || 0,
            subtotal: (i.price || 0) * (i.qty || 1) * (1 - (i.discount || 0) / 100),
          })),
          subtotal: totals.subtotal,
          discount: totals.discount,
          tax: totals.gst,
          total_amount: totals.total,
          payment_method: payment,
          amount_paid: totals.total,
          balance: 0,
          change_amount: 0,
          created_at: new Date().toISOString(),
          syncStatus: "pending",
        };

        await queueOfflineSale(offlineSalePayload);
        refreshPendingCount();

        res = {
          success: true,
          saleId: offlineId,
          invoice: offlineInvoice,
          total: totals.total,
          grandTotal: totals.total,
          paidAmount: totals.total,
          balance: 0,
          subtotal: totals.subtotal,
          tax: totals.gst,
          gst: totals.gst,
          discount: totals.discount,
          paymentMethod: payment,
          cashierName: activeCashier,
          customerName: currentCustomerName,
          customerPhone: currentCustomerPhone,
          items: cart.map((i: any) => ({
            id: i.productId || i.id,
            productId: i.productId || i.id,
            name: i.name,
            qty: i.qty,
            price: i.price,
            discount: i.discount || 0,
            total: (i.price || 0) * (i.qty || 1) * (1 - (i.discount || 0) / 100),
          })),
          offline: true,
        };
        toast.info("Saved offline — will sync automatically when internet returns", {
          description: `Offline Receipt: ${offlineInvoice}`,
        });
      }

      setStep(CHECKOUT_STEPS.length);
      console.log("[Checkout Flow] Mutation Success");
      setCheckoutResult(res);

      // Locally decrement stock of purchased products in Zustand & React Query cache
      const purchasedMap = new Map<string, number>();
      cart.forEach((item) => {
        purchasedMap.set(item.productId, (purchasedMap.get(item.productId) || 0) + item.qty);
      });
      const currentProds = useApp.getState().products;
      if (currentProds && currentProds.length > 0) {
        const updatedProds = currentProds.map((p) => {
          const soldQty = purchasedMap.get(p.id);
          if (soldQty) {
            return { ...p, stock: Math.max(0, p.stock - soldQty) };
          }
          return p;
        });
        setProducts(updatedProds);
        queryClient.setQueryData(["products"], updatedProds);
      }

      clearCart();
      setCartDiscount("");
      setPaidNow("");
      setRedeemPoints("");
      if (selectedCustomerId) queryClient.invalidateQueries({ queryKey: ["customer-account", selectedCustomerId] });
      setCustomerQuery("");
      setSelectedCustomer(null);
      setMobile("");
      setName("");

      // Non-blocking targeted invalidations without storming background queries
      setTimeout(() => {
        queryClient.invalidateQueries({ queryKey: ["customers"] });
        queryClient.invalidateQueries({ queryKey: ["dashboard"], refetchType: "none" });
        queryClient.invalidateQueries({ queryKey: ["dashboard-trend"], refetchType: "none" });
        queryClient.invalidateQueries({ queryKey: ["reports"], refetchType: "none" });
        queryClient.invalidateQueries({ queryKey: ["products"], refetchType: "none" });
      }, 0);

      if (!res.offline) {
        if (res.whatsappPrepared === false && res.whatsappError) {
          toast.info(res.whatsappError, { description: `Invoice created: ${res.invoice}` });
        } else {
          toast.success("Sale complete", { description: `Invoice created: ${res.invoice}` });
        }
      }
      console.log("[Checkout Flow] Receipt Navigation");
      setShowSlip(true);
    } catch (err: any) {
      setStep(-1);
      toast.error(err.message || "Checkout failed");
    }
  };

  const finalizeSale = () => {
    setShowSlip(false);
    setStep(-1);
    setCheckoutResult(null);
    loadProducts();
  };

  const doPark = () => {
    if (cart.length === 0) {
      toast.error("Nothing to park");
      return;
    }
    parkSale();
    toast.success("Sale parked", { description: "Resume anytime from Parked list." });
  };

  const changeAmount = useMemo(() => {
    const tender = parseFloat(tenderAmount);
    const total = totals.total;
    if (!isNaN(tender) && tender >= total && total > 0) return tender - total;
    return null;
  }, [tenderAmount, totals.total]);

  const scrollToCartPanel = () => {
    const el = document.getElementById("billing-cart-panel");
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  };

  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_420px]">
      {/* LEFT: catalog */}
      <div className="space-y-4 min-w-0">
        <div className="card-soft p-3 sm:p-4">
          <div className="flex flex-wrap gap-2">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                ref={searchInputRef}
                id="billing-search"
                value={q}
                onChange={(e) => {
                  setQ(e.target.value);
                  // Detect barcode scanner burst input (fast keystrokes > 4 chars with rapid timing)
                  if (e.target.value.length > 4) triggerScanFlash();
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    addFromSearch();
                  }
                }}
                placeholder="Search item, SKU or barcode…"
                className={cn(
                  "h-11 rounded-xl pl-9 transition-all duration-300 text-sm",
                  scanFlash && "animate-scan-flash",
                )}
                aria-label="Product search — scan barcode or type name"
              />
              {q && (
                <button
                  onClick={() => {
                    setQ("");
                    searchInputRef.current?.focus();
                  }}
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1.5 text-muted-foreground hover:bg-muted"
                  aria-label="Clear search"
                >
                  <X className="size-4" />
                </button>
              )}
            </div>
            <ParkedSalesPopover />
          </div>
          {/* Keyboard shortcut hints (desktop only) */}
          <div className="mt-2 hidden lg:flex flex-wrap gap-2 text-[10px] text-muted-foreground">
            <span className="flex items-center gap-1">
              <span className="kbd">F2</span> Search
            </span>
            <span className="flex items-center gap-1">
              <span className="kbd">F8</span> Cash checkout
            </span>
            <span className="flex items-center gap-1">
              <span className="kbd">/</span> Focus
            </span>
          </div>
        </div>

        {loadingProducts ? (
          <ProductGridSkeleton />
        ) : filteredProducts.length === 0 ? (
          <div className="card-soft flex flex-col items-center justify-center p-10 text-center gap-3">
            <div className="grid size-16 place-items-center rounded-2xl bg-muted">
              <Package className="size-7 text-muted-foreground" />
            </div>
            <div className="text-sm font-semibold">No products found</div>
            <div className="text-xs text-muted-foreground max-w-xs">
              {q
                ? `No results for “${q}” — try a different name or SKU.`
                : "Your store catalog is empty. Add products to start billing."}
            </div>
            {q && (
              <button
                onClick={() => {
                  setQ("");
                  searchInputRef.current?.focus();
                }}
                className="text-xs font-medium text-primary hover:underline min-h-[44px] px-4"
              >
                Clear search
              </button>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-2.5 sm:gap-3 sm:grid-cols-3 xl:grid-cols-4">
            {filteredProducts.map((p) => {
              const cartItem = cart.find((item) => item.productId === p.id);
              const inCart = !!cartItem;
              const cartQty = cartItem ? cartItem.qty : 0;
              const isLowStock = p.stock > 0 && p.stock <= 5;
              const isOutOfStock = p.stock === 0;

              return (
                <div
                  key={p.id}
                  className={cn(
                    "card-soft flex flex-col text-left transition-all relative min-w-0",
                    "hover:border-foreground/20 hover:shadow-md",
                    inCart &&
                      "bg-emerald-50/70 border-emerald-500/30 dark:bg-emerald-950/20 dark:border-emerald-500/30",
                    isOutOfStock && "opacity-50",
                  )}
                >
                  <button
                    type="button"
                    onClick={() => addToCart(p)}
                    disabled={isOutOfStock}
                    className={cn(
                      "flex flex-col p-3 sm:p-4 text-left w-full h-full touch-manipulation active:scale-[0.97] rounded-2xl",
                      isOutOfStock && "cursor-not-allowed",
                    )}
                  >
                    {inCart && (
                      <span className="absolute right-2 top-2 rounded-full bg-emerald-500 px-2 py-0.5 text-[10px] font-bold text-white shadow-sm animate-scale-in">
                        ×{cartQty}
                      </span>
                    )}
                    {isLowStock && !inCart && (
                      <span className="absolute right-2 top-2 rounded-full bg-amber-500/90 px-1.5 py-0.5 text-[9px] font-bold text-white shadow-sm">
                        LOW
                      </span>
                    )}
                    {isOutOfStock && (
                      <span className="absolute right-2 top-2 rounded-full bg-rose-500/90 px-1.5 py-0.5 text-[9px] font-bold text-white">
                        OUT
                      </span>
                    )}
                    <div className="grid size-11 sm:size-12 place-items-center overflow-hidden rounded-xl bg-muted text-2xl">
                      {p.image ? (
                        <img src={p.image} alt="" className="size-full object-cover" />
                      ) : (
                        p.emoji
                      )}
                    </div>
                    <div className="mt-2.5 line-clamp-1 text-sm font-semibold">{p.name}</div>
                    <div className="text-[11px] text-muted-foreground truncate">{p.sku}</div>
                    <div className="mt-2 flex items-center justify-between gap-1 w-full pr-6">
                      <span className="tabular text-sm font-bold text-money truncate">
                        {inr(p.price)}
                      </span>
                      <span
                        className={cn(
                          "text-[11px] tabular font-medium shrink-0",
                          isOutOfStock
                            ? "text-rose-500"
                            : isLowStock
                              ? "text-amber-600 dark:text-amber-400"
                              : "text-muted-foreground",
                        )}
                      >
                        {isOutOfStock ? "Out" : `${p.stock} left`}
                      </span>
                    </div>
                  </button>
                  <button
                    type="button"
                    title="Edit Selling Price"
                    onClick={() => {
                      setQuickPriceProduct(p);
                      setQuickPriceOpen(true);
                    }}
                    className="absolute bottom-2.5 right-2 p-2 rounded-lg hover:bg-muted/80 text-muted-foreground hover:text-foreground transition-colors"
                    aria-label={`Edit price for ${p.name}`}
                  >
                    <Pencil className="size-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* RIGHT: cart */}
      <div
        id="billing-cart-panel"
        className="scroll-mt-20 min-w-0 lg:sticky lg:top-20 lg:h-[calc(100vh-6rem)]"
      >
        <div className="card-soft flex h-full flex-col">
          <div className="flex items-center justify-between border-b border-border p-4">
            <div>
              <div className="text-sm font-semibold">Current cart</div>
              <div className="text-xs text-muted-foreground">
                {cart.length} item{cart.length === 1 ? "" : "s"}
              </div>
            </div>
            <div className="flex gap-1">
              {cart.length > 0 && (
                <>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={doPark}
                    className="text-muted-foreground"
                  >
                    <PauseCircle className="mr-1 size-4" /> Hold
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={clearCart}
                    className="text-muted-foreground"
                  >
                    Clear
                  </Button>
                </>
              )}
            </div>
          </div>

          <div className="flex-1 overflow-auto">
            {cart.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center p-8 text-center gap-3">
                <div className="grid size-16 place-items-center rounded-2xl bg-muted">
                  <ScanBarcode className="size-7 text-muted-foreground" />
                </div>
                <div>
                  <div className="text-sm font-semibold text-foreground">Cart is empty</div>
                  <div className="mt-1 text-xs text-muted-foreground max-w-[180px]">
                    Scan a barcode or tap a product to start billing.
                  </div>
                </div>
                <div className="mt-2 space-y-1.5 text-left">
                  {[
                    { step: "1", text: "Search or scan product" },
                    { step: "2", text: "Select payment method" },
                    { step: "3", text: "Press F8 to checkout" },
                  ].map((s) => (
                    <div
                      key={s.step}
                      className="flex items-center gap-2 text-xs text-muted-foreground"
                    >
                      <span className="grid size-5 place-items-center rounded-full bg-muted text-[10px] font-bold text-foreground shrink-0">
                        {s.step}
                      </span>
                      {s.text}
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <ul className="divide-y divide-border">
                {cart.map((l) => (
                  <li key={l.productId} className="p-4 animate-fade-in">
                    <div className="flex items-start gap-3">
                      <div className="grid size-10 shrink-0 place-items-center rounded-xl bg-muted text-xl">
                        {l.emoji}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="truncate text-sm font-medium">{l.name}</div>
                            <div className="text-[11px] text-muted-foreground">
                              {inr(l.price)} · GST {l.gst}%
                            </div>
                          </div>
                          <button
                            onClick={() => remove(l.productId)}
                            className="rounded-xl p-2 text-muted-foreground hover:bg-muted hover:text-danger active:scale-95 transition-transform"
                            title="Remove item"
                          >
                            <Trash2 className="size-4" />
                          </button>
                        </div>
                        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                          <div className="inline-flex items-center rounded-xl border border-border bg-elevated shadow-xs">
                            <button
                              onClick={() => dec(l.productId)}
                              className="grid size-10 place-items-center rounded-l-xl hover:bg-muted active:bg-muted/80 text-foreground transition-colors"
                            >
                              <Minus className="size-4" />
                            </button>
                            <span className="tabular w-9 text-center text-sm font-bold">
                              {l.qty}
                            </span>
                            <button
                              onClick={() => inc(l.productId)}
                              className="grid size-10 place-items-center rounded-r-xl hover:bg-muted active:bg-muted/80 text-foreground transition-colors"
                            >
                              <Plus className="size-4" />
                            </button>
                          </div>
                          <div className="flex items-center gap-1">
                            <span className="text-[11px] font-medium text-muted-foreground">
                              Disc
                            </span>
                            <input
                              type="number"
                              min={0}
                              max={100}
                              value={l.discount}
                              onChange={(e) =>
                                setLineDiscount(l.productId, Number(e.target.value) || 0)
                              }
                              className="tabular h-9 w-14 rounded-lg border border-border bg-elevated px-1.5 text-center text-xs font-semibold"
                            />
                            <span className="text-[11px] font-medium text-muted-foreground">%</span>
                          </div>
                          <div className="tabular text-sm font-bold text-money">
                            {inr(l.price * l.qty * (1 - l.discount / 100))}
                          </div>
                        </div>
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="space-y-3 border-t border-border p-4">
            <div className="rounded-xl border border-border bg-muted/40 p-3">
              <div className="mb-2 flex items-center justify-between">
                <label className="text-xs font-medium text-muted-foreground">Customer</label>
                {hasSelectedCustomer && knownCustomer && (
                  <Badge
                    variant="secondary"
                    className="rounded-full bg-success/15 text-success-foreground"
                  >
                    Returning Customer
                  </Badge>
                )}
                {hasSelectedCustomer && !knownCustomer && mobile.length >= 10 && (
                  <Badge
                    variant="secondary"
                    className="rounded-full bg-warn/25 text-warn-foreground"
                  >
                    New Customer
                  </Badge>
                )}
              </div>

              {!isChangingCustomer ? (
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <div className="grid size-9 place-items-center rounded-lg bg-elevated">
                      <User className="size-4 text-muted-foreground" />
                    </div>
                    <div>
                      <div className="text-sm font-semibold text-foreground">
                        {hasSelectedCustomer ? knownCustomer?.name || name : "Walk-in Customer"}
                      </div>
                      <div className="text-xs text-muted-foreground flex items-center gap-1.5">
                        {hasSelectedCustomer ? knownCustomer?.phone || mobile : "Default Customer"}
                      </div>
                      {hasSelectedCustomer && knownCustomer && (
                        <div className="text-[10px] text-muted-foreground mt-0.5">
                          LTV{" "}
                          {inr(
                            (knownCustomer.lifetime_value || knownCustomer.ltv * 100 || 0) / 100,
                          )}{" "}
                          · {knownCustomer.total_orders ?? knownCustomer.visits ?? 0} visits
                        </div>
                      )}
                    </div>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setIsChangingCustomer(true)}
                    className="h-8 rounded-lg text-xs"
                  >
                    Change
                  </Button>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="relative">
                    <div className="flex items-center gap-2">
                      <div className="grid size-9 place-items-center rounded-lg bg-elevated">
                        <User className="size-4 text-muted-foreground" />
                      </div>
                      <Input
                        placeholder="Search Name or Mobile..."
                        value={customerQuery}
                        onChange={(e) => handleCustomerQueryChange(e.target.value)}
                        onFocus={() => setShowSuggestions(true)}
                        className="h-10 rounded-lg text-xs sm:text-sm"
                      />
                      {searchingCustomer && (
                        <Loader2 className="absolute right-3 top-1/2 size-4 -translate-y-1/2 animate-spin text-muted-foreground" />
                      )}
                    </div>

                    {showSuggestions && customerQuery && (
                      <div className="absolute left-0 right-0 z-50 mt-1 max-h-60 overflow-y-auto rounded-xl border border-border bg-elevated shadow-lg animate-in fade-in slide-in-from-top-1 duration-200">
                        {customerSuggestions.length === 0 ? (
                          <div className="p-3 text-center text-xs text-muted-foreground">
                            No customer found.
                          </div>
                        ) : (
                          <div className="divide-y divide-border">
                            {customerSuggestions.map((c) => (
                              <button
                                key={c.id}
                                type="button"
                                onClick={() => {
                                  setMobile(c.phone);
                                  setName(c.name);
                                  setSelectedCustomer({
                                    id: c.id,
                                    name: c.name,
                                    mobile: c.phone,
                                    lifetime_value: c.lifetime_value,
                                    total_orders: c.total_orders,
                                    last_visit: c.last_visit,
                                  });
                                  setCustomerQuery(c.name);
                                  setShowSuggestions(false);
                                  setIsChangingCustomer(false);
                                }}
                                className="w-full text-left px-3 py-2.5 hover:bg-muted text-xs flex justify-between items-center transition-colors"
                              >
                                <div>
                                  <div className="font-semibold text-foreground">{c.name}</div>
                                  <div className="text-[10px] text-muted-foreground">{c.phone}</div>
                                </div>
                                <div className="text-right text-[10px] text-muted-foreground">
                                  <div>{c.total_orders} visits</div>
                                  <div>LTV {inr(c.lifetime_value / 100)}</div>
                                </div>
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="space-y-2 border-t border-border/30 pt-2">
                    <div className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wide">
                      Or Enter New Customer Details
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <Input
                        placeholder="Mobile"
                        value={mobile}
                        maxLength={10}
                        onChange={(e) => {
                          const val = e.target.value.replace(/\D/g, "");
                          setMobile(val);
                          if (val.length === 10) {
                            const found = customers.find((c) => c.mobile === val);
                            if (found) {
                              setSelectedCustomer(found);
                              setName(found.name);
                              setCustomerQuery(found.name);
                            } else {
                              setSelectedCustomer(null);
                            }
                          } else {
                            setSelectedCustomer(null);
                          }
                        }}
                        className="h-9 rounded-lg text-xs"
                      />
                      <Input
                        placeholder="Name"
                        value={name}
                        onChange={(e) => {
                          setName(e.target.value);
                          if (selectedCustomer && selectedCustomer.name !== e.target.value) {
                            setSelectedCustomer(null);
                          }
                        }}
                        className="h-9 rounded-lg text-xs"
                      />
                    </div>
                  </div>

                  <div className="flex justify-end gap-2 border-t border-border/30 pt-2">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setMobile("");
                        setName("");
                        setCustomerQuery("");
                        setSelectedCustomer(null);
                        if (!requireCustomerBeforeCheckout) {
                          setIsChangingCustomer(false);
                        }
                      }}
                      className="h-8 rounded-lg text-xs text-rose-500 hover:text-rose-600 hover:bg-rose-500/5"
                    >
                      Clear / Reset
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setIsChangingCustomer(false)}
                      className="h-8 rounded-lg text-xs"
                    >
                      Done
                    </Button>
                  </div>
                </div>
              )}
            </div>

            <div>
              <div className="mb-1.5 text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                Payment method
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                {payments
                  .filter(
                    (p) =>
                      !acceptedPaymentModes ||
                      acceptedPaymentModes.length === 0 ||
                      acceptedPaymentModes.includes(p.label),
                  )
                  .map((p) => (
                    <button
                      key={p.label}
                      type="button"
                      onClick={() => {
                        setPayment(p.label);
                        if (p.label !== "Cash") setTenderAmount("");
                      }}
                      className={cn(
                        "rounded-xl border p-2.5 min-h-[48px] text-center transition-all duration-150 touch-manipulation",
                        payment === p.label
                          ? "border-primary bg-primary text-primary-foreground shadow-sm ring-2 ring-primary/20"
                          : "border-border hover:border-foreground/30 hover:bg-muted/50",
                      )}
                    >
                      <div className="text-xs font-bold">
                        {p.label === "Wallet" ? "Udhaar / Credit" : p.label}
                      </div>
                      <div
                        className={cn(
                          "text-[10px] mt-0.5",
                          payment === p.label ? "opacity-80" : "text-muted-foreground",
                        )}
                      >
                        {p.hint}
                      </div>
                    </button>
                  ))}
              </div>

              {/* Cash tender chips — only for Cash payment */}
              {payment === "Cash" && cart.length > 0 && (
                <div className="mt-3 space-y-2">
                  <div className="flex items-center gap-1.5">
                    <Banknote className="size-3.5 text-muted-foreground" />
                    <span className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wide">
                      Quick Tender
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {CASH_NOTES.map((note) => (
                      <button
                        key={note}
                        className="cash-chip"
                        onClick={() => setTenderAmount(String(note))}
                        aria-label={`Tender ₹${note}`}
                      >
                        ₹{note}
                      </button>
                    ))}
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="relative flex-1">
                      <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">
                        ₹
                      </span>
                      <input
                        type="number"
                        inputMode="numeric"
                        placeholder="Tender amount"
                        value={tenderAmount}
                        onChange={(e) => setTenderAmount(e.target.value)}
                        className="h-9 w-full rounded-lg border border-border bg-elevated pl-6 pr-3 text-sm font-semibold tabular focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-1"
                      />
                    </div>
                    {changeAmount !== null && (
                      <div className="animate-count-up rounded-lg bg-emerald-500/10 border border-emerald-500/20 px-3 py-1.5 text-center">
                        <div className="text-[9px] font-semibold text-emerald-600 dark:text-emerald-400 uppercase tracking-wide">
                          Change
                        </div>
                        <div className="tabular text-sm font-extrabold text-emerald-600 dark:text-emerald-400">
                          {inr(changeAmount)}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}
              {payment === "Wallet" && cart.length > 0 && (
                <div className="mt-3 space-y-1.5 rounded-xl border border-amber-500/30 bg-amber-500/5 p-2.5">
                  <label className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wide" htmlFor="paid-now">
                    Paid now (rest goes to udhaar)
                  </label>
                  <div className="relative">
                    <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">₹</span>
                    <input
                      id="paid-now"
                      type="number"
                      inputMode="decimal"
                      min={0}
                      placeholder="0"
                      value={paidNow}
                      onChange={(e) => setPaidNow(e.target.value)}
                      className="h-9 w-full rounded-lg border border-border bg-elevated pl-6 pr-3 text-sm font-semibold tabular"
                    />
                  </div>
                  <div className="text-xs text-amber-700 dark:text-amber-400">
                    Udhaar on this bill: {inr(Math.max(0, totals.total - (Number(redeemPoints) || 0) * pointValue - (Number(paidNow) || 0)))}
                  </div>
                </div>
              )}

              {selectedCustomerId > 0 && customerAccount && (customerAccount.due !== 0 || (loyaltyOn && customerAccount.points > 0)) && (
                <div className="mt-3 space-y-1.5 rounded-xl border border-border bg-surface p-2.5 text-xs">
                  <div className="flex justify-between gap-2">
                    {customerAccount.due !== 0 && (
                      <span className={customerAccount.due > 0 ? "font-semibold text-rose-600" : "font-semibold text-emerald-600"}>
                        {customerAccount.due > 0 ? `Old udhaar: ${inr(customerAccount.due)}` : `Advance: ${inr(-customerAccount.due)}`}
                      </span>
                    )}
                    {loyaltyOn && customerAccount.points > 0 && (
                      <span className="font-semibold text-primary">{customerAccount.points} points</span>
                    )}
                  </div>
                  {loyaltyOn && customerAccount.points > 0 && cart.length > 0 && (
                    <div className="flex items-center gap-2">
                      <label htmlFor="redeem-points" className="whitespace-nowrap text-muted-foreground">Use points</label>
                      <input
                        id="redeem-points"
                        type="number"
                        inputMode="numeric"
                        min={0}
                        max={customerAccount.points}
                        placeholder="0"
                        value={redeemPoints}
                        onChange={(e) =>
                          setRedeemPoints(e.target.value === "" ? "" : String(Math.min(customerAccount.points, Math.max(0, Math.floor(Number(e.target.value) || 0)))))
                        }
                        className="h-8 w-24 rounded-lg border border-border bg-elevated px-2 text-sm font-semibold tabular"
                      />
                      {Number(redeemPoints) > 0 && <span className="text-emerald-600">−{inr(Number(redeemPoints) * pointValue)}</span>}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Cart / Overall Discount */}
            <div className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-surface border border-border">
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-foreground">Discount</span>
                <div className="flex rounded-lg bg-muted border border-border p-0.5 text-[10px] font-bold">
                  <button
                    type="button"
                    onClick={() => setDiscountMode("percent")}
                    className={cn(
                      "px-2 py-0.5 rounded-md transition-all",
                      discountMode === "percent"
                        ? "bg-primary text-primary-foreground shadow-sm"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    %
                  </button>
                  <button
                    type="button"
                    onClick={() => setDiscountMode("fixed")}
                    className={cn(
                      "px-2 py-0.5 rounded-md transition-all",
                      discountMode === "fixed"
                        ? "bg-primary text-primary-foreground shadow-sm"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    ₹
                  </button>
                </div>
              </div>
              <div className="flex items-center gap-1">
                <input
                  type="number"
                  min={0}
                  max={discountMode === "percent" ? 100 : undefined}
                  value={cartDiscount}
                  placeholder="0"
                  onChange={(e) => setCartDiscount(e.target.value)}
                  className="tabular h-8 w-20 rounded-lg border border-border bg-elevated px-2 text-right text-xs font-bold focus-visible:outline-2 focus-visible:outline-ring"
                />
                <span className="text-xs font-bold text-muted-foreground w-3 text-center">
                  {discountMode === "percent" ? "%" : "₹"}
                </span>
              </div>
            </div>

            <div className="tabular space-y-1 rounded-xl bg-muted/40 p-3 text-sm">
              <Row label="Subtotal" value={inr(totals.subtotal)} />
              <Row label="Discount" value={`− ${inr(totals.discount)}`} muted />
              <Row label="GST" value={inr(totals.gst)} muted />
              <div className="my-1 border-t border-border" />
              <Row label="Grand total" value={inr(totals.total)} bold />
            </div>

            <div className="space-y-2">
              <Button
                onClick={runCheckout}
                className="h-14 w-full rounded-xl text-base font-bold gap-2 shadow-md hover:shadow-lg active:scale-[0.99] transition-all duration-150"
              >
                <Zap className="size-5" />
                Checkout
                <span className="ml-auto flex items-center gap-1 text-xs opacity-70">
                  <span
                    className="kbd"
                    style={{
                      background: "rgba(255,255,255,0.15)",
                      color: "inherit",
                      borderColor: "rgba(255,255,255,0.25)",
                    }}
                  >
                    F8
                  </span>
                </span>
              </Button>
              {cart.length > 0 && (
                <div className="text-center text-[10px] text-muted-foreground">
                  {cart.length} item{cart.length !== 1 ? "s" : ""} in cart
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Sticky Mobile Cart Summary Bar (visible on mobile/tablet when cart has items) */}
      {cart.length > 0 && !showSlip && step < 0 && (
        <div className="lg:hidden fixed left-3 right-3 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-25">
          <div className="rounded-2xl border border-primary/20 bg-primary text-primary-foreground shadow-lg px-4 py-3 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-[11px] opacity-85 font-medium">
                {cart.reduce((acc, item) => acc + item.qty, 0)} item(s) · {payment}
              </div>
              <div className="text-base font-extrabold tabular truncate">{inr(totals.total)}</div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={scrollToCartPanel}
                className="h-10 rounded-xl text-xs font-bold px-3"
              >
                Review Cart
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={runCheckout}
                className="h-10 rounded-xl text-xs font-bold px-3.5 bg-emerald-500 hover:bg-emerald-600 text-white border-0 gap-1"
              >
                <Zap className="size-3.5" /> Pay
              </Button>
            </div>
          </div>
        </div>
      )}

      <CheckoutDialog open={step >= 0 && !showSlip} step={step} />
      <SlipDialog open={showSlip} onClose={finalizeSale} result={checkoutResult} />
      <Dialog open={showCustomerRequiredAlert} onOpenChange={setShowCustomerRequiredAlert}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-rose-500">
              Customer Required
            </DialogTitle>
          </DialogHeader>
          <div className="py-2 text-sm text-muted-foreground">
            Please select a customer before completing this sale.
          </div>
          <div className="mt-4 flex justify-end gap-2">
            <Button variant="outline" onClick={() => setShowCustomerRequiredAlert(false)}>
              Cancel
            </Button>
            <Button
              onClick={() => {
                setShowCustomerRequiredAlert(false);
                setIsChangingCustomer(true);
                setTimeout(() => {
                  const searchInput = document.querySelector(
                    "input[placeholder='Search Name or Mobile...']",
                  );
                  if (searchInput) {
                    (searchInput as HTMLInputElement).focus();
                  }
                }, 100);
              }}
            >
              Select Customer
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <EditProductPriceDialog
        product={quickPriceProduct}
        open={quickPriceOpen}
        onOpenChange={setQuickPriceOpen}
      />
    </div>
  );
}

function Row({
  label,
  value,
  muted,
  bold,
}: {
  label: string;
  value: string;
  muted?: boolean;
  bold?: boolean;
}) {
  return (
    <div className="flex items-center justify-between">
      <span className={cn(muted && "text-muted-foreground", bold && "text-base font-semibold")}>
        {label}
      </span>
      <span className={cn(bold && "text-base font-semibold")}>{value}</span>
    </div>
  );
}

function CheckoutDialog({ open, step }: { open: boolean; step: number }) {
  return (
    <Dialog open={open}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Processing sale</DialogTitle>
        </DialogHeader>
        <ul className="space-y-2">
          {CHECKOUT_STEPS.map((label, i) => {
            const done = i < step;
            const active = i === step;
            return (
              <li
                key={label}
                className={cn(
                  "flex items-center gap-3 rounded-xl border p-3 text-sm transition-colors",
                  done && "border-success/30 bg-success/5",
                  active && "border-foreground/30 bg-muted/40",
                  !done && !active && "border-border opacity-60",
                )}
              >
                {done ? (
                  <CheckCircle2 className="size-4 text-success" />
                ) : active ? (
                  <Loader2 className="size-4 animate-spin text-foreground" />
                ) : (
                  <div className="size-4 rounded-full border border-border" />
                )}
                <span className={cn(done && "text-muted-foreground line-through")}>{label}</span>
              </li>
            );
          })}
        </ul>
      </DialogContent>
    </Dialog>
  );
}

export function SlipDialog({
  open,
  onClose,
  result,
}: {
  open: boolean;
  onClose: () => void;
  result: any;
}) {
  const invoiceId = result?.invoice;
  const [printing, setPrinting] = useState(false);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [sharingWhatsApp, setSharingWhatsApp] = useState(false);
  const [voidDialogOpen, setVoidDialogOpen] = useState(false);
  const [voidReason, setVoidReason] = useState("");
  const [voiding, setVoiding] = useState(false);
  const [showMoreActions, setShowMoreActions] = useState(false);
  const [confirmInvoiceNumber, setConfirmInvoiceNumber] = useState("");

  const queryClient = useQueryClient();
  const role = useApp((s) => s.role);
  const shopName = useApp((s) => s.shopName);
  const storeAddress = useApp((s) => s.storeAddress);
  const storePhone = useApp((s) => s.storePhone);
  const storeEmail = useApp((s) => s.storeEmail);
  const gstin = useApp((s) => s.gstin);
  const logo = useApp((s) => s.logo);
  const upiId = useApp((s) => s.upiId);
  const receiptFooter = useApp((s) => s.receiptFooter);
  const thankYouMessage = useApp((s) => s.thankYouMessage);
  const primaryColor = useApp((s) => s.primaryColor);

  const isOfflineSale = Boolean(result?.offline);

  const { data: remoteReceipt, isLoading: remoteLoading } = useQuery({
    queryKey: ["receipt", invoiceId],
    queryFn: () => getSaleReceipt(invoiceId),
    enabled: open && !!invoiceId && !isOfflineSale,
    retry: 1,
  });

  const offlineReceiptFallback = useMemo(() => {
    if (!result || !invoiceId) return null;
    if (!isOfflineSale && remoteReceipt) return null;
    const now = new Date();
    const totalVal = Number(result.grandTotal ?? result.total ?? 0);
    const cleanShop = shopName || "Apka Bill Store";
    const upiPayload = upiId
      ? `upi://pay?pa=${encodeURIComponent(upiId)}&pn=${encodeURIComponent(cleanShop)}&am=${totalVal.toFixed(2)}&cu=INR&tn=${encodeURIComponent(invoiceId)}`
      : "";
    return {
      invoiceNumber: invoiceId,
      date: now.toLocaleDateString("en-IN"),
      time: now.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }),
      cashier: result.cashierName || "Cashier",
      paymentMethod: result.paymentMethod || "Cash",
      status: "COMPLETED",
      offline: isOfflineSale,
      shop: {
        name: cleanShop,
        address: storeAddress || "",
        phone: storePhone || "",
        email: storeEmail || "",
        gstin: gstin || "",
        logo: logo || "",
      },
      customer: {
        name: result.customerName || "Walk-in Customer",
        phone: result.customerPhone === "0000000000" ? "" : result.customerPhone || "",
      },
      items: (result.items || []).map((it: any) => ({
        productId: it.productId || it.id,
        name: it.name,
        qty: it.qty ?? it.quantity ?? 1,
        price: it.price ?? 0,
        discount: it.discount ?? 0,
        lineTotal: it.total ?? it.lineTotal ?? 0,
      })),
      subtotal: Number(result.subtotal ?? totalVal),
      discount: Number(result.discount ?? 0),
      gst: Number(result.gst ?? result.tax ?? 0),
      grandTotal: totalVal,
      paidAmount: Number(result.paidAmount ?? result.amount_paid ?? totalVal),
      balance: Number(
        result.balance ?? Math.max(0, totalVal - Number(result.paidAmount ?? result.amount_paid ?? totalVal)),
      ),
      upiPayload,
      thankYouMessage: thankYouMessage || receiptFooter || "Thank you for choosing us!",
    };
  }, [
    result,
    invoiceId,
    isOfflineSale,
    remoteReceipt,
    shopName,
    storeAddress,
    storePhone,
    storeEmail,
    gstin,
    logo,
    upiId,
    receiptFooter,
    thankYouMessage,
  ]);

  const receipt = remoteReceipt || offlineReceiptFallback;
  const isLoading = !isOfflineSale && remoteLoading && !offlineReceiptFallback;

  const activeProfile = printerProfileService.getActiveProfile();
  const showLogo = activeProfile?.showLogo ?? true;
  const showQr = activeProfile?.showQr ?? true;
  const showBarcode = activeProfile?.showBarcode ?? true;

  const handlePrint = async () => {
    if (!receipt) return;
    setPrinting(true);
    try {
      const ok = await printerService.print(receipt);
      if (ok) {
        toast.success("Receipt printed successfully");
        if (!isOfflineSale) {
          await logSaleAudit(
            receipt.invoiceNumber,
            "INVOICE_PRINT",
            `${role} printed Invoice ${receipt.invoiceNumber}`,
          ).catch(() => {});
        }
      } else {
        toast.error("Printer did not complete job. Sale is saved safely.", {
          action: {
            label: "Retry Print",
            onClick: () => {
              handlePrint();
            },
          },
        });
      }
    } catch (err: any) {
      toast.error((err.message || "Failed to print receipt") + " — Sale is saved safely.", {
        action: {
          label: "Retry Print",
          onClick: () => {
            handlePrint();
          },
        },
      });
    } finally {
      setPrinting(false);
    }
  };

  const handlePrintKot = async () => {
    setPrinting(true);
    try {
      const kotData = result?.kot || {
        kotNumber: result?.kot?.kotNumber || "1",
        invoiceNumber: receipt?.invoiceNumber,
        storeName: receipt?.shop?.name || "Kitchen",
        items:
          result?.kot?.items ||
          receipt?.items?.filter((it: any) => it.is_kitchen_item || it.isKitchenItem) ||
          [],
      };
      const ok = await printerService.printKot(kotData);
      if (ok) {
        toast.success("Kitchen KOT printed successfully");
      }
    } catch (err: any) {
      toast.error(err.message || "Failed to print KOT");
    } finally {
      setPrinting(false);
    }
  };

  const handleWhatsApp = async () => {
    if (!receipt) return;

    setSharingWhatsApp(true);
    try {
      const shareResult = await shareInvoiceToWhatsApp(receipt, {
        shopName,
        address: storeAddress,
        phone: storePhone,
        email: storeEmail,
        gstin,
        logo,
        receiptFooter,
        thankYouMessage,
        primaryColor,
      });

      if (shareResult.mode === "cancelled") {
        toast.info("Share cancelled");
        return;
      }

      toast.success(shareResult.message, {
        action: shareResult.whatsappUrl
          ? {
              label: "Open WhatsApp",
              onClick: () => window.open(shareResult.whatsappUrl, "_blank"),
            }
          : undefined,
      });
      if (!isOfflineSale) {
        await logSaleAudit(
          receipt.invoiceNumber,
          "INVOICE_SHARE",
          `${role} shared invoice ${receipt.invoiceNumber} (${shareResult.mode})`,
        ).catch(() => {});
      }
    } catch (err: any) {
      toast.error(err?.message || "Failed to generate invoice image for sharing");
    } finally {
      setSharingWhatsApp(false);
    }
  };

  const handleDownloadPdf = async () => {
    if (!receipt) return;
    console.log("[Checkout Flow] PDF");
    setDownloadingPdf(true);
    try {
      const blob = await downloadSalePdf(receipt.invoiceNumber);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${receipt.invoiceNumber}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast.success("PDF downloaded");
      await logSaleAudit(
        receipt.invoiceNumber,
        "INVOICE_PDF",
        `${role} downloaded PDF for ${receipt.invoiceNumber}`,
      );
      console.log("[Checkout Flow] Completed");
    } catch (err: any) {
      toast.error(err.message || "Failed to download PDF");
    } finally {
      setDownloadingPdf(false);
    }
  };

  const handleCopyLink = () => {
    if (!receipt?.publicToken) {
      toast.error("No public link available for this invoice");
      return;
    }
    const link = getSalePublicLink(receipt.publicToken);
    navigator.clipboard
      .writeText(link)
      .then(() => {
        toast.success("Invoice link copied to clipboard");
      })
      .catch(() => {
        toast.error("Failed to copy link");
      });
  };

  const handleDuplicateInvoice = async () => {
    if (!receipt) return;
    try {
      // 1. Clear cart
      useApp.getState().clearCart();

      // 2. Map items with quantities, discounts, and customer details back to cart
      const storeProducts = useApp.getState().products;
      const duplicatedCartLines = receipt.items.map((item: any) => {
        const matchingProd = storeProducts.find((p) => String(p.id) === String(item.productId));
        return {
          productId: String(item.productId),
          name: item.name,
          price: item.price,
          gst: item.gst,
          qty: item.qty,
          discount: Math.round(item.discount * 100), // convert 0.1 to 10
          emoji: matchingProd?.emoji || "🛍️",
        };
      });

      useApp.setState({
        cart: duplicatedCartLines,
        customerMobile: receipt.customer.phone === "0000000000" ? "" : receipt.customer.phone || "",
        customerName:
          receipt.customer.name === "Walk-in Customer" ? "" : receipt.customer.name || "",
        payment: receipt.paymentMethod,
      });

      await logSaleAudit(
        receipt.invoiceNumber,
        "INVOICE_DUPLICATE",
        `${role} duplicated Invoice ${receipt.invoiceNumber}`,
      );
      toast.success("Invoice items and customer copied to checkout cart");
      onClose();
    } catch (err: any) {
      toast.error("Failed to duplicate invoice: " + err.message);
    }
  };

  const handleVoidInvoice = async () => {
    if (!voidReason) {
      toast.error("Please select a reason to void the invoice");
      return;
    }
    if (confirmInvoiceNumber.trim().toUpperCase() !== receipt.invoiceNumber.toUpperCase()) {
      toast.error("Invoice number does not match");
      return;
    }
    setVoiding(true);
    try {
      const res = await apiFetch(`${API_BASE_URL}/invoices/${receipt.invoiceNumber}/void`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ reason: voidReason }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || "Failed to void invoice");
      }
      toast.success("Invoice voided successfully");
      setVoidDialogOpen(false);
      setConfirmInvoiceNumber("");
      setVoidReason("");

      queryClient.invalidateQueries({ queryKey: ["receipt", invoiceId] });
      queryClient.invalidateQueries({ queryKey: ["reports"] });
      queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      queryClient.invalidateQueries({ queryKey: ["customer-invoices"] });
    } catch (err: any) {
      toast.error(err.message || "Failed to void invoice");
    } finally {
      setVoiding(false);
    }
  };

  if (!result) return null;

  console.log("[Checkout Flow] Receipt Render", { isLoading, hasReceipt: !!receipt });
  if (isLoading || !receipt) {
    return (
      <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
        <DialogContent className="sm:max-w-md">
          <div className="flex h-40 items-center justify-center">
            <Loader2 className="size-6 animate-spin text-muted-foreground" />
          </div>
        </DialogContent>
      </Dialog>
    );
  }

  const canVoidAction = role === "Admin" || role === "Manager";

  return (
    <>
      <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
        <DialogContent className="sm:max-w-md max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-center font-mono flex items-center justify-center gap-2">
              <span>Apka Bill Receipt</span>
              {receipt.offline && (
                <Badge variant="outline" className="text-[10px] border-amber-500/40 text-amber-600">
                  Saved Offline
                </Badge>
              )}
            </DialogTitle>
          </DialogHeader>

          {/* 58mm Thermal Receipt Preview Layout */}
          <div className="mx-auto w-[280px] border border-neutral-300 bg-white p-4 font-mono text-[11px] leading-relaxed text-black shadow-inner relative overflow-hidden">
            {/* Watermark for VOID invoices */}
            {receipt.status === "VOID" && (
              <div
                className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 -rotate-[30deg] font-black pointer-events-none select-none z-50 text-center uppercase tracking-widest text-red-500/15 border-4 border-red-500/15 rounded-xl px-4 py-1"
                style={{ fontSize: "36px" }}
              >
                VOID
              </div>
            )}

            <div className="text-center">
              {showLogo && receipt.shop.logo && (
                <div className="mb-2 flex justify-center">
                  <img
                    src={receipt.shop.logo}
                    alt={receipt.shop.name}
                    className="max-h-12 max-w-[120px] object-contain"
                  />
                </div>
              )}
              <div className="text-sm font-bold uppercase tracking-wider">{receipt.shop.name}</div>
              <div className="text-[9px] text-neutral-500">{receipt.shop.address}</div>
              <div className="text-[9px] text-neutral-500">PH: {receipt.shop.phone}</div>
              <div className="text-[9px] text-neutral-500">GSTIN: {receipt.shop.gstin}</div>
            </div>

            <div className="my-2 border-t border-dashed border-neutral-300" />

            <div>
              <div>INV: {receipt.invoiceNumber}</div>
              <div>
                DATE: {receipt.date} {receipt.time}
              </div>
              <div>CASHIER: {receipt.cashier}</div>
              <div>CUSTOMER: {receipt.customer.name}</div>
              {receipt.customer.phone && <div>PHONE: +91 {receipt.customer.phone}</div>}
              {receipt.status === "VOID" && (
                <div className="text-red-600 font-bold mt-1 text-[10px] space-y-0.5 border border-red-500/30 bg-red-50 p-1.5 rounded-lg">
                  <div>STATUS: VOID</div>
                  <div>REASON: {receipt.voidReason}</div>
                  <div>VOIDED BY: {receipt.voidedBy}</div>
                  {receipt.voidedAt && (
                    <div>VOIDED AT: {new Date(receipt.voidedAt).toLocaleString("en-IN")}</div>
                  )}
                </div>
              )}
            </div>

            <div className="my-2 border-t border-dashed border-neutral-300" />

            {/* Items Grid */}
            <div className="space-y-1">
              {receipt.items.map((item: any, idx: number) => (
                <div key={idx} className="flex justify-between">
                  <span className="truncate pr-2">
                    {item.qty}x {item.name}
                  </span>
                  <span className="tabular">{inr(item.lineTotal)}</span>
                </div>
              ))}
            </div>

            <div className="my-2 border-t border-dashed border-neutral-300" />

            {/* Summary Breakdown */}
            <div className="flex justify-between tabular">
              <span>Subtotal</span>
              <span>{inr(receipt.subtotal)}</span>
            </div>
            <div className="flex justify-between tabular text-neutral-500">
              <span>Discount</span>
              <span>− {inr(receipt.discount)}</span>
            </div>
            <div className="flex justify-between tabular text-neutral-500">
              <span>GST</span>
              <span>{inr(receipt.gst)}</span>
            </div>

            <div className="my-1 border-t border-dashed border-neutral-300" />

            <div className="flex justify-between text-sm font-bold tabular">
              <span>TOTAL</span>
              <span>{inr(receipt.grandTotal)}</span>
            </div>

            <div className="my-2 border-t border-dashed border-neutral-300" />

            <div className="text-center">Paid via {receipt.paymentMethod}</div>

            {showQr && receipt.paymentMethod === "UPI" && receipt.status !== "VOID" && receipt.upiPayload && (
              <div className="mt-3 flex flex-col items-center gap-1">
                <div className="rounded border border-neutral-200 bg-white p-2">
                  <QRCodeSVG value={receipt.upiPayload} size={80} />
                </div>
                <div className="text-[9px] text-neutral-500">Scan to pay via UPI</div>
              </div>
            )}

            {showBarcode && (
              <div className="mt-2 flex flex-col items-center">
                <ReceiptBarcode value={receipt.invoiceNumber} enabled={true} />
              </div>
            )}

            <div className="mt-3 text-center text-[10px] text-neutral-500 font-bold">
              {receipt.thankYouMessage}
            </div>
          </div>

          {/* Safe Action Menu Layout */}
          <div className="mt-3 space-y-2">
            <div className="text-xs font-semibold text-muted-foreground px-1">Invoice Actions</div>
            <div className="grid grid-cols-2 gap-2">
              <Button
                variant="outline"
                onClick={() => {
                  logSaleAudit(
                    receipt.invoiceNumber,
                    "INVOICE_VIEW",
                    `${role} viewed receipt HTML`,
                  );
                  window.open(`/print/invoice/${receipt.invoiceNumber}`, "_blank");
                }}
                className="rounded-xl text-xs h-9"
              >
                👁️ View Receipt
              </Button>
              <Button
                variant="outline"
                onClick={handlePrint}
                disabled={printing || isLoading}
                className="rounded-xl text-xs h-9"
              >
                {printing ? "Printing…" : "🖨️ Print"}
              </Button>
              <Button
                variant="outline"
                onClick={handleDownloadPdf}
                disabled={downloadingPdf || isLoading}
                className="rounded-xl text-xs h-9"
              >
                {downloadingPdf ? "Generating…" : "📄 Download PDF"}
              </Button>
              <Button
                variant="outline"
                onClick={handleWhatsApp}
                disabled={sharingWhatsApp || isLoading}
                className="rounded-xl text-xs h-9 text-green-600 border-green-500/30 hover:bg-green-500/10"
              >
                {sharingWhatsApp ? "Opening WhatsApp..." : "💬 Send on WhatsApp"}
              </Button>
              {(result?.kot ||
                receipt.items?.some((it: any) => it.is_kitchen_item || it.isKitchenItem)) && (
                <Button
                  variant="outline"
                  onClick={handlePrintKot}
                  disabled={printing || isLoading}
                  className="rounded-xl text-xs h-10 text-orange-600 border-orange-500/30 hover:bg-orange-500/10 col-span-2 font-semibold"
                >
                  {printing ? "Printing KOT…" : "🍽️ Print Kitchen KOT"}
                </Button>
              )}
            </div>

            <Button
              type="button"
              onClick={onClose}
              className="w-full rounded-xl h-11 font-bold text-sm"
            >
              Done / Next Bill
            </Button>

            {!showMoreActions ? (
              <Button
                variant="outline"
                onClick={() => setShowMoreActions(true)}
                className="w-full rounded-xl text-xs h-9 text-muted-foreground border-dashed"
              >
                More Actions →
              </Button>
            ) : (
              <div className="space-y-2 animate-fade-in border-t border-border pt-2">
                <div className="text-xs font-semibold text-muted-foreground px-1">More Actions</div>
                <div className="grid grid-cols-1 gap-2">
                  <Button
                    variant="outline"
                    onClick={handleDuplicateInvoice}
                    className="w-full rounded-xl text-xs h-9 text-left justify-start"
                  >
                    📋 Duplicate Invoice
                  </Button>
                  {receipt.status !== "VOID" && (
                    <Button
                      onClick={() => {
                        if (!canVoidAction) {
                          toast.error("Only Admin or Manager accounts can void invoices");
                          return;
                        }
                        setVoidDialogOpen(true);
                      }}
                      className="w-full rounded-xl text-xs h-9 bg-red-600 hover:bg-red-700 text-white font-bold transition-colors"
                    >
                      🟥 Void Invoice
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    onClick={() => setShowMoreActions(false)}
                    className="w-full rounded-xl text-[10px] h-7 text-muted-foreground hover:bg-transparent"
                  >
                    ← Hide More Actions
                  </Button>
                </div>
              </div>
            )}
          </div>

          <Button onClick={onClose} className="h-10 w-full rounded-xl mt-2">
            {receipt.status === "VOID" ? "Close Dialog" : "✅ New Sale"}
          </Button>
        </DialogContent>
      </Dialog>

      {/* Void Confirmation Dialog */}
      <Dialog open={voidDialogOpen} onOpenChange={(v) => !v && setVoidDialogOpen(false)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-red-600 font-bold">Void Invoice</DialogTitle>
            <div className="text-xs text-muted-foreground mt-1 leading-relaxed">
              This invoice will be cancelled. Inventory will be restored. Revenue and reports will
              be updated. This action cannot be undone.
            </div>
          </DialogHeader>

          <div className="space-y-4 py-2">
            <div className="space-y-2">
              <label htmlFor="void-reason" className="text-xs font-semibold text-foreground">
                Reason (Required)
              </label>
              <select
                id="void-reason"
                value={voidReason}
                onChange={(e) => setVoidReason(e.target.value)}
                className="w-full rounded-xl border border-border bg-surface px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
              >
                <option value="">Select a reason...</option>
                <option value="Wrong Item">Wrong Item</option>
                <option value="Wrong Quantity">Wrong Quantity</option>
                <option value="Customer Cancelled">Customer Cancelled</option>
                <option value="Duplicate Invoice">Duplicate Invoice</option>
                <option value="Billing Mistake">Billing Mistake</option>
                <option value="Other">Other</option>
              </select>
            </div>

            <div className="space-y-2">
              <label htmlFor="confirm-inv" className="text-xs font-semibold text-foreground">
                Type Invoice Number to confirm:{" "}
                <span className="font-mono bg-muted px-1.5 py-0.5 rounded text-[10px] select-all">
                  {receipt.invoiceNumber}
                </span>
              </label>
              <Input
                id="confirm-inv"
                type="text"
                placeholder={receipt.invoiceNumber}
                value={confirmInvoiceNumber}
                onChange={(e) => setConfirmInvoiceNumber(e.target.value)}
                className="rounded-xl font-mono text-xs uppercase"
              />
            </div>
          </div>

          <div className="flex gap-2 justify-end mt-4">
            <Button
              variant="outline"
              onClick={() => {
                setVoidDialogOpen(false);
                setConfirmInvoiceNumber("");
                setVoidReason("");
              }}
              className="rounded-xl"
            >
              Cancel
            </Button>
            <Button
              onClick={handleVoidInvoice}
              disabled={
                voiding ||
                !voidReason ||
                confirmInvoiceNumber.trim().toUpperCase() !== receipt.invoiceNumber.toUpperCase()
              }
              className="bg-red-600 hover:bg-red-700 text-white font-bold rounded-xl"
            >
              {voiding ? "Voiding..." : "Yes, Void Invoice"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
