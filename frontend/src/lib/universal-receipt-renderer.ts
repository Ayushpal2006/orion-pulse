import { UniversalReceiptModel } from "./receipt-model";
import { EscPosEncoder } from "./esc-pos-encoder";
import { downloadSalePdf, buildImageUrl } from "./api";
import { buildUpiUri, isValidUpiUri } from "./upi";

export interface RenderOptions {
  paperWidth?: "58mm" | "80mm" | "A4";
  charsPerLine?: number;
  showLogo?: boolean;
  showQr?: boolean;
  showBarcode?: boolean;
  autoCut?: boolean;
  openDrawer?: boolean;
  copies?: number;
  marginTop?: number;
  marginBottom?: number;
  marginLeft?: number;
  marginRight?: number;
}

import { getActiveTemplateConfig, ReceiptTemplateConfig } from "./receipt-template";

import { renderToStaticMarkup } from "react-dom/server";
import React from "react";
import { ReceiptRenderer, ReceiptData } from "@/components/receipt-templates";

// 1. HTML OUTPUT RENDERER
export class HtmlRenderer {
  static render(
    model: UniversalReceiptModel | any,
    options?: RenderOptions & { templateConfig?: ReceiptTemplateConfig },
  ): string {
    const tpl = options?.templateConfig || getActiveTemplateConfig();
    const templateName = model.template || (tpl as any).name || "Classic";
    const showLogo = options?.showLogo !== false;
    const showQr = options?.showQr !== false;
    const showBarcode = options?.showBarcode !== false;
    const qrPosition = model.metadata?.qrPosition || (tpl.footer?.showQrCode ? "Bottom" : "None");
    const paperWidth = options?.paperWidth || tpl.paperWidth || "80mm";
    const shopName = model.business?.name || model.shop?.name || model.store?.name || "Store";
    const resolvedUpiId = String(model.metadata?.upiId || model.shop?.upiId || "").trim();
    const rawUpiPayload = String(model.qrCodeUrl || model.upiPayload || "").trim();
    const validUpiPayload = isValidUpiUri(rawUpiPayload)
      ? rawUpiPayload
      : buildUpiUri({
          vpa: resolvedUpiId,
          payeeName: shopName,
          amountPaise: Math.round((Number(model.grandTotal ?? model.total ?? 0) || 0) * 100),
        });

    const receiptData: ReceiptData = {
      shop: {
        logo: showLogo ? model.business?.logoUrl || model.shop?.logo || "" : "",
        name: shopName,
        address: model.business?.address || model.shop?.address || "",
        phone: model.business?.phone || model.shop?.phone || "",
        gstin: model.business?.gstin || model.shop?.gstin || "",
        upiId: resolvedUpiId,
      },
      invoiceNumber: model.invoiceNumber || "",
      date: model.date || "",
      time: model.time || "",
      cashier: model.cashierName || model.cashier || "Admin",
      customer: {
        name: model.customer?.name || "Walk-in Customer",
        phone: model.customer?.phone,
        gstin: model.customer?.gstin,
      },
      items: (model.items || []).map((it: any) => ({
        name: it.name || it.product_name || "Item",
        qty: Number(it.qty || it.quantity || 1),
        price: Number(it.price || it.selling_price || 0),
        discount: Number(it.discount || 0),
        gst: Number(it.tax || it.gst || 0),
        lineTotal: Number(
          it.total || it.lineTotal || it.line_total || Number(it.price || 0) * Number(it.qty || 1),
        ),
      })),
      subtotal: Number(model.subtotal || 0),
      discount: Number(model.discount || 0),
      gst: Number(model.tax || model.gst || 0),
      grandTotal: Number(model.grandTotal || model.grand_total || model.total || 0),
      paymentMethod: model.payment?.method || model.paymentMethod || "Cash",
      upiQrCode: showQr && validUpiPayload ? model.metadata?.upiQrCode || model.upiQrCode : undefined,
      upiPayload: showQr ? validUpiPayload : "",
      barcodeData: model.barcodeData || model.invoiceNumber || "",
      thankYouMessage:
        model.footerText ||
        model.thankYouMessage ||
        tpl.footer?.thankYouMessage ||
        "Thank you for shopping with us",
      invoiceHeader: model.metadata?.invoiceHeader || model.invoiceHeader,
      primaryColor: model.metadata?.primaryColor || model.primaryColor,
    };

    const containerWidth = paperWidth === "58mm" ? "58mm" : paperWidth === "A4" ? "210mm" : "80mm";

    const innerHtml = renderToStaticMarkup(
      React.createElement(ReceiptRenderer, {
        receipt: receiptData,
        templateName,
        qrPosition: (qrPosition === "Top" ? "Top" : "Bottom") as any,
        paperWidth: paperWidth as any,
        showLogo,
        showQr,
        showBarcode,
      }),
    );

    return `
      <div style="width: ${containerWidth}; margin: 0 auto; background: #ffffff; color: #000000; box-sizing: border-box; padding: 2mm; font-family: sans-serif;">
        ${innerHtml}
      </div>
    `;
  }
}

