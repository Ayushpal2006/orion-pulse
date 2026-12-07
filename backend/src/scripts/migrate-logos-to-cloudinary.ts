/**
 * One-time move of logos stored as data URLs (settings rows, stores.logo_url, organizations.logo_url)
 * to Cloudinary; each row then holds only the https URL.
 * Dry run by default (lists what it would move). Add --apply to upload and rewrite rows.
 *   DATABASE_URL=... CLOUDINARY_URL=cloudinary://key:secret@cloud bun src/scripts/migrate-logos-to-cloudinary.ts [--apply]
 */
import { Pool } from "pg";
import { getCloudinaryCreds, uploadImageToCloudinary } from "../utils/cloudinary-upload";

const apply = process.argv.includes("--apply");
const pool = new Pool({ connectionString: process.env.DATABASE_URL });

async function main() {
  if (!getCloudinaryCreds()) throw new Error("Set CLOUDINARY_URL or CLOUDINARY_CLOUD_NAME/API_KEY/API_SECRET");

  const stores = (await pool.query(
    `select st.id, st.organization_id,
            coalesce((select s.value from settings s where s.store_id = st.id and s.key in ('logo','logoUrl','logo_url')
                       and s.value like 'data:image/%' limit 1),
                     case when st.logo_url like 'data:image/%' then st.logo_url end) as data_url
       from stores st`)).rows.filter((r) => r.data_url);
  const orgs = (await pool.query(`select id, logo_url as data_url from organizations where logo_url like 'data:image/%'`)).rows;

  console.log(`${apply ? "APPLY" : "DRY RUN"}: ${stores.length} store logo(s), ${orgs.length} organization logo(s)`);
  for (const st of stores) {
    console.log(`store ${st.id} (org ${st.organization_id}): ${Math.round(st.data_url.length / 1024)} KB`);
    if (!apply) continue;
    const url = await uploadImageToCloudinary(st.data_url, `apkabill/logos/org_${st.organization_id || 0}`, `store_${st.id}`);
    await pool.query(
      `update settings set value = $1, updated_at = now() where store_id = $2 and key in ('logo','logoUrl','logo_url') and value like 'data:image/%'`,
      [url, st.id]);
    await pool.query(`update stores set logo_url = $1 where id = $2 and logo_url like 'data:image/%'`, [url, st.id]);
    console.log(`  -> ${url}`);
  }
  for (const o of orgs) {
    console.log(`organization ${o.id}: ${Math.round(o.data_url.length / 1024)} KB`);
    if (!apply) continue;
    const url = await uploadImageToCloudinary(o.data_url, `apkabill/logos/org_${o.id}`, "organization");
    await pool.query(`update organizations set logo_url = $1 where id = $2`, [url, o.id]);
    console.log(`  -> ${url}`);
  }
}

main().catch((e) => { console.error("FAILED:", e.message); process.exitCode = 1; }).finally(() => pool.end());
