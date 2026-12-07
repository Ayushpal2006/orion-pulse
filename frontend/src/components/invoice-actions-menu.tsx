import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useQueryClient } from "@tanstack/react-query";
import { useApp } from "@/lib/store";
import { toast } from "sonner";
import {
  downloadSalePdf,
  getSalePublicLink,
  logSaleAudit,
  deleteInvoice,
  voidSaleInvoice,
} from "@/lib/api";
import { shareInvoiceToWhatsApp } from "@/lib/invoice-share";
import { printerService } from "@/lib/printer.service";
import { EditInvoiceDialog } from "@/components/edit-invoice-dialog";
import {
  Eye,
  Printer,
  FileText,
  Share2,
  Link,
  Copy,
  Trash2,
  Edit3,
  AlertTriangle,
  RefreshCw,
  Mail,
} from "lucide-react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";

export function InvoiceActionsMenu({
  receipt,
  onCloseDrawer,
}: {
  receipt: any;
  onCloseDrawer?: () => void;
}) {
  const queryClient = useQueryClient();
  const role = useApp((s) => s.role);
  const shopName = useApp((s) => s.shopName);
  const storeAddress = useApp((s) => s.storeAddress);
  const storePhone = useApp((s) => s.storePhone);
  const storeEmail = useApp((s) => s.storeEmail);
  const gstin = useApp((s) => s.gstin);
  const logo = useApp((s) => s.logo);
  const receiptFooter = useApp((s) => s.receiptFooter);
  const thankYouMessage = useApp((s) => s.thankYouMessage);
  const primaryColor = useApp((s) => s.primaryColor);

  const [printing, setPrinting] = useState(false);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [sharingWhatsApp, setSharingWhatsApp] = useState(false);
  const [editDialogOpen, setEditDialogOpen] = useState(false);
  const [voidDialogOpen, setVoidDialogOpen] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [voidReason, setVoidReason] = useState("");
  const [selectedReason, setSelectedReason] = useState("");
  const [confirmInvoiceNumber, setConfirmInvoiceNumber] = useState("");
  const [voiding, setVoiding] = useState(false);
  const [deleting, setDeleting] = useState(false);

  if (!receipt) return null;

  const invoiceNumber = receipt.invoiceNumber;
  const canVoid = role === "Admin" || role === "Manager";
  const canDelete = role === "Admin";

  const handleViewReceipt = () => {
    logSaleAudit(invoiceNumber, "INVOICE_VIEW", `${role} viewed receipt HTML`);
    window.open(`/print/invoice/${invoiceNumber}`, "_blank");
  };

  const handlePrint = async () => {
    setPrinting(true);
    try {
      const ok = await printerService.print(receipt);
      if (ok) {
        toast.success("Receipt printed successfully");
        await logSaleAudit(
          invoiceNumber,
          "INVOICE_PRINT",
          `${role} printed Invoice ${invoiceNumber}`,
        );
      }
    } catch (err: any) {
      toast.error(err.message || "Failed to print receipt");
    } finally {
      setPrinting(false);
    }
  };

  const handlePrintKot = async () => {
    setPrinting(true);
    try {
      const kotData = {
        kotNumber: receipt.kotNumber || "1",
        invoiceNumber: receipt.invoiceNumber,
        storeName: receipt.shop?.name || "Kitchen",
        items: receipt.items?.filter((it: any) => it.is_kitchen_item || it.isKitchenItem) || receipt.items || [],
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

  const handleDownloadPdf = async () => {
    setDownloadingPdf(true);
    try {
      const blob = await downloadSalePdf(invoiceNumber);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${invoiceNumber}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast.success("PDF downloaded successfully");
      await logSaleAudit(
        invoiceNumber,
        "INVOICE_PDF",
        `${role} downloaded PDF for ${invoiceNumber}`,
      );
    } catch (err: any) {
      toast.error(err.message || "Failed to download PDF");
    } finally {
      setDownloadingPdf(false);
    }
  };

  const handleWhatsApp = async () => {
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
      await logSaleAudit(
        invoiceNumber,
        "INVOICE_SHARE",
        `${role} shared invoice ${invoiceNumber} (${shareResult.mode})`,
      ).catch(() => {});
    } catch (err: any) {
      toast.error(err?.message || "Failed to generate invoice image for sharing");
    } finally {
      setSharingWhatsApp(false);
    }
  };

  const handleCopyLink = () => {
    if (!receipt.publicToken) {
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
    try {
      useApp.getState().clearCart();

      const storeProducts = useApp.getState().products;
      const duplicatedCartLines = receipt.items.map((item: any) => {
        const matchingProd = storeProducts.find((p) => String(p.id) === String(item.productId));
        return {
          productId: String(item.productId),
          name: item.name,
          price: item.price,
          gst: item.gst,
          qty: item.qty,
          discount: Math.round((item.discount || 0) * 100),
          emoji: matchingProd?.emoji || "🛍️",
        };
      });

      useApp.setState({
        cart: duplicatedCartLines,
        customerMobile:
          receipt.customer?.phone === "0000000000" ? "" : receipt.customer?.phone || "",
        customerName:
          receipt.customer?.name === "Walk-in Customer" ? "" : receipt.customer?.name || "",
        payment: receipt.paymentMethod,
      });

      await logSaleAudit(
        invoiceNumber,
        "INVOICE_DUPLICATE",
        `${role} duplicated Invoice ${invoiceNumber}`,
      );
      toast.success("Draft bill created in checkout cart");
      if (onCloseDrawer) onCloseDrawer();
      window.location.href = "/billing";
    } catch (err: any) {
      toast.error("Failed to duplicate invoice: " + err.message);
    }
  };

  const handleVoidInvoice = async () => {
    const reasonToUse = selectedReason === "Other" ? voidReason.trim() : selectedReason;
    if (!reasonToUse) {
      toast.error("Please select or enter a reason to void the invoice");
      return;
    }

    const last4 = (invoiceNumber || "").slice(-4);
    if (confirmInvoiceNumber.trim().toUpperCase() !== last4.toUpperCase()) {
      toast.error("Last 4 digits of invoice number do not match");
      return;
    }

    setVoiding(true);
    try {
      await voidSaleInvoice(invoiceNumber, reasonToUse);
      await logSaleAudit(
        invoiceNumber,
        "INVOICE_VOID",
        `${role} voided Invoice ${invoiceNumber}. Reason: ${reasonToUse}`,
      );
      toast.success(`Invoice ${invoiceNumber} voided successfully`);
      setVoidDialogOpen(false);
      setConfirmInvoiceNumber("");
      setVoidReason("");
      setSelectedReason("");

      queryClient.invalidateQueries({ queryKey: ["receipt", invoiceNumber] });
      queryClient.invalidateQueries({ queryKey: ["reports"] });
      queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      queryClient.invalidateQueries({ queryKey: ["sales-paginated"] });

      if (onCloseDrawer) onCloseDrawer();
    } catch (err: any) {
      toast.error(err.message || "Failed to void invoice");
    } finally {
      setVoiding(false);
    }
  };

  const handleDeleteInvoiceAction = async () => {
    setDeleting(true);
    try {
      await deleteInvoice(invoiceNumber);
      toast.success("Invoice soft-deleted successfully");
      setDeleteDialogOpen(false);

      queryClient.invalidateQueries({ queryKey: ["receipt", invoiceNumber] });
      queryClient.invalidateQueries({ queryKey: ["reports"] });
      queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      queryClient.invalidateQueries({ queryKey: ["sales-paginated"] });

      if (onCloseDrawer) onCloseDrawer();
    } catch (err: any) {
      toast.error(err.message || "Failed to delete invoice");
    } finally {
      setDeleting(false);
    }
  };

  return (
    <>
      <div className="space-y-4">
        <div>
          <div className="text-xs font-bold uppercase tracking-wider text-muted-foreground mb-2">
            Invoice Actions
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            <Button
              variant="outline"
              size="sm"
              onClick={handleViewReceipt}
              className="h-10 rounded-xl justify-start font-medium text-xs"
            >
              <Eye className="mr-2 size-3.5 text-muted-foreground" /> View Receipt
            </Button>
            {receipt.status !== "VOID" && receipt.status !== "DELETED" && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setEditDialogOpen(true)}
                className="h-10 rounded-xl justify-start font-medium text-xs"
              >
                <Edit3 className="mr-2 size-3.5 text-blue-500" /> Edit Bill
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              onClick={handleDuplicateInvoice}
              className="h-10 rounded-xl justify-start font-medium text-xs"
            >
              <Copy className="mr-2 size-3.5 text-purple-500" /> Duplicate POS
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={handlePrint}
              disabled={printing}
              className="h-10 rounded-xl justify-start font-medium text-xs"
            >
              <Printer className="mr-2 size-3.5 text-muted-foreground" />
              {printing ? "Printing..." : "Print"}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={handleDownloadPdf}
              disabled={downloadingPdf}
              className="h-10 rounded-xl justify-start font-medium text-xs"
            >
              <FileText className="mr-2 size-3.5 text-muted-foreground" />
              {downloadingPdf ? "Loading..." : "PDF Download"}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={handleWhatsApp}
              disabled={sharingWhatsApp}
              className="h-10 rounded-xl justify-start font-medium text-xs text-green-600 border-green-500/30 hover:bg-green-500/10"
            >
              <Share2 className="mr-2 size-3.5 text-green-500" />{" "}
              {sharingWhatsApp ? "Opening WhatsApp..." : "Send on WhatsApp"}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={handlePrintKot}
              disabled={printing}
              className="h-10 rounded-xl justify-start font-medium text-xs text-orange-600 dark:text-orange-400 border-orange-500/30 hover:bg-orange-500/10"
            >
              <Printer className="mr-2 size-3.5 text-orange-500" />
              {printing ? "Printing..." : "Reprint KOT"}
            </Button>
          </div>
        </div>

        {receipt.status !== "VOID" && receipt.status !== "DELETED" && (
          <div className="border-t border-border pt-3">
            <Button
              variant="destructive"
              size="sm"
              onClick={() => {
                if (!canVoid) {
                  toast.error("Only Admin or Manager accounts can void invoices");
                  return;
                }
                setVoidDialogOpen(true);
              }}
              className="h-10 w-full rounded-xl font-bold bg-rose-600 hover:bg-rose-700 text-white flex items-center justify-center gap-2 text-xs"
            >
              <Trash2 className="size-4" /> Void Invoice
            </Button>
          </div>
        )}
      </div>

      {/* Future Placeholders */}
      <div className="border-t border-border/60 pt-3">
        <div className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider mb-2">
          Future Features (Placeholders)
        </div>
        <div className="grid grid-cols-3 gap-2">
          <Button
            variant="ghost"
            disabled
            className="h-8 rounded-lg text-[10px] opacity-40 cursor-not-allowed justify-center font-normal"
          >
            <RefreshCw className="mr-1 size-3" /> Refund
          </Button>
          <Button
            variant="ghost"
            disabled
            className="h-8 rounded-lg text-[10px] opacity-40 cursor-not-allowed justify-center font-normal"
          >
            <Mail className="mr-1 size-3" /> Email
          </Button>
        </div>
      </div>

      {/* Void Confirmation Dialog */}
      <Dialog
        open={voidDialogOpen}
        onOpenChange={(v) => {
          setVoidDialogOpen(v);
          if (!v) {
            setConfirmInvoiceNumber("");
            setVoidReason("");
            setSelectedReason("");
          }
        }}
      >
        <DialogContent className="sm:max-w-md rounded-2xl gap-4 p-5">
          <DialogHeader className="space-y-1">
            <DialogTitle className="text-rose-600 font-bold flex items-center gap-2 text-lg">
              <Trash2 className="size-5" /> Void Invoice
            </DialogTitle>
            <DialogDescription className="text-xs font-mono bg-muted/50 px-2.5 py-1 rounded-md border border-border w-fit text-foreground font-medium">
              Invoice #{invoiceNumber}
            </DialogDescription>
          </DialogHeader>

          {/* Destructive Warning Alert Box */}
          <div className="rounded-xl border border-rose-500/20 bg-rose-500/[0.05] p-3 text-xs text-rose-700 flex gap-2.5 shadow-sm">
            <AlertTriangle className="size-5 shrink-0 mt-0.5 text-rose-500" />
            <div className="space-y-1">
              <div className="font-bold text-rose-800">Critical Warning</div>
              <div className="leading-relaxed opacity-90">
                Voiding this transaction will restore stock levels, deduct customer loyalty
                spend/visits, and update the sheets ledger. This action is final.
              </div>
            </div>
          </div>

          <div className="space-y-3">
            <div className="space-y-1">
              <label className="text-xs font-semibold text-foreground">Select Void Reason *</label>
              <Select
                value={selectedReason}
                onValueChange={(val) => {
                  setSelectedReason(val);
                  if (val !== "Other") setVoidReason(val);
                  else setVoidReason("");
                }}
              >
                <SelectTrigger className="h-10 rounded-xl text-sm">
                  <SelectValue placeholder="Choose predefined reason..." />
                </SelectTrigger>
                <SelectContent className="rounded-xl">
                  <SelectItem value="Wrong Entry">Wrong Entry</SelectItem>
                  <SelectItem value="Supplier Returned Goods">Supplier Returned Goods</SelectItem>
                  <SelectItem value="Duplicate Purchase">Duplicate Purchase</SelectItem>
                  <SelectItem value="Incorrect Quantity">Incorrect Quantity</SelectItem>
                  <SelectItem value="Wrong Supplier">Wrong Supplier</SelectItem>
                  <SelectItem value="Wrong Price">Wrong Price</SelectItem>
                  <SelectItem value="Stock Entry Mistake">Stock Entry Mistake</SelectItem>
                  <SelectItem value="Test Entry">Test Entry</SelectItem>
                  <SelectItem value="Cancelled Purchase">Cancelled Purchase</SelectItem>
                  <SelectItem value="Other">Other (Custom Reason)</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-semibold text-foreground">
                Reason Details {selectedReason === "Other" ? "*" : "(Editable)"}
              </label>
              <Textarea
                placeholder="Enter or edit void details..."
                value={voidReason}
                onChange={(e) => setVoidReason(e.target.value)}
                className="rounded-xl min-h-[60px] text-sm focus-visible:ring-rose-500"
              />
            </div>

            <div className="space-y-1 pt-1">
              <label className="text-xs font-semibold text-foreground">
                Type the last 4 digits of the invoice number (
                <span className="font-mono text-rose-600 font-bold bg-rose-100/70 px-1.5 py-0.5 rounded">
                  {invoiceNumber ? invoiceNumber.slice(-4) : ""}
                </span>
                ) to confirm
              </label>
              <Input
                placeholder="Enter last 4 digits"
                maxLength={4}
                value={confirmInvoiceNumber}
                onChange={(e) => setConfirmInvoiceNumber(e.target.value)}
                className="h-10 rounded-xl font-mono text-sm uppercase text-center tracking-widest focus-visible:ring-rose-500"
              />
            </div>
          </div>

          <div className="flex justify-end gap-2 border-t border-border pt-3">
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setVoidDialogOpen(false);
                setConfirmInvoiceNumber("");
                setVoidReason("");
                setSelectedReason("");
              }}
              className="rounded-xl h-9 text-xs"
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={handleVoidInvoice}
              disabled={
                voiding ||
                !selectedReason ||
                (selectedReason === "Other" && !voidReason.trim()) ||
                confirmInvoiceNumber !== (invoiceNumber ? invoiceNumber.slice(-4) : "")
              }
              className="rounded-xl h-9 text-xs font-bold shadow-sm"
            >
              {voiding ? "Voiding..." : "Confirm Void"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Edit Invoice Modal */}
      <EditInvoiceDialog receipt={receipt} open={editDialogOpen} onOpenChange={setEditDialogOpen} />

      {/* Admin Delete Confirmation Dialog */}
      <Dialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <DialogContent className="sm:max-w-md rounded-2xl gap-4 p-5">
          <DialogHeader className="space-y-1">
            <DialogTitle className="text-rose-600 font-bold flex items-center gap-2 text-lg">
              <Trash2 className="size-5" /> Soft Delete Invoice (Admin Only)
            </DialogTitle>
            <DialogDescription className="text-xs font-mono bg-muted/50 px-2.5 py-1 rounded-md border border-border w-fit text-foreground font-medium">
              Invoice #{invoiceNumber}
            </DialogDescription>
          </DialogHeader>

          <div className="rounded-xl border border-rose-500/20 bg-rose-500/[0.05] p-3 text-xs text-rose-700 flex gap-2.5 shadow-sm">
            <AlertTriangle className="size-5 shrink-0 mt-0.5 text-rose-500" />
            <div className="space-y-1">
              <div className="font-bold text-rose-800">Admin Action Warning</div>
              <div className="leading-relaxed opacity-90">
                This will soft-delete invoice #{invoiceNumber}, reverse customer totals, restore
                stock if applicable, and exclude this sale from Reports and Dashboard metrics. Audit
                records will be preserved.
              </div>
            </div>
          </div>

          <div className="flex justify-end gap-2 border-t border-border pt-3">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setDeleteDialogOpen(false)}
              className="rounded-xl h-9 text-xs"
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={handleDeleteInvoiceAction}
              disabled={deleting}
              className="rounded-xl h-9 text-xs font-bold shadow-sm bg-rose-600 hover:bg-rose-700 text-white"
            >
              {deleting ? "Deleting..." : "Confirm Soft Delete"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
