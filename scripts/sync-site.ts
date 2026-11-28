/**
 * Pull dashboard-managed products from the public site endpoint and write the
 * overrides into src/data/generatedProducts.ts.
 *
 * Runs before `vite build`, so the client bundle, prerendered pages and
 * sitemap all read the same catalogue. If the API is empty or unreachable the
 * file is reset to [] and the hardcoded catalogue in src/data/noniseData.ts is
 * used instead — a build must never fail because the dashboard is down.
 */
import dotenv from 'dotenv';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PRODUCTS } from '../src/data/noniseData';
import type { Product, SpecialtyKey } from '../src/types';

dotenv.config({ path: ['.env.local', '.env'] });

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outputFile = path.resolve(__dirname, '..', 'src', 'data', 'generatedProducts.ts');

const SITE_API_URL =
  process.env.SITE_API_URL ||
  'https://mygrafix-dashboard-worker.mygrafix.workers.dev/api/public/site?clientId=nonise-florist';

type ProductOverride = Partial<Product> & { slug: string };

// Only changed fields are written for known products, so unchanged catalogue
// rows do not get duplicated into the client bundle.
const OVERRIDE_FIELDS = [
  'name',
  'priceZAR',
  'wooCategory',
  'specialty',
  'occasions',
  'shortDescription',
  'description',
  'images',
  'altText',
  'includes',
  'presentation',
  'inStock',
  'featured',
  'badgeText',
  'colorOptions',
] as const;

interface ApiProduct {
  slug?: string;
  name?: string;
  price?: number | string;
  image_url?: string | null;
  description?: string | null;
  whats_included?: unknown;
  variants?: unknown;
  categories?: { name?: string } | { name?: string }[] | null;
}

// Dashboard category names map back to the storefront filters.
const CATEGORY_TO_SPECIALTY: Record<string, Exclude<SpecialtyKey, 'all' | 'events'>> = {
  'Basket Arrangements': 'basket-arrangements',
  'Box Arrangements': 'box-arrangements',
  Extras: 'extras',
  'Funeral Flowers': 'funeral-flowers',
  'Funeral Package Sets': 'funeral-package-sets',
  Hamper: 'hampers',
  'Gift Hampers': 'hampers',
  'Mixed Bouquets': 'mixed-bouquets',
  'Protea Bouquets': 'protea-bouquets',
  'Rose Bouquets': 'rose-bouquets',
  'Vase Arrangements': 'vase-arrangements',
};

function firstSentence(value: string, max = 158): string {
  const clean = value.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > 60 ? cut.slice(0, space) : cut).replace(/[\s.,;:!?-]+$/, '')}…`;
}

function toStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

// Stable numeric id for products added in the dashboard; the API uses UUIDs,
// but the cart keys and JSON-LD sku are numeric.
function numericId(slug: string, used: Set<number>): number {
  let hash = 0;
  for (let index = 0; index < slug.length; index += 1) {
    hash = (hash * 31 + slug.charCodeAt(index)) >>> 0;
  }
  let id = 9000 + (hash % 900000);
  while (used.has(id)) id += 1;
  used.add(id);
  return id;
}

function mapProducts(apiProducts: ApiProduct[]): ProductOverride[] {
  const existingBySlug = new Map(PRODUCTS.map((product) => [product.slug, product]));
  const usedIds = new Set(PRODUCTS.map((product) => product.id));
  const mapped: ProductOverride[] = [];

  for (const api of apiProducts) {
    const slug = api.slug?.trim();
    const name = api.name?.trim();
    const price = Number(api.price);
    if (!slug || !name || !Number.isFinite(price)) continue;

    const existing = existingBySlug.get(slug);
    const category = Array.isArray(api.categories) ? api.categories[0]?.name : api.categories?.name;
    const categoryName = category || existing?.wooCategory || 'Mixed Bouquets';
    const description = api.description?.trim() || existing?.description || '';
    const includes = toStringArray(api.whats_included);
    const variants = toStringArray(api.variants);

    const next: Product = {
      id: existing?.id ?? numericId(slug, usedIds),
      slug,
      name,
      priceZAR: price,
      wooCategory: categoryName,
      specialty: CATEGORY_TO_SPECIALTY[categoryName] ?? existing?.specialty ?? 'mixed-bouquets',
      occasions: existing?.occasions ?? ['Everyday Gifting'],
      shortDescription: existing?.shortDescription || firstSentence(description),
      description,
      // Keep any extra local angles; the dashboard stores one primary photo.
      images: api.image_url
        ? [api.image_url, ...(existing?.images.slice(1) ?? [])]
        : existing?.images ?? [],
      altText: existing?.altText ?? `${name} by Nonise Florist in Pietermaritzburg`,
      includes: includes.length ? includes : existing?.includes ?? [],
      presentation: existing?.presentation ?? 'Hand-tied arrangement',
      inStock: existing?.inStock ?? true,
      featured: existing?.featured,
      badgeText: existing?.badgeText,
      colorOptions: variants.length ? variants : existing?.colorOptions,
    };

    if (!existing) {
      mapped.push(next);
      continue;
    }

    const override: ProductOverride = { slug };
    for (const field of OVERRIDE_FIELDS) {
      if (JSON.stringify(next[field]) !== JSON.stringify(existing[field])) {
        (override as Record<string, unknown>)[field] = next[field];
      }
    }
    if (Object.keys(override).length > 1) mapped.push(override);
  }

  if (new Set(mapped.map((product) => product.slug)).size !== mapped.length) {
    throw new Error('The public site returned duplicate product slugs.');
  }
  return mapped;
}

async function fetchProducts(): Promise<ApiProduct[]> {
  const response = await fetch(SITE_API_URL, { signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const body = (await response.json()) as { products?: ApiProduct[] };
  return Array.isArray(body.products) ? body.products : [];
}

function writeGenerated(products: ProductOverride[]): void {
  const source = products.length
    ? `// ${products.length} changed products from ${SITE_API_URL}`
    : '// API empty, unchanged or unreachable — using the hardcoded catalogue.';
  const file = `// Generated by scripts/sync-site.ts. Do not edit by hand.
${source}
import type { Product } from '../types';

export const GENERATED_PRODUCTS: Array<Partial<Product> & { slug: string }> = ${JSON.stringify(products, null, 2)};
`;
  fs.writeFileSync(outputFile, file, 'utf8');
}

async function main(): Promise<void> {
  try {
    const apiProducts = await fetchProducts();
    const products = mapProducts(apiProducts);
    writeGenerated(products);
    console.log(
      products.length
        ? `Synced ${products.length} products from the public site API.`
        : 'Public site API returned no products; using the hardcoded catalogue.'
    );
  } catch (error) {
    writeGenerated([]);
    console.warn(
      `Could not read the public site API (${(error as Error).message}); using the hardcoded catalogue.`
    );
  }
}

main();