// Helper functions for character-width deterministic layout
export function formatThermalCurrency(amount: number, isDiscount: boolean = false): string {
  const num = Math.abs(Number(amount) || 0).toFixed(2);
  return isDiscount ? `-Rs ${num}` : `Rs ${num}`;
}

export function wrapText(str: string, width: number): string[] {
  if (!str) return [];
  const words = str.trim().split(/\s+/);
  const lines: string[] = [];
  let current = "";

  for (const word of words) {
    if ((current + (current ? " " : "") + word).length <= width) {
      current += (current ? " " : "") + word;
    } else {
      if (current) lines.push(current);
      if (word.length > width) {
        let remaining = word;
        while (remaining.length > width) {
          lines.push(remaining.substring(0, width));
          remaining = remaining.substring(width);
        }
        current = remaining;
      } else {
        current = word;
      }
    }
  }
  if (current) lines.push(current);
  return lines;
}

export function resolveModelQrUri(model: UniversalReceiptModel | any): string {
  const existing = String(model?.qrCodeUrl || model?.payment?.upiQrCode || "").trim();
  if (isValidUpiUri(existing)) return existing;
  return buildUpiUri({
    vpa: model?.metadata?.upiId || model?.payment?.upiId,
    payeeName: model?.business?.name || model?.store?.name || "Store",
    amountPaise: Math.round((Number(model?.grandTotal) || 0) * 100),
  });
}

export function resolveModelBarcodeValue(model: UniversalReceiptModel | any): string {
  return String(model?.barcodeData || model?.invoiceNumber || "")
    .replace(/[^\x20-\x7E]/g, "")
    .trim()
    .slice(0, 32);
}

export function resolveModelLogoSource(model: UniversalReceiptModel | any): string {
  const val = String(
    model?.business?.logoUrl ||
      model?.shop?.logo ||
      model?.branding?.logo ||
      model?.store?.logo ||
      model?.logoUrl ||
      "",
  ).trim();
  if (!val || val === "/logo.png") return "";
  // Thermal heads are at most 576 dots wide: ask Cloudinary for a small PNG instead of the original.
  return val.replace(/^(https:\/\/res\.cloudinary\.com\/[^/]+\/image\/upload\/)(?!w_)/, "$1w_384,c_limit,f_png/");
}

async function rasterizeThermalLogoCanvas(
  imageUrl?: string,
  maxWidthDots: number = 240,
  maxHeightDots: number = 120,
): Promise<{ canvas: HTMLCanvasElement; width: number; height: number } | null> {
  if (!imageUrl || typeof window === "undefined" || typeof document === "undefined") {
    return null;
  }

  const resolvedUrl = buildImageUrl(imageUrl) || imageUrl.trim();
  if (!resolvedUrl) return null;

  // Fetch non-data URLs as Blob first so cross-origin servers with CORS keep the canvas untainted.
  let objectUrl: string | null = null;
  if (!resolvedUrl.startsWith("data:image/")) {
    try {
      const res = await fetch(resolvedUrl, { mode: "cors" });
      if (res.ok) {
        const blob = await res.blob();
        objectUrl = URL.createObjectURL(blob);
      }
    } catch {
      // Fall back to direct image loading
    }
  }

  return new Promise((resolve) => {
    let settled = false;
    const finish = (val: { canvas: HTMLCanvasElement; width: number; height: number } | null) => {
      if (settled) return;
      settled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      resolve(val);
    };
    const timer = setTimeout(() => finish(null), 4000);

    try {
      const targetSrc = objectUrl || resolvedUrl;
      const img = new Image();
      if (!objectUrl && !resolvedUrl.startsWith("data:")) {
        img.crossOrigin = "anonymous";
      }

      img.onload = () => {
        clearTimeout(timer);
        try {
          const origW = img.naturalWidth || img.width;
          const origH = img.naturalHeight || img.height;
          if (!origW || !origH) {
            finish(null);
            return;
          }

          let width = origW;
          let height = origH;

          // Preserve aspect ratio cleanly while fitting thermal paper roll width & max height
          if (width > maxWidthDots || height > maxHeightDots) {
            const ratio = Math.min(maxWidthDots / width, maxHeightDots / height);
            width = Math.round(width * ratio);
            height = Math.round(height * ratio);
          }

          // ESC/POS raster bitmap width must be a multiple of 8 dots; adjust height proportionally
          const alignedWidth = Math.max(8, Math.floor(width / 8) * 8);
          if (alignedWidth !== width && width > 0) {
            height = Math.max(8, Math.round((height * alignedWidth) / width));
            width = alignedWidth;
          }
          if (width <= 0 || height <= 0) {
            finish(null);
            return;
          }

          const canvas = document.createElement("canvas");
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext("2d");
          if (!ctx) {
            finish(null);
            return;
          }

          // Composite transparent logos onto solid white thermal background
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, width, height);
          ctx.drawImage(img, 0, 0, width, height);

          finish({ canvas, width, height });
        } catch (rasterErr) {
          console.warn("[ThermalLogo] Raster conversion error:", rasterErr);
          finish(null);
        }
      };

      img.onerror = () => {
        clearTimeout(timer);
        finish(null);
      };

      img.src = targetSrc;
    } catch {
      clearTimeout(timer);
      finish(null);
    }
  });
}

