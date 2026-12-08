import { Request, Response, NextFunction } from "express";
import { ProductService } from "../services/product.service";
import { logger } from "../logger/logger";
import { getTenantContext, storeStorage } from "../db/context";
import { AuthenticatedRequest } from "../middleware/auth.middleware";
import { getCloudinaryCreds, uploadImageToCloudinary } from "../utils/cloudinary-upload";
import { ProductAutofillService } from "../services/product-autofill.service";
import { GoogleSyncDispatcher } from "../services/google-sync-dispatcher.service";

export class ProductController {
  private service: ProductService;

  constructor() {
    this.service = new ProductService();
  }

  getAll = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const products = await this.service.getAll();
      res.status(200).json({
        success: true,
        data: products,
      });
    } catch (error) {
      next(error);
    }
  };

  getById = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const id = parseInt(req.params.id as string, 10);
      if (isNaN(id)) {
        res.status(400).json({
          success: false,
          message: "Validation Error",
          error: "ID must be a number",
        });
        return;
      }
      const product = await this.service.getById(id);
      res.status(200).json({
        success: true,
        data: product,
      });
    } catch (error) {
      next(error);
    }
  };

  create = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const product = await this.service.create(req.body);
      res.status(201).json({
        success: true,
        data: product,
      });

      // Non-blocking Google Sync Event Dispatch
      GoogleSyncDispatcher.dispatchSyncEvent("PRODUCT_CREATED", product, getTenantContext());
    } catch (error) {
      next(error);
    }
  };

  update = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const id = parseInt(req.params.id as string, 10);
      if (isNaN(id)) {
        res.status(400).json({
          success: false,
          message: "Validation Error",
          error: "ID must be a number",
        });
        return;
      }
      const product = await this.service.update(id, req.body);
      res.status(200).json({
        success: true,
        data: product,
      });

      // Non-blocking Google Sync Event Dispatch
      GoogleSyncDispatcher.dispatchSyncEvent("PRODUCT_UPDATED", product, getTenantContext());
    } catch (error) {
      next(error);
    }
  };

  delete = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const id = parseInt(req.params.id as string, 10);
      if (isNaN(id)) {
        res.status(400).json({
          success: false,
          message: "Validation Error",
          error: "ID must be a number",
        });
        return;
      }
      await this.service.delete(id);
      res.status(200).json({
        success: true,
        data: null,
      });

      // Non-blocking Google Sync Event Dispatch
      GoogleSyncDispatcher.dispatchSyncEvent("PRODUCT_ARCHIVED", { id, isActive: false }, getTenantContext());
    } catch (error) {
      next(error);
    }
  };

  search = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const query = String(req.query.q || "");
      if (!req.query.q) {
        res.status(400).json({
          success: false,
          message: "Validation Error",
          error: "Search query parameter 'q' is required",
        });
        return;
      }
      const products = await this.service.search(query);
      res.status(200).json({
        success: true,
        data: products,
      });
    } catch (error) {
      next(error);
    }
  };

  /**
   * Product photo: multipart "image" file or JSON { image: "data:image/...;base64,..." }.
   * Goes to Cloudinary over plain fetch (works on Cloudflare Workers, which have no disk);
   * one public_id per product, so a new photo replaces the old one.
   */
  uploadImage = async (req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const id = parseInt(req.params.id as string, 10);
      if (isNaN(id)) {
        res.status(400).json({ success: false, message: "Validation Error", error: "ID must be a number" });
        return;
      }

      const bodyImage = typeof req.body?.image === "string" ? req.body.image : "";
      const dataUrl = req.file?.buffer
        ? `data:${req.file.mimetype};base64,${req.file.buffer.toString("base64")}`
        : /^data:image\/(png|jpe?g|webp);base64,[A-Za-z0-9+/=]+$/.test(bodyImage)
          ? bodyImage
          : "";
      if (!dataUrl) {
        res.status(400).json({ success: false, message: "Validation Error", error: "Choose a .jpg, .png or .webp photo" });
        return;
      }
      if (dataUrl.length > 7_000_000) {
        res.status(400).json({ success: false, message: "Validation Error", error: "Photo is too large (max 5 MB)" });
        return;
      }
      if (!getCloudinaryCreds()) {
        res.status(503).json({
          success: false,
          message: "Photo upload is not set up yet",
          error: "Photo upload is not set up yet. Ask Apka Bill support to connect image storage.",
        });
        return;
      }

      // Multipart parsing can drop the AsyncLocalStorage tenant context, so bind it again from the token.
      const ctx = getTenantContext();
      const tenant = {
        organizationId: req.user?.organization_id || ctx.organizationId,
        currentStoreId: req.user?.store_id || ctx.currentStoreId,
        userId: req.user?.id || ctx.userId,
        role: req.user?.role || ctx.role,
      };
      await storeStorage.run(tenant as any, async () => {
        const product = await this.service.getById(id);
        if (!product) {
          res.status(404).json({ success: false, message: "Not Found", error: `Product with ID ${id} not found` });
          return;
        }
        const secureUrl = await uploadImageToCloudinary(
          dataUrl,
          `orion_products/org_${tenant.organizationId}/store_${tenant.currentStoreId}`,
          `product_${id}`,
        );
        const updatedProduct = await this.service.update(id, { image_url: secureUrl });
        res.status(200).json({ success: true, imageUrl: secureUrl, data: updatedProduct });
      });
    } catch (error) {
      next(error);
    }
  };

  /** POST /products/auto-fill { photos?: boolean, exclude?: number[] }: categories from names, then photos in small batches. */
  autoFill = async (req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const svc = new ProductAutofillService();
      const categorized = await svc.fillCategories();
      const exclude = Array.isArray(req.body?.exclude) ? req.body.exclude.map(Number).filter(Number.isFinite) : [];
      const photos = req.body?.photos ? await svc.fillPhotos(6, exclude) : null;
      res.status(200).json({ success: true, data: { categorized, ...(photos || {}) } });
    } catch (error: any) {
      if (error?.statusCode === 503) {
        res.status(503).json({ success: false, message: error.message, error: error.message });
        return;
      }
      next(error);
    }
  };

  getMovements = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const id = parseInt(req.params.id as string, 10);
      if (isNaN(id)) {
        res.status(400).json({
          success: false,
          message: "Validation Error",
          error: "ID must be a number",
        });
        return;
      }
      const movements = await this.service.getMovements(id);
      res.status(200).json({
        success: true,
        data: movements,
      });
    } catch (error) {
      next(error);
    }
  };
}
