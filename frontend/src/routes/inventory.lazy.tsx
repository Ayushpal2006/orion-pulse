import { createLazyFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import JsBarcode from "jsbarcode";
import { Plus, Search, ScanBarcode as BarcodeIcon, ArrowUpDown, Pencil, Sparkles, Loader2 } from "lucide-react";
import { EditProductPriceDialog } from "@/components/edit-product-price-dialog";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { StockBadge, stockLevel } from "@/components/stock-badge";
import { useCan } from "@/components/role-gate";
import { useApp } from "@/lib/store";
import { inr } from "@/lib/format";
import { toast } from "sonner";
import type { Product } from "@/lib/mock-data";
import { cn } from "@/lib/utils";
import { EditProductDialog } from "@/components/edit-product-dialog";
import { StockAdjustmentDialog } from "@/components/stock-adjustment-dialog";
import { ProductDetailsDrawer } from "@/components/product-details-drawer";
import { EmptyState } from "@/components/empty-state";
import { useQueryClient } from "@tanstack/react-query";
import { getProducts, deleteProductApi, createProduct, apiFetch, API_BASE_URL } from "@/lib/api";

export const Route = createLazyFileRoute("/inventory")({
  component: Inventory,
});

type StatusFilter = "all" | "ok" | "low" | "out";
type SortKey = "newest" | "name" | "price" | "stock";

function InventorySkeleton() {
  return (
    <div className="card-soft overflow-hidden animate-pulse">
      <div className="bg-muted/40 px-4 py-3 flex gap-4">
        <Skeleton className="h-4 w-1/4" />
        <Skeleton className="h-4 w-1/6" />
        <Skeleton className="h-4 w-1/6" />
        <Skeleton className="h-4 w-1/12 ml-auto" />
      </div>
      <div className="divide-y divide-border px-4 py-2">
        {Array.from({ length: 5 }).map((_, i) => (
          <div key={i} className="py-4 flex items-center gap-4">
            <Skeleton className="size-9 rounded-lg" />
            <div className="space-y-1.5 flex-1">
              <Skeleton className="h-4 w-1/3" />
              <Skeleton className="h-3 w-1/4" />
            </div>
            <Skeleton className="h-4 w-20" />
            <Skeleton className="h-4 w-16" />
            <Skeleton className="h-6 w-12 rounded-full" />
          </div>
        ))}
      </div>
    </div>
  );
}

export function Inventory() {
  const queryClient = useQueryClient();
  const products = useApp((s) => s.products);
  const setProducts = useApp((s) => s.setProducts);
  const deleteProduct = useApp((s) => s.deleteProduct);
  const canEdit = useCan(["Admin", "Manager"]);

  const [q, setQ] = useState("");
  const [loading, setLoading] = useState(products.length === 0);
  const [category, setCategory] = useState<string>("All");
  const [status, setStatus] = useState<StatusFilter>("all");
  const [sort, setSort] = useState<SortKey>("newest");

  const [addOpen, setAddOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [editProduct, setEditProduct] = useState<Product | null>(null);
  const [adjustProduct, setAdjustProduct] = useState<Product | null>(null);
  const [barcodeProduct, setBarcodeProduct] = useState<Product | null>(null);
  const [drawerProduct, setDrawerProduct] = useState<Product | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Product | null>(null);
  const [quickPriceProduct, setQuickPriceProduct] = useState<Product | null>(null);
  const [quickPriceOpen, setQuickPriceOpen] = useState(false);

  const loadProducts = async () => {
    setLoading(true);
    try {
      const data = await queryClient.fetchQuery({ queryKey: ["products"], queryFn: getProducts });
      setProducts(data);
    } catch (err: any) {
      toast.error(err.message || "Failed to load products from server");
    } finally {
      setLoading(false);
    }
  };

  const [autoFilling, setAutoFilling] = useState(false);
  const activeStoreId = useApp((s) => s.activeStoreId);

  const postAutoFill = async (body: object) => {
    const res = await apiFetch(`${API_BASE_URL}/products/auto-fill`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json?.success === false) {
      throw new Error((typeof json?.error === "string" && json.error) || json?.message || `Request failed (${res.status})`);
    }
    return json.data as { categorized: number; added?: number; remaining?: number; failedIds?: number[] };
  };

  const reloadProducts = async () => {
    queryClient.removeQueries({ queryKey: ["products"] });
    await loadProducts();
  };

  // Photos (from the product name) and categories for every product that has none. Existing ones are kept.
  const autoFillPhotos = async () => {
    setAutoFilling(true);
    const id = toast.loading("Adding photos and categories…");
    let added = 0;
    const failed: number[] = [];
    try {
      for (let round = 0; round < 100; round++) {
        const r = await postAutoFill({ photos: true, exclude: failed });
        added += r.added || 0;
        failed.push(...(r.failedIds || []));
        toast.loading(`Added ${added} photo${added === 1 ? "" : "s"}…`, { id });
        if (!r.remaining) break;
      }
      toast.success(`Done: ${added} photo${added === 1 ? "" : "s"} added`, {
        id,
        description: failed.length ? `${failed.length} could not be added. Try again later.` : undefined,
      });
      await reloadProducts();
    } catch (e: any) {
      toast.error("Could not add photos", { id, description: e?.message });
    } finally {
      setAutoFilling(false);
    }
  };

  // Once per store: give products with no category one from their name (e.g. "Amul Butter" -> Dairy).
  useEffect(() => {
    if (!canEdit) return;
    const key = `orion_autocat_done_${activeStoreId || 0}`;
    if (localStorage.getItem(key)) return;
    postAutoFill({ photos: false })
      .then((r) => {
        localStorage.setItem(key, "1");
        if (r.categorized > 0) reloadProducts();
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canEdit, activeStoreId]);

  useEffect(() => {
    if (products.length === 0) {
      loadProducts();
    } else {
      setLoading(false);
    }
    // Mount-only bootstrap: `products.length` is an initial emptiness check and
    // loadProducts is not memoised, so listing either would re-load in a loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const categories = useMemo(() => {
    const found = Array.from(
      new Set(products.map((p) => p.category?.trim()).filter((c): c is string => Boolean(c))),
    );
    return ["All", ...found];
  }, [products]);

  const filtered = useMemo(() => {
    const query = q.trim().toLowerCase();
    let list = products.filter((p) => {
      if (query) {
        const matchesName = p.name.toLowerCase().includes(query);
        const matchesSku = p.sku.toLowerCase().includes(query);
        const matchesBarcode = p.barcode?.toLowerCase().includes(query);
        const matchesCategory = p.category?.toLowerCase().includes(query);
        if (!matchesName && !matchesSku && !matchesBarcode && !matchesCategory) return false;
      }
      if (category !== "All" && p.category !== category) return false;
      if (status !== "all" && stockLevel(p) !== status) return false;
      return true;
    });
    list = [...list];
    switch (sort) {
      case "name":
        list.sort((a, b) => a.name.localeCompare(b.name));
        break;
      case "price":
        list.sort((a, b) => b.price - a.price);
        break;
      case "stock":
        list.sort((a, b) => b.stock - a.stock);
        break;
      case "newest":
        list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        break;
    }
    return list;
  }, [products, q, category, status, sort]);

  const openEdit = (p: Product) => {
    setEditProduct(p);
    setEditOpen(true);
  };
  const openAdd = () => {
    setEditProduct(null);
    setAddOpen(true);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Inventory</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {products.length} SKUs ·{" "}
            <span className="text-warn-foreground font-medium">
              {products.filter((p) => stockLevel(p) !== "ok").length} need attention
            </span>
          </p>
        </div>
        {canEdit && (
          <div className="flex gap-2">
            <Button variant="outline" onClick={autoFillPhotos} disabled={autoFilling} className="h-11 rounded-xl">
              {autoFilling ? <Loader2 className="mr-2 size-4 animate-spin" /> : <Sparkles className="mr-2 size-4" />}
              Auto photos
            </Button>
            <Button onClick={openAdd} className="hidden h-11 rounded-xl sm:inline-flex">
              <Plus className="mr-2 size-4" /> Add product
            </Button>
          </div>
        )}
      </div>

      <div className="card-soft space-y-3 p-3">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search by name, SKU, barcode or category"
            className="h-11 rounded-xl pl-9"
          />
        </div>

        <div className="flex flex-wrap gap-1.5">
          {categories.map((c) => (
            <button
              key={c}
              onClick={() => setCategory(c)}
              className={cn(
                "rounded-full border px-3.5 min-h-9 text-sm font-medium transition-colors",
                category === c
                  ? "border-foreground bg-foreground text-background"
                  : "border-border text-muted-foreground hover:bg-muted",
              )}
            >
              {c}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-lg border border-border bg-muted/30 p-0.5">
            {(["all", "ok", "low", "out"] as StatusFilter[]).map((s) => (
              <button
                key={s}
                onClick={() => setStatus(s)}
                className={cn(
                  "rounded-md px-3 min-h-9 text-sm font-medium capitalize transition-colors",
                  status === s ? "bg-elevated text-foreground shadow-sm" : "text-muted-foreground",
                )}
              >
                {s === "all" ? "All" : s === "ok" ? "Healthy" : s === "low" ? "Low" : "Out"}
              </button>
            ))}
          </div>
          <Select value={sort} onValueChange={(v) => setSort(v as SortKey)}>
            <SelectTrigger className="h-9 w-[150px] rounded-lg">
              <ArrowUpDown className="mr-1 size-3.5" />
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="newest">Newest first</SelectItem>
              <SelectItem value="name">Name (A–Z)</SelectItem>
              <SelectItem value="price">Price (high–low)</SelectItem>
              <SelectItem value="stock">Stock (high–low)</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      {loading ? (
        <InventorySkeleton />
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={<Search className="size-5" />}
          title="No products match"
          description="Try clearing search, category or status filters."
        />
      ) : (
        <>
          {/* Desktop table */}
          <div className="card-soft hidden overflow-hidden lg:block border border-border shadow-xs">
            <table className="w-full text-sm">
              <thead className="bg-muted/40 border-b border-border">
                <tr>
                  <th className="px-4 py-3 text-left table-header-cell">Product</th>
                  <th className="px-4 py-3 text-left table-header-cell">SKU</th>
                  <th className="px-4 py-3 text-left table-header-cell">Barcode</th>
                  <th className="px-4 py-3 text-right table-header-cell">Purchase</th>
                  <th className="px-4 py-3 text-right table-header-cell">Selling</th>
                  <th className="px-4 py-3 text-right table-header-cell">GST</th>
                  <th className="px-4 py-3 text-right table-header-cell">Stock Status</th>
                  <th className="px-4 py-3" />
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {filtered.map((p) => (
                  <tr
                    key={p.id}
                    onClick={() => setDrawerProduct(p)}
                    className="group cursor-pointer transition-colors hover:bg-muted/50 focus-visible:bg-muted/50"
                  >
                    <td className="px-4 py-3.5">
                      <div className="flex items-center gap-3">
                        <div className="grid size-10 place-items-center overflow-hidden rounded-xl bg-muted text-xl shadow-xs group-hover:scale-105 transition-transform">
                          {p.image ? (
                            <img src={p.image} className="size-full object-cover" alt="" />
                          ) : (
                            p.emoji
                          )}
                        </div>
                        <div>
                          <div className="font-bold text-foreground text-sm leading-tight">
                            {p.name}
                          </div>
                          <div className="text-xs text-muted-foreground mt-0.5">{p.category}</div>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3.5 text-xs font-mono font-medium text-muted-foreground">
                      {p.sku}
                    </td>
                    <td className="px-4 py-3.5 tabular text-xs font-mono text-muted-foreground">
                      {p.barcode}
                    </td>
                    <td className="px-4 py-3.5 text-right tabular text-muted-foreground">
                      {inr(p.purchase)}
                    </td>
                    <td className="px-4 py-3.5 text-right tabular font-bold text-money">
                      {inr(p.price)}
                    </td>
                    <td className="px-4 py-3.5 text-right tabular text-xs font-semibold text-muted-foreground">
                      {p.gst}%
                    </td>
                    <td className="px-4 py-3.5 text-right">
                      <StockBadge product={p} />
                    </td>
                    <td className="px-4 py-3.5 text-right" onClick={(e) => e.stopPropagation()}>
                      <div className="flex items-center justify-end gap-1.5">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            setQuickPriceProduct(p);
                            setQuickPriceOpen(true);
                          }}
                          className="h-8 rounded-lg text-xs gap-1 border-border/80 hover:bg-muted"
                        >
                          <Pencil className="size-3" /> Price
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => setBarcodeProduct(p)}
                          className="h-8 rounded-lg text-xs gap-1 border-border/80 hover:bg-muted"
                        >
                          <BarcodeIcon className="size-3.5" /> Barcode
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Mobile cards */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:hidden">
            {filtered.map((p) => (
              <button
                key={p.id}
                onClick={() => setDrawerProduct(p)}
                className="card-soft p-4 text-left transition-all active:scale-[0.98] hover:border-foreground/20 hover:shadow-md touch-manipulation"
              >
                <div className="flex items-start gap-3">
                  <div className="grid size-11 place-items-center overflow-hidden rounded-xl bg-muted text-xl">
                    {p.image ? (
                      <img src={p.image} className="size-full object-cover" alt="" />
                    ) : (
                      p.emoji
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-semibold">{p.name}</div>
                    <div className="text-[11px] text-muted-foreground">
                      {p.sku} · GST {p.gst}%
                    </div>
                  </div>
                  <StockBadge product={p} />
                </div>
                <div className="mt-3 flex items-center justify-between">
                  <div className="flex items-center gap-1.5">
                    <span className="tabular text-lg font-semibold text-money">{inr(p.price)}</span>
                    <button
                      type="button"
                      title="Edit Price"
                      onClick={(e) => {
                        e.stopPropagation();
                        setQuickPriceProduct(p);
                        setQuickPriceOpen(true);
                      }}
                      className="p-1 rounded-md border border-border/80 hover:bg-muted text-muted-foreground hover:text-foreground transition-colors"
                    >
                      <Pencil className="size-3" />
                    </button>
                  </div>
                  <span className="text-xs text-muted-foreground">{p.category}</span>
                </div>
              </button>
            ))}
          </div>
        </>
      )}

      {/* Sticky mobile Add FAB */}
      {canEdit && (
        <button
          onClick={openAdd}
          className="fixed bottom-24 right-4 z-30 grid size-14 place-items-center rounded-full bg-foreground text-background shadow-lg transition-transform active:scale-95 sm:hidden"
          aria-label="Add product"
        >
          <Plus className="size-6" />
        </button>
      )}

      <EditProductDialog
        open={addOpen}
        onOpenChange={setAddOpen}
        product={null}
        mode="add"
        onSuccess={loadProducts}
      />
      <EditProductDialog
        open={editOpen}
        onOpenChange={setEditOpen}
        product={editProduct}
        mode="edit"
        onSuccess={loadProducts}
      />
      <StockAdjustmentDialog
        open={!!adjustProduct}
        onOpenChange={(v) => !v && setAdjustProduct(null)}
        product={adjustProduct}
        onSuccess={loadProducts}
      />
      <BarcodeDialog product={barcodeProduct} onClose={() => setBarcodeProduct(null)} />

      <ProductDetailsDrawer
        product={drawerProduct}
        open={!!drawerProduct}
        onOpenChange={(v) => !v && setDrawerProduct(null)}
        onEdit={() => {
          if (drawerProduct) openEdit(drawerProduct);
          setDrawerProduct(null);
        }}
        onAdjust={() => {
          setAdjustProduct(drawerProduct);
          setDrawerProduct(null);
        }}
        onBarcode={() => {
          setBarcodeProduct(drawerProduct);
          setDrawerProduct(null);
        }}
        onDuplicate={async () => {
          if (drawerProduct) {
            try {
              const rid = Math.floor(Math.random() * 100000);
              const copy: Partial<Product> = {
                name: `${drawerProduct.name} (Copy)`,
                sku: `${drawerProduct.sku}-COPY-${rid}`,
                barcode: String(8900000000000 + Math.floor(Math.random() * 999999)),
                category: drawerProduct.category,
                purchase: drawerProduct.purchase,
                price: drawerProduct.price,
                gst: drawerProduct.gst,
                stock: 0,
                reorder: drawerProduct.reorder,
              };
              await createProduct(copy);
              toast.success("Product duplicated");
              await loadProducts();
            } catch (err: any) {
              toast.error(err.message || "Failed to duplicate product");
            }
          }
          setDrawerProduct(null);
        }}
        onDelete={() => {
          setDeleteTarget(drawerProduct);
          setDrawerProduct(null);
        }}
      />

      <AlertDialog open={!!deleteTarget} onOpenChange={(v) => !v && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {deleteTarget?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              This product will be removed from your inventory. This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-danger text-danger-foreground hover:bg-danger/90"
              onClick={async () => {
                if (deleteTarget) {
                  try {
                    await deleteProductApi(deleteTarget.id);
                    deleteProduct(deleteTarget.id);
                    toast.success(`${deleteTarget.name} deleted`);
                    await loadProducts();
                  } catch (err: any) {
                    toast.error(err.message || "Failed to delete product");
                  }
                }
                setDeleteTarget(null);
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <EditProductPriceDialog
        product={quickPriceProduct}
        open={quickPriceOpen}
        onOpenChange={setQuickPriceOpen}
      />
    </div>
  );
}

function BarcodeDialog({ product, onClose }: { product: Product | null; onClose: () => void }) {
  const svgRef = useRef<SVGSVGElement>(null);

  useEffect(() => {
    if (product && svgRef.current) {
      try {
        JsBarcode(svgRef.current, product.barcode, {
          format: "EAN13",
          displayValue: true,
          fontSize: 12,
          height: 60,
          margin: 8,
          background: "#ffffff",
        });
      } catch {
        // ignore malformed
      }
    }
  }, [product]);

  return (
    <Dialog open={!!product} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Barcode · {product?.name}</DialogTitle>
        </DialogHeader>
        <div className="grid place-items-center rounded-xl border border-border bg-white p-4">
          <svg ref={svgRef} />
        </div>
        <div className="text-center text-xs text-muted-foreground">
          {product?.sku} · GST {product?.gst}%
        </div>
        <Button
          onClick={() => {
            toast.success("Barcode sent to printer");
            onClose();
          }}
        >
          Print label
        </Button>
      </DialogContent>
    </Dialog>
  );
}
