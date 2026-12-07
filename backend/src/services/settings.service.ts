import { settingsRepository } from "../repositories";
import { getCloudinaryCreds, uploadImageToCloudinary } from "../utils/cloudinary-upload";
import { getTenantContext } from "../db/context";
import { ValidationError } from "../utils/errors";
import { PdfCleanupService, getMsUntilKolkata2AM } from "./pdf-cleanup.service";
import { PostgresBackupProvider } from "../storage/postgres-backup.provider";
import { databaseConfig } from "../config/database";

export class SettingsService {
  private pdfCleanupService: PdfCleanupService;

  constructor() {
    this.pdfCleanupService = new PdfCleanupService();
  }

  async getAllSettings(): Promise<Record<string, string>> {
    return settingsRepository.getAll();
  }

  async updateSettings(settings: Record<string, string>): Promise<void> {
    await settingsRepository.setMany(await this.moveLogoToCloudinary(settings));
  }

  /**
   * A logo sent as a data URL (~400 KB) is uploaded to Cloudinary and only its URL is stored, so
   * settings reads, receipts and sync pulls stop moving the image through the database.
   * Without Cloudinary credentials the data URL is stored as before.
   */
  private async moveLogoToCloudinary(settings: Record<string, string>): Promise<Record<string, string>> {
    const logoKey = ["logo", "logoUrl", "logo_url"].find((k) => typeof settings[k] === "string" && settings[k].startsWith("data:image/"));
    if (!logoKey || !getCloudinaryCreds()) return settings;
    const dataUrl = settings[logoKey];
    if (!/^data:image\/(png|jpe?g|webp|gif|svg\+xml);base64,/.test(dataUrl)) throw new ValidationError("Logo must be a PNG, JPG, WebP, GIF or SVG image");
    if (dataUrl.length > 3_000_000) throw new ValidationError("Logo is too large (max about 2 MB)");
    const { organizationId, currentStoreId } = getTenantContext();
    const url = await uploadImageToCloudinary(dataUrl, `apkabill/logos/org_${organizationId || 0}`, `store_${currentStoreId || 0}`);
    const out = { ...settings };
    for (const k of ["logo", "logoUrl", "logo_url"]) if (k in out) out[k] = url;
    return out;
  }

  async getStorageStatus(): Promise<any> {
    const totalPdfs = this.pdfCleanupService.getTotalPdfCount();
    const storageUsedMb = this.pdfCleanupService.getStorageUsedMb();
    const cleanupLogs = this.pdfCleanupService.getCleanupLogs();

    const retention = await settingsRepository.get("pdf_retention_period", "90 Days");
    const lastCleanup = await settingsRepository.get("pdf_last_cleanup", "Never");

    const msUntil2AM = getMsUntilKolkata2AM();
    const nextCleanupDate = new Date(Date.now() + msUntil2AM);

    return {
      totalPdfs,
      storageUsedMb,
      retentionPeriod: retention,
      lastCleanup,
      nextCleanup: nextCleanupDate.toISOString(),
      cleanupLogs,
    };
  }

  async triggerCleanup(): Promise<any> {
    return this.pdfCleanupService.runCleanup();
  }

  private getBackupProvider() {
    return new PostgresBackupProvider();
  }

  async backupDatabase(backupPath: string): Promise<void> {
    const provider = this.getBackupProvider();
    await provider.backup(backupPath);
  }

  async restoreDatabase(tempPath: string, targetPath: string): Promise<void> {
    const provider = this.getBackupProvider();
    await provider.restore(tempPath);
  }
}