export async function loadThermalLogoMonochrome(
  imageUrl?: string,
  maxWidthDots: number = 240,
  maxHeightDots: number = 120,
): Promise<{ data: Uint8ClampedArray; width: number; height: number } | null> {
  const rendered = await rasterizeThermalLogoCanvas(imageUrl, maxWidthDots, maxHeightDots);
  if (!rendered) return null;
  try {
    const ctx = rendered.canvas.getContext("2d");
    if (!ctx) return null;
    const imgData = ctx.getImageData(0, 0, rendered.width, rendered.height);
    return { data: imgData.data, width: rendered.width, height: rendered.height };
  } catch {
    return null;
  }
}

export async function loadThermalLogoDataUrl(
  imageUrl?: string,
  maxWidthDots: number = 240,
  maxHeightDots: number = 120,
): Promise<string | null> {
  const rendered = await rasterizeThermalLogoCanvas(imageUrl, maxWidthDots, maxHeightDots);
  if (!rendered) return null;
  try {
    return rendered.canvas.toDataURL("image/png");
  } catch {
    return null;
  }
}

// 2. ESC/POS HARDWARE RENDERER
export class EscPosRenderer {
  static render(
    model: UniversalReceiptModel,
    options?: RenderOptions & {
      templateConfig?: ReceiptTemplateConfig;
      logoBitmap?: { data: Uint8ClampedArray | Uint8Array; width: number; height: number } | null;
    },
  ): Uint8Array {
    const encoder = new EscPosEncoder();
    const tpl = options?.templateConfig || getActiveTemplateConfig();
    const paperWidth = options?.paperWidth || tpl.paperWidth || "58mm";
    const isSmallPaper =
      paperWidth === "58mm" ||
      (paperWidth as string) === "55mm" ||
      (paperWidth as string) === "2inch";
    const maxLen = options?.charsPerLine || (isSmallPaper ? 32 : 48);
    const divider = "-".repeat(maxLen);

    const padRight = (str: string, len: number) =>
      str.length > len ? str.substring(0, len) : str.padEnd(len, " ");
    const padLeft = (str: string, len: number) =>
      str.length > len ? str.substring(str.length - len) : str.padStart(len, " ");

    if (options?.openDrawer) {
      encoder.openCashDrawer();
    }

    // 1. Centered Shop Logo (if available)
    encoder.align("center");
    if (options?.showLogo !== false && options?.logoBitmap) {
      encoder.rasterImage(
        options.logoBitmap.data,
        options.logoBitmap.width,
        options.logoBitmap.height,
      );
      encoder.line();
    }

    // 2. Business Header
    encoder.align("center");
    if (model.business.name) {
      encoder
        .bold(true)
        .size(isSmallPaper ? 1 : 2, isSmallPaper ? 2 : 2)
        .line(model.business.name)
        .size(1, 1)
        .bold(false);
    }
    if (model.store?.name && model.store.name !== model.business.name) {
      encoder.line(model.store.name);
    }
    if (model.business.address) {
      wrapText(model.business.address, maxLen).forEach((l) => encoder.line(l));
    }
    if (model.business.phone) {
      encoder.line(`Ph: ${model.business.phone}`);
    }
    if (model.business.gstin) {
      encoder.line(`GSTIN: ${model.business.gstin}`);
    }

    // 3. Invoice & Customer Metadata (LEFT ALIGNED)
    encoder.align("left").line(divider);
    encoder.line(`INV: ${model.invoiceNumber}`);
    encoder.line(`DATE: ${model.date}`);
    if (model.time) {
      encoder.line(`TIME: ${model.time}`);
    }
    if (
      model.customer?.name &&
      model.customer.name.trim() !== "" &&
      model.customer.name !== "undefined" &&
      model.customer.name !== "null"
    ) {
      wrapText(`CUSTOMER: ${model.customer.name}`, maxLen).forEach((l) => encoder.line(l));
    }
    if (
      model.customer?.phone &&
      model.customer.phone.trim() !== "" &&
      model.customer.phone !== "undefined" &&
      model.customer.phone !== "null"
    ) {
      encoder.line(`PHONE: ${model.customer.phone}`);
    }
    if (
      model.cashierName &&
      model.cashierName.trim() !== "" &&
      model.cashierName !== "undefined" &&
      model.cashierName !== "null"
    ) {
      encoder.line(`CASHIER: ${model.cashierName}`);
    }
    encoder.line(divider);

    // 4. Item Table Header
    const headerRight = "TOTAL";
    const headerLeft = "ITEM";
    const headerSpaces = Math.max(1, maxLen - headerLeft.length - headerRight.length);
    encoder.line(headerLeft + " ".repeat(headerSpaces) + headerRight);
    encoder.line(divider);

    // 5. Purchased Items (Strict Amount Column Reservation - Amount NEVER Wraps)
    for (const item of model.items) {
      const rightCol = formatThermalCurrency(item.total);
      const rightColLen = rightCol.length;
      const maxLeftWidth = maxLen - rightColLen - 1; // reserve right column + 1 separator space
      const prefix = `${item.qty}x ${item.name}`;

      if (prefix.length <= maxLeftWidth) {
        const spaceCount = maxLen - prefix.length - rightColLen;
        encoder.line(prefix + " ".repeat(spaceCount) + rightCol);
      } else {
        const itemLines = wrapText(prefix, maxLeftWidth);
        const firstLineLeft = itemLines[0] || prefix.substring(0, maxLeftWidth);
        const firstSpaceCount = maxLen - firstLineLeft.length - rightColLen;
        encoder.line(firstLineLeft + " ".repeat(firstSpaceCount) + rightCol);
        for (let i = 1; i < itemLines.length; i++) {
          encoder.line(itemLines[i]);
        }
      }
    }
    encoder.line(divider);

    // 6. Totals (Subtotal, Discount, GST Tax, Grand Total - Single Line Intact)
    const renderTotalRow = (label: string, valueStr: string, isBold: boolean = false) => {
      const spaceCount = Math.max(1, maxLen - label.length - valueStr.length);
      const rowStr = label + " ".repeat(spaceCount) + valueStr;
      if (isBold) {
        encoder.bold(true).line(rowStr).bold(false);
      } else {
        encoder.line(rowStr);
      }
    };

    renderTotalRow("Subtotal", formatThermalCurrency(model.subtotal));
    if (Number(model.discount) > 0) {
      renderTotalRow("Discount", formatThermalCurrency(model.discount, true));
    }
    if (Number(model.tax) > 0) {
      renderTotalRow("GST Tax", formatThermalCurrency(model.tax));
    }
    encoder.line(divider);
    renderTotalRow("GRAND TOTAL", formatThermalCurrency(model.grandTotal), true);
    encoder.line(divider);

    // 7. Payment Method (CENTERED)
    const payMethod = model.payment?.method || "Cash";
    encoder.align("center").line(`Paid via ${payMethod}`);

    // 8. Centered UPI QR Code (strictly requires valid UPI URI — never fall back to non-UPI URL)
    const qrSize = maxLen === 48 ? 4 : 3;
    const validQrUri = resolveModelQrUri(model);
    if (options?.showQr !== false && validQrUri) {
      encoder.line();
      encoder.qrCode(validQrUri, qrSize);
      encoder.align("center");
      encoder.line("Scan to Pay via UPI");
      encoder.line();
      encoder.align("left");
    }

    // 9. Invoice Barcode (explicit profile/options toggle controls visibility)
    const barcodeValue = resolveModelBarcodeValue(model);
    if (options?.showBarcode !== false && barcodeValue) {
      const barWidth = isSmallPaper && barcodeValue.length > 14 ? 1 : 2;
      encoder.barcode(barcodeValue, "CODE128", {
        width: barWidth,
        height: isSmallPaper ? 48 : 56,
      });
    }

    // 10. Footer (CENTERED)
    encoder.align("center");
    const footerMsg =
      model.footerText || tpl.footer.thankYouMessage || "Thank you for shopping with us!";
    wrapText(footerMsg, maxLen).forEach((l) => encoder.line(l));
    if (tpl.footer.termsText) {
      wrapText(tpl.footer.termsText, maxLen).forEach((l) => encoder.line(l));
    }
    encoder.line("Powered by Apka Bill POS");
    encoder.feed(3);

    if (options?.autoCut !== false) {
      encoder.cut(false);
    }

    return encoder.encode();
  }

