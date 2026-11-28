/**
 * Seed the Nonise catalogue into the shared My Grafix Supabase project.
 *
 * One pass per product: upload public/assets/nonise/<slug>.webp to R2 and
 * upsert the product row with the same slug. Slugs are read from
 * src/data/noniseData.ts and are never regenerated from names — the live URLs
 * are already indexed.
 *
 *   npm run seed -- --dry-run   validate env, slugs and images only
 *   npm run seed                upload photos and write the rows
 *
 * Needs in .env.local (or .env):
 *   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY
 *   R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_PUBLIC_URL
 *   R2_BUCKET (optional, defaults to my-grafix-uploads)
 */
import dotenv from 'dotenv';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import { PRODUCTS } from '../src/data/noniseData';

dotenv.config({ path: ['.env.local', '.env'] });

const CLIENT_ID = 'nonise-florist';
const R2_PREFIX = `clients/${CLIENT_ID}/products`;
const BATCH_SIZE = 50;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const assetDir = path.resolve(__dirname, '..', 'public', 'assets', 'nonise');

const dryRun = process.argv.includes('--dry-run');

const env = process.env;
const supabaseUrl = (env.SUPABASE_URL || '').replace(/\/+$/, '');
const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY || '';
const r2PublicUrl = (env.R2_PUBLIC_URL || '').replace(/\/+$/, '');
const r2Bucket = env.R2_BUCKET || 'my-grafix-uploads';

function fail(message: string): never {
  console.error(`\n${message}`);
  process.exit(1);
}

function requireEnv(names: string[]): void {
  const missing = names.filter((name) => !env[name]);
  if (missing.length) {
    fail(
      `Missing ${missing.join(', ')}. Add them to .env.local (see .env.example), then re-run.\n` +
        'Tip: `npm run seed -- --dry-run` validates the catalogue without credentials.'
    );
  }
}

async function supabase(pathAndQuery: string, init: RequestInit = {}) {
  const response = await fetch(`${supabaseUrl}/rest/v1/${pathAndQuery}`, {
    ...init,
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      'Content-Type': 'application/json',
      ...(init.headers || {}),
    },
  });

  if (!response.ok) {
    throw new Error(
      `Supabase ${init.method || 'GET'} ${pathAndQuery} failed (${response.status}): ${await response.text()}`
    );
  }
  if (response.status === 204) return null;
  return response.json();
}

async function ensureCategories(names: string[]): Promise<Map<string, string>> {
  const rows = await supabase(`categories?client_id=eq.${CLIENT_ID}&select=id,name`);
  const byName = new Map<string, string>(
    (rows || []).map((row: { id: string; name: string }) => [row.name, row.id])
  );

  const missing = names.filter((name) => !byName.has(name));
  if (missing.length) {
    const inserted = await supabase('categories?select=id,name', {
      method: 'POST',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify(missing.map((name) => ({ client_id: CLIENT_ID, name }))),
    });
    for (const row of inserted || []) byName.set(row.name, row.id);
  }
  return byName;
}

interface ExistingProduct {
  id: string;
  sku: string;
  slug: string | null;
}

// Match by SKU or slug, so the seed also adopts rows created in the dashboard.
async function loadExistingProducts(): Promise<Map<string, ExistingProduct>> {
  const rows = await supabase(`products?client_id=eq.${CLIENT_ID}&select=id,sku,slug`);
  const byKey = new Map<string, ExistingProduct>();
  for (const row of rows || []) {
    if (row.sku) byKey.set(`sku:${row.sku}`, row);
    if (row.slug) byKey.set(`slug:${row.slug}`, row);
  }
  return byKey;
}

