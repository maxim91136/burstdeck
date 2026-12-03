// Live prices from AWS. Every price carries the time we read it (`at`). Nothing is guessed: if AWS does
// not return a price, the result is null and the panel refuses to quote (and therefore to start).
import { priceProducts, spotPrices } from "./aws.js";

function hourlyDimensions(product, unit) {
  const out = [];
  for (const term of Object.values(product.terms?.OnDemand || {})) {
    for (const dim of Object.values(term.priceDimensions || {})) {
      if (dim.unit === unit && dim.pricePerUnit?.USD !== undefined) out.push(dim.pricePerUnit.USD);
    }
  }
  return out;
}
// The highest price wins: a quote must never be below the bill.
const maxPrice = (list) => list.filter((p) => /^\d+(\.\d+)?$/.test(p) && Number(p) > 0).sort((a, b) => Number(b) - Number(a))[0] ?? null;

export async function onDemandHourly(ctx, creds, region, type) {
  const products = await priceProducts(ctx, creds, "AmazonEC2", {
    instanceType: type, regionCode: region, operatingSystem: "Linux", tenancy: "Shared",
    preInstalledSw: "NA", capacitystatus: "Used", licenseModel: "No License required",
  });
  const usd = maxPrice(products.flatMap((p) => hourlyDimensions(p, "Hrs")));
  return usd && { usdPerHour: usd, at: ctx.now().toISOString(), source: "AWS Price List API" };
}

/** On-demand price of one type in every region at once (one Price List call). Result: { at, byRegion: { region: { usdPerHour, at } } }. */
export async function onDemandByRegion(ctx, creds, type) {
  const products = await priceProducts(ctx, creds, "AmazonEC2", {
    instanceType: type, operatingSystem: "Linux", tenancy: "Shared",
    preInstalledSw: "NA", capacitystatus: "Used", licenseModel: "No License required",
  });
  return byRegion(ctx, products, "Hrs", "usdPerHour");
}

/** gp3 disk price in every region at once. */
export async function diskByRegion(ctx, creds) {
  const products = await priceProducts(ctx, creds, "AmazonEC2", { productFamily: "Storage", volumeApiName: "gp3" });
  return byRegion(ctx, products, "GB-Mo", "usdPerGiBMonth");
}

function byRegion(ctx, products, unit, field) {
  const at = ctx.now().toISOString();
  const groups = {};
  for (const p of products) {
    const r = p.product?.attributes?.regionCode;
    if (r) (groups[r] ||= []).push(...hourlyDimensions(p, unit));
  }
  const out = {};
  for (const [r, list] of Object.entries(groups)) {
    const usd = maxPrice(list);
    if (usd) out[r] = { [field]: usd, at, source: "AWS Price List API" };
  }
  return { at, byRegion: out };
}

export async function diskPerGiBMonth(ctx, creds, region) {
  const products = await priceProducts(ctx, creds, "AmazonEC2", { productFamily: "Storage", volumeApiName: "gp3", regionCode: region });
  const usd = maxPrice(products.flatMap((p) => hourlyDimensions(p, "GB-Mo")));
  return usd && { usdPerGiBMonth: usd, at: ctx.now().toISOString(), source: "AWS Price List API" };
}

export async function publicIpv4Hourly(ctx, creds, region) {
  const products = await priceProducts(ctx, creds, "AmazonVPC", { regionCode: region }, 10);
  const inUse = products.filter((p) => /PublicIPv4:InUseAddress$/.test(p.product?.attributes?.usagetype || ""));
  const usd = maxPrice(inUse.flatMap((p) => hourlyDimensions(p, "Hrs")));
  return usd && { usdPerHour: usd, at: ctx.now().toISOString(), source: "AWS Price List API" };
}

/** Highest current Spot price over all zones: used as the quote and as the Spot max price, so the bill cannot exceed it. */
export async function spotHourly(ctx, creds, region, type) {
  const zones = await spotPrices(ctx, creds, region, type);
  const usd = maxPrice(zones.map((z) => z.usdPerHour));
  return usd && { usdPerHour: usd, at: ctx.now().toISOString(), zones: zones.length, source: "EC2 Spot price history" };
}