  static async renderAsync(
    model: UniversalReceiptModel,
    options?: RenderOptions & { templateConfig?: ReceiptTemplateConfig },
  ): Promise<Uint8Array> {
    const isSmallPaper =
      options?.paperWidth === "58mm" ||
      (options?.paperWidth as string) === "55mm" ||
      (options?.paperWidth as string) === "2inch";
    const maxDots = isSmallPaper ? 240 : 340;
    const logoUrl = options?.showLogo !== false ? resolveModelLogoSource(model) : "";

    let logoBitmap = null;
    if (logoUrl) {
      logoBitmap = await loadThermalLogoMonochrome(logoUrl, maxDots, 120);
    }

    return this.render(model, {
      ...options,
      logoBitmap,
    });
  }
}

// 3. PDF RENDERER
export class PdfRenderer {
  static async renderBlob(invoiceNumber: string): Promise<Blob> {
    return await downloadSalePdf(invoiceNumber);
  }
}

// 4. DANTSU FORMATTED TEXT RENDERER FOR NATIVE ANDROID ESC/POS
export class DantsuFormattedRenderer {
  static render(
    model: UniversalReceiptModel,
    options?: RenderOptions & { resolvedLogoUrl?: string | null },
  ): string {
    const paperWidth = options?.paperWidth || "58mm";
    const isSmallPaper =
      paperWidth === "58mm" ||
      (paperWidth as string) === "55mm" ||
      (paperWidth as string) === "2inch";
    const maxLen = options?.charsPerLine || (isSmallPaper ? 32 : 48);
    const divider = "-".repeat(maxLen);

    const sb: string[] = [];

    // 1. Centered Shop Logo (explicit toggle)
    const rawLogo =
      options?.resolvedLogoUrl !== undefined
        ? options.resolvedLogoUrl
        : resolveModelLogoSource(model);
    if (options?.showLogo !== false && rawLogo) {
      sb.push(`[C]<img>${rawLogo}</img>`);
    }

    // 2. Header
    if (model.business.name) sb.push(`[C]<b><font size='big'>${model.business.name}</font></b>`);
    if (model.store?.name && model.store.name !== model.business.name)
      sb.push(`[C]${model.store.name}`);
    if (model.business.address) sb.push(`[C]${model.business.address}`);
    if (model.business.phone) sb.push(`[C]Ph: ${model.business.phone}`);
    if (model.business.gstin) sb.push(`[C]GSTIN: ${model.business.gstin}`);

    sb.push(`[C]${divider}`);

    // 3. Invoice details (LEFT)
    sb.push(`[L]INV: ${model.invoiceNumber}`);
    sb.push(`[L]DATE: ${model.date}`);
    if (model.time) sb.push(`[L]TIME: ${model.time}`);
    if (
      model.customer?.name &&
      model.customer.name.trim() !== "" &&
      model.customer.name !== "undefined" &&
      model.customer.name !== "null"
    ) {
      sb.push(`[L]CUSTOMER: ${model.customer.name}`);
    }
    if (
      model.customer?.phone &&
      model.customer.phone.trim() !== "" &&
      model.customer.phone !== "undefined" &&
      model.customer.phone !== "null"
    ) {
      sb.push(`[L]PHONE: ${model.customer.phone}`);
    }
    if (
      model.cashierName &&
      model.cashierName.trim() !== "" &&
      model.cashierName !== "undefined" &&
      model.cashierName !== "null"
    ) {
      sb.push(`[L]CASHIER: ${model.cashierName}`);
    }

    sb.push(`[C]${divider}`);

    // 4. Table Header
    sb.push(`[L]ITEM[R]TOTAL`);
    sb.push(`[C]${divider}`);

    // 5. Items (Safe Currency Fallback - Rs XXXX.XX)
    for (const item of model.items) {
      const itemTotalStr = formatThermalCurrency(item.total);
      const prefix = `${item.qty}x ${item.name}`;
      sb.push(`[L]${prefix}[R]${itemTotalStr}`);
    }

    sb.push(`[C]${divider}`);

    // 6. Summary (Safe Currency Fallback)
    sb.push(`[L]Subtotal[R]${formatThermalCurrency(model.subtotal)}`);
    if (Number(model.discount) > 0) {
      sb.push(`[L]Discount[R]${formatThermalCurrency(model.discount, true)}`);
    }
    if (Number(model.tax) > 0) {
      sb.push(`[L]GST Tax[R]${formatThermalCurrency(model.tax)}`);
    }

    sb.push(`[C]${divider}`);
    sb.push(`[L]<b>GRAND TOTAL</b>[R]<b>${formatThermalCurrency(model.grandTotal)}</b>`);
    sb.push(`[C]${divider}`);

    // 7. Payment Method (CENTERED)
    const payMethod = model.payment?.method || "Cash";
    sb.push(`[C]Paid via ${payMethod}`);

    // 8. UPI QR Code (strictly requires valid UPI URI — never prints non-UPI fallback QR)
    const validQrUri = resolveModelQrUri(model);
    if (options?.showQr !== false && validQrUri) {
      const qrSize = maxLen === 48 ? 25 : 20;
      sb.push(`\n[C]<qrcode size='${qrSize}'>${validQrUri}</qrcode>`);
      sb.push(`[C]Scan to Pay via UPI\n`);
    }

    // 9. Invoice Barcode (explicit profile/options toggle; fits 58mm paper cleanly)
    const barcodeValue = resolveModelBarcodeValue(model);
    if (options?.showBarcode !== false && barcodeValue) {
      const barWidth = isSmallPaper && barcodeValue.length > 14 ? 1 : 2;
      const barHeight = isSmallPaper ? 45 : 55;
      sb.push(`[C]<barcode type='128' width='${barWidth}' height='${barHeight}'>${barcodeValue}</barcode>`);
    }

    // 10. Footer (CENTERED)
    sb.push(`[C]${model.footerText || "Thank you for shopping with us!"}`);
    sb.push(`[C]Powered by Apka Bill POS`);
    sb.push(`\n`);

    if (options?.autoCut !== false) {
      sb.push(`[C]<cut/>`);
    }

    return sb.join("\n");
  }

