import dotenv from "dotenv";
import mongoose from "mongoose";
import { Product } from "../models/Product.js";
import {
  buildCompleteSeo,
  classifyProductImage,
  isValidPreferredCanonical,
  PREFERRED_ORIGIN,
  slugify,
} from "../services/seoService.js";

dotenv.config();

const MONGO_URI = (process.env.MONGO_URI || "").trim();
const FIX_CANONICALS = process.argv.includes("--fix-canonicals");
const FIX_DUPLICATES = process.argv.includes("--fix-duplicates");

async function runAudit() {
  if (!MONGO_URI) {
    console.error("[Audit Error]: MONGO_URI is not configured in environment variables. Aborting (no silent localhost fallback).");
    process.exit(1);
  }

  await mongoose.connect(MONGO_URI, { serverSelectionTimeoutMS: 8000 });
  const products = await Product.find({}).sort({ createdAt: 1 }).lean();

  const slugMap = new Map();
  const prevSlugCollisions = [];
  const descCounts = new Map();
  const thinProducts = [];
  const invalidOriginCanonicals = [];
  const wrongPathCanonicals = [];
  const missingImages = [];
  const genericCategoryImages = [];
  const suspectedDefaultCompliance = [];
  const suspectedDefaultLocation = [];
  const suspectedDefaultDelivery = [];

  for (const p of products) {
    const slug = slugify(p.slug || `${p.partNumber}-${p.category}`);
    const expectedPath = `/products/${slug}`;
    const desc = String(p.description || "").trim();

    if (!slugMap.has(slug)) slugMap.set(slug, []);
    slugMap.get(slug).push(p);

    descCounts.set(desc, (descCounts.get(desc) || 0) + 1);

    if (desc.length < 60) {
      thinProducts.push({
        partNumber: p.partNumber,
        slug,
        descLength: desc.length,
        description: desc,
      });
    }

    const rawCanonical = String(p.canonicalUrl || "").trim();
    if (!isValidPreferredCanonical(rawCanonical, expectedPath)) {
      let parsedOrigin = "(invalid-url)";
      try {
        parsedOrigin = new URL(rawCanonical).origin;
      } catch {
        // unparseable
      }
      if (parsedOrigin !== PREFERRED_ORIGIN) {
        invalidOriginCanonicals.push({
          _id: p._id,
          partNumber: p.partNumber,
          slug,
          canonicalUrl: rawCanonical || "(missing)",
        });
      } else {
        wrongPathCanonicals.push({
          _id: p._id,
          partNumber: p.partNumber,
          slug,
          canonicalUrl: rawCanonical,
          expectedCanonical: `${PREFERRED_ORIGIN}${expectedPath}`,
        });
      }
    }

    const imgType = classifyProductImage(p.image);
    if (imgType === "missing" || imgType === "hero" || imgType === "placeholder") {
      missingImages.push({ partNumber: p.partNumber, slug, image: p.image || "(missing)", imgType });
    } else if (imgType === "generic_category") {
      genericCategoryImages.push({ partNumber: p.partNumber, slug, image: p.image });
    }

    if (p.compliance === "MIL-STD-883 / ISO 9001") {
      suspectedDefaultCompliance.push(p.partNumber);
    }
    if (p.location === "Ready Stock (Delhi)") {
      suspectedDefaultLocation.push(p.partNumber);
    }
    if (p.delivery === "Immediate Dispatch") {
      suspectedDefaultDelivery.push(p.partNumber);
    }
  }

  const duplicateSlugs = [...slugMap.entries()].filter(([, list]) => list.length > 1);
  for (const p of products) {
    const slug = slugify(p.slug || `${p.partNumber}-${p.category}`);
    const prev = Array.isArray(p.previousSlugs) ? p.previousSlugs : [];
    if (prev.includes(slug)) {
      prevSlugCollisions.push({ partNumber: p.partNumber, slug });
    }
  }
  const duplicateDescs = [...descCounts.entries()].filter(([d, c]) => d && c > 1);

  console.log("=== TRINEX MONGODB PRODUCT SEO AUDIT (READ-ONLY DRY-RUN) ===");
  console.log(`Total products: ${products.length}`);
  console.log("\n[Confirmed Technical Errors]");
  console.log(`- Duplicate slugs: ${duplicateSlugs.length}`);
  console.log(`- Self-colliding previousSlugs: ${prevSlugCollisions.length}`);
  console.log(`- Invalid-origin canonicals (not ${PREFERRED_ORIGIN}): ${invalidOriginCanonicals.length}`);
  console.log(`- Wrong-path/query canonicals: ${wrongPathCanonicals.length}`);
  console.log(`- Missing/hero/placeholder images: ${missingImages.length}`);

  console.log("\n[Suspected Generic Defaults / Content Review Needed]");
  console.log(`- Generic category images (not product-specific photos): ${genericCategoryImages.length}`);
  console.log(`- Duplicate descriptions: ${duplicateDescs.length}`);
  console.log(`- Thin descriptions (<60 chars): ${thinProducts.length}`);
  console.log(`- Legacy default compliance ('MIL-STD-883 / ISO 9001'): ${suspectedDefaultCompliance.length}`);
  console.log(`- Legacy default location ('Ready Stock (Delhi)'): ${suspectedDefaultLocation.length}`);
  console.log(`- Legacy default delivery ('Immediate Dispatch'): ${suspectedDefaultDelivery.length}`);

  if (FIX_DUPLICATES && duplicateSlugs.length > 0) {
    console.log("\n[--fix-duplicates] Safely disambiguating duplicate slugs (keeping oldest unchanged)...");
    const usedSlugs = new Set(slugMap.keys());
    let fixedDupes = 0;
    for (const [baseSlug, list] of duplicateSlugs) {
      for (let i = 1; i < list.length; i++) {
        const doc = list[i];
        let suffix = i + 1;
        let candidate = `${baseSlug}-${suffix}`;
        while (usedSlugs.has(candidate)) {
          suffix++;
          candidate = `${baseSlug}-${suffix}`;
        }
        usedSlugs.add(candidate);
        const seo = buildCompleteSeo({ ...doc, slug: candidate, canonicalUrl: "" });
        await Product.updateOne(
          { _id: doc._id },
          {
            $set: {
              slug: seo.slug,
              canonicalUrl: seo.canonicalUrl,
              structuredData: seo.structuredData,
            },
          }
        );
        fixedDupes++;
      }
    }
    console.log(`[--fix-duplicates] Disambiguated ${fixedDupes} duplicate product slugs.`);
  }

  if (FIX_CANONICALS && (invalidOriginCanonicals.length > 0 || wrongPathCanonicals.length > 0)) {
    console.log(`\n[--fix-canonicals] Normalizing canonicalUrl & structuredData.offers.url to ${PREFERRED_ORIGIN}/products/<slug>...`);
    let updated = 0;
    for (const p of products) {
      const seo = buildCompleteSeo(p);
      const currentOfferUrl = p.structuredData?.offers?.url;
      if (p.canonicalUrl !== seo.canonicalUrl || (seo.structuredData.offers && currentOfferUrl !== seo.canonicalUrl)) {
        await Product.updateOne(
          { _id: p._id },
          {
            $set: {
              canonicalUrl: seo.canonicalUrl,
              structuredData: seo.structuredData,
            },
          }
        );
        updated++;
      }
    }
    console.log(`[--fix-canonicals] Updated ${updated} product records.`);
  } else if (!FIX_CANONICALS && (invalidOriginCanonicals.length > 0 || wrongPathCanonicals.length > 0)) {
    console.log("\nDry-run complete (no DB writes). Back up MongoDB first, then run `node scripts/auditAndFixSeo.js --fix-canonicals` to normalize canonicals.");
  }

  await mongoose.disconnect();
}

runAudit().catch((err) => {
  console.error("[Audit Error]:", err.message);
  process.exit(1);
});