async function uploadImages(): Promise<Map<string, string>> {
  requireEnv([
    'R2_ACCOUNT_ID',
    'R2_ACCESS_KEY_ID',
    'R2_SECRET_ACCESS_KEY',
    'R2_PUBLIC_URL',
  ]);

  const s3 = new S3Client({
    region: 'auto',
    endpoint: `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: env.R2_ACCESS_KEY_ID!,
      secretAccessKey: env.R2_SECRET_ACCESS_KEY!,
    },
  });

  const imageUrls = new Map<string, string>();
  const queue = [...PRODUCTS];

  async function worker() {
    for (let product = queue.shift(); product; product = queue.shift()) {
      const fileName = `${product.slug}.webp`;
      const body = fs.readFileSync(path.join(assetDir, fileName));
      const key = `${R2_PREFIX}/${fileName}`;

      await s3.send(
        new PutObjectCommand({
          Bucket: r2Bucket,
          Key: key,
          Body: body,
          ContentType: 'image/webp',
        })
      );
      imageUrls.set(product.slug, `${r2PublicUrl}/${key}`);
    }
  }

  // Small concurrency keeps 108 uploads quick without tripping rate limits.
  await Promise.all(Array.from({ length: 6 }, worker));
  return imageUrls;
}

function productRow(
  product: (typeof PRODUCTS)[number],
  categoryId: string,
  imageUrl: string
) {
  return {
    client_id: CLIENT_ID,
    name: product.name,
    // Deterministic SKU so re-running the seed matches the same row.
    sku: `NF-${product.slug}`,
    category_id: categoryId,
    price: product.priceZAR,
    cost_price: 0,
    // Made-to-order florals: a high count avoids low-stock noise.
    stock_qty: 100,
    low_stock_warning: 5,
    image_url: imageUrl,
    variants: product.colorOptions ?? [],
    is_hidden: false,
    display_on_website: true,
    slug: product.slug,
    description: product.description,
    whats_included: product.includes,
  };
}

async function main(): Promise<void> {
  if (!PRODUCTS.length) fail('The catalogue is empty.');
  if (new Set(PRODUCTS.map((product) => product.slug)).size !== PRODUCTS.length) {
    fail('Duplicate product slug in catalogue — fix src/data/noniseData.ts first.');
  }

  const missingImages = PRODUCTS.filter(
    (product) => !fs.existsSync(path.join(assetDir, `${product.slug}.webp`))
  );
  if (missingImages.length) {
    fail(`Missing photos:\n${missingImages.map((p) => `${p.slug}.webp`).join('\n')}`);
  }

  const categories = [...new Set(PRODUCTS.map((product) => product.wooCategory))];
  console.log(
    `Catalogue OK: ${PRODUCTS.length} products, ${categories.length} categories, all photos present.`
  );

  if (dryRun) {
    console.log('Dry run — nothing uploaded or written.');
    return;
  }

  requireEnv(['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'R2_PUBLIC_URL']);

  const imageUrls = await uploadImages();
  console.log(`Uploaded ${imageUrls.size} photos to r2://${r2Bucket}/${R2_PREFIX}/`);

  const [categoryIds, existingProducts] = await Promise.all([
    ensureCategories(categories),
    loadExistingProducts(),
  ]);

  const inserts: ReturnType<typeof productRow>[] = [];
  const updates: Array<{ id: string; fields: Record<string, unknown> }> = [];

  for (const product of PRODUCTS) {
    const categoryId = categoryIds.get(product.wooCategory);
    if (!categoryId) throw new Error(`Category "${product.wooCategory}" was not created.`);

    const row = productRow(product, categoryId, imageUrls.get(product.slug)!);
    const existing = existingProducts.get(`sku:${row.sku}`) ?? existingProducts.get(`slug:${row.slug}`);

    if (existing) {
      // Never overwrite client_id, sku, stock_qty or cost_price on an existing row.
      const { client_id: _client, sku: _sku, cost_price: _cost, stock_qty: _stock, low_stock_warning: _warn, ...fields } = row;
      updates.push({ id: existing.id, fields });
    } else {
      inserts.push(row);
    }
  }

  const updateQueue = [...updates];
  await Promise.all(
    Array.from({ length: 6 }, async () => {
      for (let job = updateQueue.shift(); job; job = updateQueue.shift()) {
        await supabase(`products?id=eq.${encodeURIComponent(job.id)}`, {
          method: 'PATCH',
          headers: { Prefer: 'return=minimal' },
          body: JSON.stringify(job.fields),
        });
      }
    })
  );

  for (let index = 0; index < inserts.length; index += BATCH_SIZE) {
    await supabase('products', {
      method: 'POST',
      headers: { Prefer: 'return=minimal' },
      body: JSON.stringify(inserts.slice(index, index + BATCH_SIZE)),
    });
  }

  console.log(
    `Seeded ${inserts.length} new products and updated ${updates.length} for ${CLIENT_ID}.`
  );
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
