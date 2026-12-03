import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import {
  buildCompleteSeo,
  classifyProductImage,
  generateSitemapXml,
  generateRobotsTxt,
  getAuthoritativeOrigin,
  isRealProductImage,
  isValidPreferredCanonical,
  renderSeoHtmlDocument,
} from "../services/seoService.js";
import { assertUniqueSlug } from "../services/storageService.js";
import seoRouter from "../routes/seo.js";
import seoPageHandler from "../../trinex_fe/api/seo-page.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BASE = "https://trinexsystems.in";
const TEMPLATE = `<!doctype html><html><head><title>Base</title><meta name="description" content="" /><meta name="keywords" content="" /><link rel="canonical" href="https://trinexsystems.in/" /><meta property="og:type" content="website" /><meta property="og:url" content="https://trinexsystems.in/" /><meta property="og:title" content="" /><meta property="og:description" content="" /><meta property="og:image" content="" /><meta name="twitter:title" content="" /><meta name="twitter:description" content="" /><meta name="twitter:image" content="" /><script type="application/ld+json">{}</script></head><body><div id="root"></div></body></html>`;

// 1. Strict canonical URL validation & getAuthoritativeOrigin()
assert.equal(isValidPreferredCanonical(`${BASE}/products/test-part`, "/products/test-part"), true);
assert.equal(isValidPreferredCanonical("https://www.trinexsystems.in/products/test-part", "/products/test-part"), false);
assert.equal(isValidPreferredCanonical("http://trinexsystems.in/products/test-part", "/products/test-part"), false);
assert.equal(isValidPreferredCanonical(`${BASE}/products/wrong-path`, "/products/test-part"), false);
assert.equal(isValidPreferredCanonical(`${BASE}/products/test-part?utm_source=x`, "/products/test-part"), false);
assert.equal(isValidPreferredCanonical("https://trinexsystems.in.evil.com/products/test-part", "/products/test-part"), false);

const origBaseUrl = process.env.BASE_URL;
process.env.BASE_URL = "http://localhost:5000";
assert.equal(getAuthoritativeOrigin(), BASE, "Invalid BASE_URL must not override authoritative origin");
process.env.BASE_URL = "https://trinexsystems.com";
assert.equal(getAuthoritativeOrigin(), BASE, ".com BASE_URL must not override authoritative origin");
if (origBaseUrl !== undefined) process.env.BASE_URL = origBaseUrl;
else delete process.env.BASE_URL;

// 2. Canonical & JSON-LD offers.url synchronization + OutOfStock for zero stock
const seoCom = buildCompleteSeo({
  partNumber: "S2-36-0.125-36.5 KOHM +/- 1%",
  category: "RESISTOR",
  description: "Ultra-tight tolerance metal film resistor 36.5kOhm +/-1% 0.125W",
  canonicalUrl: "https://trinexsystems.com/products/wrong-slug?utm_source=test",
  compliance: "MIL-STD-883",
  stock: 100,
  image: "https://res.cloudinary.com/demo/image/upload/v1/s2-36-resistor.jpg",
});
assert.equal(seoCom.canonicalUrl, `${BASE}/products/s2-36-0125-365-kohm-1-resistor`);
assert.equal(seoCom.structuredData.offers.url, seoCom.canonicalUrl);
assert.equal(seoCom.structuredData.offers.availability, "https://schema.org/InStock");
assert.equal(seoCom.seoHealth.checks.hasImage, true);

const zeroStockSeo = buildCompleteSeo({
  partNumber: "ZERO-1",
  category: "RESISTOR",
  description: "Zero stock verified resistor",
  stock: 0,
});
assert.equal(zeroStockSeo.structuredData.offers.availability, "https://schema.org/OutOfStock");

// 3. Image classification & no fabricated product data
assert.equal(classifyProductImage(""), "missing");
assert.equal(classifyProductImage("/assets/hero-bg.jpg"), "hero");
assert.equal(classifyProductImage("/assets/products/resistors.jpg"), "generic_category");
assert.equal(classifyProductImage("https://res.cloudinary.com/demo/image/upload/part.jpg"), "product_photo");
assert.equal(isRealProductImage("/assets/products/resistors.jpg"), false);
assert.equal(isRealProductImage("/assets/hero-bg.jpg"), false);