  static async renderAsync(
    model: UniversalReceiptModel,
    options?: RenderOptions,
  ): Promise<string> {
    const paperWidth = options?.paperWidth || "58mm";
    const isSmallPaper =
      paperWidth === "58mm" ||
      (paperWidth as string) === "55mm" ||
      (paperWidth as string) === "2inch";
    let resolvedLogoUrl: string | null = null;
    if (options?.showLogo !== false) {
      const rawLogo = resolveModelLogoSource(model);
      if (rawLogo) {
        const fitted = await loadThermalLogoDataUrl(rawLogo, isSmallPaper ? 240 : 340, 120);
        resolvedLogoUrl = fitted || rawLogo;
      }
    }
    return this.render(model, { ...options, resolvedLogoUrl });
  }
}

// UNIVERSAL RECEIPT RENDERER FACADE
export class UniversalReceiptRenderer {
  static toHtml(model: UniversalReceiptModel, options?: RenderOptions): string {
    return HtmlRenderer.render(model, options);
  }

  static toEscPos(model: UniversalReceiptModel, options?: RenderOptions): Uint8Array {
    return EscPosRenderer.render(model, options);
  }

  static async toEscPosAsync(
    model: UniversalReceiptModel,
    options?: RenderOptions,
  ): Promise<Uint8Array> {
    return await EscPosRenderer.renderAsync(model, options);
  }

  static toDantsuFormattedText(model: UniversalReceiptModel, options?: RenderOptions): string {
    return DantsuFormattedRenderer.render(model, options);
  }

  static async toDantsuFormattedTextAsync(
    model: UniversalReceiptModel,
    options?: RenderOptions,
  ): Promise<string> {
    return await DantsuFormattedRenderer.renderAsync(model, options);
  }

  static async toPdfBlob(invoiceNumber: string): Promise<Blob> {
    return await PdfRenderer.renderBlob(invoiceNumber);
  }
}