const minimalProduct = {
  partNumber: "MIN-PART-1",
  category: "CAPACITOR",
  slug: "min-part-1-capacitor",
  description: "Film capacitor 100V",
  image: "/assets/products/capacitors.jpg", // generic category image must NOT count as actual product photo
};
const minSeo = buildCompleteSeo(minimalProduct);
assert.equal(minSeo.seoHealth.checks.hasImage, false, "Generic category image must fail hasImage check");
assert.equal(minSeo.structuredData.image, undefined, "Do not emit generic category image in Product JSON-LD");
assert.equal(minSeo.structuredData.brand, undefined, "Do not fabricate brand");
assert.equal(minSeo.structuredData.manufacturer, undefined, "Do not fabricate manufacturer");
assert.equal(minSeo.structuredData.offers, undefined, "Do not fabricate offers when stock/price absent");

const minHtml = renderSeoHtmlDocument({
  templateHtml: TEMPLATE,
  routeType: "product",
  product: minimalProduct,
  products: [minimalProduct],
  categories: [],
  baseUrl: BASE,
});
assert.ok(!minHtml.includes("MIL-STD / ISO 9001"), "Must not fabricate compliance");
assert.ok(!minHtml.includes("Ready Stock (Delhi)"), "Must not fabricate warehouse location");
assert.ok(!minHtml.includes("4-7 Days Delivery"), "Must not fabricate delivery timeline");
assert.ok(!minHtml.includes("<img "), "Must not render generic category image as product <img>");

// 4. Sitemap & Robots.txt
const sampleCategories = [
  { id: "resistors", name: "RESISTORS", isHidden: false, updatedAt: "2026-10-30T00:00:00Z" },
  { id: "hidden-cat", name: "HIDDEN", isHidden: true },
  { id: "demo", name: "DEMO", isHidden: false },
];
const sampleProducts = [
  {
    id: "prod-1",
    partNumber: "S2-36-0.125-36.5 KOHM +/- 1%",
    category: "RESISTOR",
    categoryKey: "resistors",
    slug: "s2-36-0125-365-kohm-1-resistor",
    previousSlugs: ["old-s2-36-resistor"],
    description: "Ultra-tight tolerance resistor 36.5kOhm +/-1% 0.125W",
    robots: "index, follow",
    isHidden: false,
    updatedAt: "2099-01-01T00:00:00Z",
  },
  { id: "prod-2", partNumber: "HIDDEN-1", category: "RESISTOR", categoryKey: "resistors", slug: "hidden-1", isHidden: true },
  { id: "prod-3", partNumber: "NOINDEX-1", category: "RESISTOR", categoryKey: "resistors", slug: "noindex-1", robots: "noindex, follow", isHidden: false },
];
const xml = generateSitemapXml({ products: sampleProducts, categories: sampleCategories, baseUrl: BASE });
assert.ok(xml.includes(`<loc>${BASE}/</loc>`));
assert.ok(xml.includes(`<loc>${BASE}/products</loc>`));
assert.ok(xml.includes(`<loc>${BASE}/products/s2-36-0125-365-kohm-1-resistor</loc>`));
assert.ok(!xml.includes("hidden-1"));
assert.ok(!xml.includes("noindex-1"));
assert.ok(!xml.includes("old-s2-36-resistor"));
assert.ok(!xml.includes("2099-01-01"));

const robots = generateRobotsTxt(BASE);
assert.ok(robots.includes("Allow: /api/products"));
assert.ok(robots.includes("Disallow: /admin"));
assert.ok(robots.includes(`Sitemap: ${BASE}/sitemap.xml`));

// 5. Slug collision & Express HTTP integration tests (with isolated temporary data files)
const dataDir = path.join(__dirname, "..", "data");
const prodsFile = path.join(dataDir, "products.json");
const catsFile = path.join(dataDir, "categories.json");
await fs.mkdir(dataDir, { recursive: true });
let prevProdsRaw = null;
let prevCatsRaw = null;
try { prevProdsRaw = await fs.readFile(prodsFile, "utf-8"); } catch {}
try { prevCatsRaw = await fs.readFile(catsFile, "utf-8"); } catch {}

try {
  await fs.writeFile(catsFile, JSON.stringify(sampleCategories), "utf-8");
  await fs.writeFile(prodsFile, JSON.stringify(sampleProducts), "utf-8");

  await assert.rejects(() => assertUniqueSlug("s2-36-0125-365-kohm-1-resistor", "other-id"), (e) => e.statusCode === 409);
  await assert.rejects(() => assertUniqueSlug("old-s2-36-resistor", "other-id"), (e) => e.statusCode === 409);
  assert.equal(await assertUniqueSlug("s2-36-0125-365-kohm-1-resistor", "prod-1"), "s2-36-0125-365-kohm-1-resistor");

  // Live HTTP integration test against Express seoRouter
  const app = express();
  app.use("/api/seo", seoRouter);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const localBase = `http://127.0.0.1:${port}/api/seo`;

  try {
    // 5A. Published product -> 200 with self-canonical
    const r200 = await fetch(`${localBase}/render?route=product&slug=s2-36-0125-365-kohm-1-resistor`);
    assert.equal(r200.status, 200);
    const html200 = await r200.text();
    assert.ok(html200.includes(`<link rel="canonical" href="${BASE}/products/s2-36-0125-365-kohm-1-resistor" />`));

    // 5B. Previous slug -> 301 to current canonical slug
    const r301Slug = await fetch(`${localBase}/render?route=product&slug=old-s2-36-resistor`, { redirect: "manual" });
    assert.equal(r301Slug.status, 301);
    assert.equal(r301Slug.headers.get("location"), `${BASE}/products/s2-36-0125-365-kohm-1-resistor`);

    // 5C. /products/ trailing slash -> 301 preserving query params
    const r301Slash = await fetch(`${localBase}/render?route=products&trailingSlash=1&category=resistors`, { redirect: "manual" });
    assert.equal(r301Slash.status, 301);
    assert.equal(r301Slash.headers.get("location"), `${BASE}/products?category=resistors`);

    // 5D. Missing & hidden products -> 404
    const r404Missing = await fetch(`${localBase}/render?route=product&slug=nonexistent-sku-999`);
    assert.equal(r404Missing.status, 404);
    const r404Hidden = await fetch(`${localBase}/render?route=product&slug=hidden-1`);
    assert.equal(r404Hidden.status, 404);

    // 5E. Sitemap & robots HTTP endpoints
    const rXml = await fetch(`${localBase}/sitemap.xml`);
    assert.equal(rXml.status, 200);
    assert.ok(rXml.headers.get("content-type").includes("application/xml"));
    const rTxt = await fetch(`${localBase}/robots.txt`);
    assert.equal(rTxt.status, 200);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
} finally {
  if (prevProdsRaw !== null) await fs.writeFile(prodsFile, prevProdsRaw, "utf-8");
  else await fs.rm(prodsFile, { force: true });
  if (prevCatsRaw !== null) await fs.writeFile(catsFile, prevCatsRaw, "utf-8");
  else await fs.rm(catsFile, { force: true });
}

// 6. Vercel seo-page.js handler tests (503 on API failure, 404 on missing, 301 on /products/)
function createMockRes() {
  return {
    statusCode: 200,
    headers: {},
    body: "",
    redirectUrl: null,
    status(c) { this.statusCode = c; return this; },
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; return this; },
    send(b) { this.body = b; return this; },
    redirect(code, url) { this.statusCode = code; this.redirectUrl = url; return this; },
  };
}
const resSlash = createMockRes();
await seoPageHandler({ url: "/products/?category=resistors", query: { route: "products", category: "resistors" } }, resSlash);
assert.equal(resSlash.statusCode, 301);
assert.equal(resSlash.redirectUrl, `${BASE}/products?category=resistors`);

const origFetch = globalThis.fetch;
try {
  globalThis.fetch = async () => { throw new Error("Simulated backend down"); };
  const res503List = createMockRes();
  await seoPageHandler({ url: "/products", query: { route: "products" } }, res503List);
  assert.equal(res503List.statusCode, 503);
  assert.ok(res503List.body.includes("noindex, follow"));

  const res503Prod = createMockRes();
  await seoPageHandler({ url: "/products/some-part", query: { route: "product", slug: "some-part" } }, res503Prod);
  assert.equal(res503Prod.statusCode, 503);

  globalThis.fetch = async () => ({ ok: false, status: 404, json: async () => ({ success: false }) });
  const res404 = createMockRes();
  await seoPageHandler({ url: "/products/does-not-exist", query: { route: "product", slug: "does-not-exist" } }, res404);
  assert.equal(res404.statusCode, 404);
} finally {
  globalThis.fetch = origFetch;
}

console.log("ALL SEO SUITE TESTS PASSED (6/6 groups + HTTP integration)");
