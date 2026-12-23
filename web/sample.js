import { TYPES } from "./catalog.generated.js";
// Sample state for the design preview (open the panel with #preview). Every number here is made up for
// layout only, and the page says so in a banner. The real panel never shows this data.
const iso = (now, minutes) => new Date(now.getTime() + minutes * 60_000).toISOString();
const S = { sample: true };
const commit = "4f1c2a9e8b7d6c5f4e3d2c1b0a9f8e7d6c5b4a39";

const NAMES = {
  de: { render: "Bilder rendern (480 Bilder)", search: "Primzahl-Suche", data: "Messreihe auswerten", pi: "π schätzen" },
  en: { render: "Render 480 frames", search: "Prime number search", data: "Analyse a measurement series", pi: "Estimate π" },
};

// Made-up prices per region for the sample ticket (c7a.8xlarge, 4 h, 100 GB), cheapest first. They agree with the
// sample price board below: 32 cores x $0.0521 x 4 h = $6.67, plus disk and IPv4 = $6.74 in Ohio. One region is out of quota.
const SAMPLE_OPTIONS = [
  ["us-east-2", 674], ["eu-north-1", 709], ["eu-central-1", 731], ["eu-west-1", 753], ["us-west-2", 768], ["us-east-1", 674, true],
];
const PER_CORE_OHIO = 52_100; // micro-USD per core hour, the board's c7a price
/** Made-up normal price per core hour by family, US$. The demo prices its tickets from it too. */
export const PER_CORE = { c7g: 0.0387, c7a: 0.0521, m7g: 0.0434, m7a: 0.0598, r7a: 0.0745 };
export const SAMPLE_SPOT = 0.42;

export function SAMPLE(now, lang = "en", picked = null, market = "spot") {
  const SPOT = SAMPLE_SPOT; // sample Spot price as a share of the normal price
  const m = (cents) => (market === "spot" ? Math.round(cents * SPOT) : cents);
  const blockedNote = lang === "de" ? "Kontingent in us-east-1 voll" : "Quota in us-east-1 is full";
  const options = SAMPLE_OPTIONS.filter(([, , b]) => !b).map(([region, maxCents]) => ({ region, maxCents: m(maxCents) }))
    .concat(SAMPLE_OPTIONS.filter(([, , b]) => b).map(([region, maxCents]) => ({ region, maxCents: m(maxCents), blocked: blockedNote })));
  const base = (region) => SAMPLE_OPTIONS.find(([r]) => r === region)[1]; // the normal price
  const chosen = options.find((o) => o.region === picked && !o.blocked) || options[0];
  const n = NAMES[lang] || NAMES.en;
  const quote = (cores, maxMicro, perCore) => ({ cores, maxMicro, perCoreHourMicro: perCore, asOf: iso(now, -1), excludes: lang === "de" ? ["Daten, die AWS verlassen", "Speicher für die Ergebnisse nach dem Lauf", "Steuern"] : ["data transfer out of AWS", "storage of the results after the run", "taxes"] });
  return {
    now: now.toISOString(),
    configured: !/^#[a-z-]*setup/.test(location.hash) /* not the "setup=" of a job link */,
    region: "eu-central-1",
    regions: ["eu-central-1", "eu-west-1", "eu-north-1", "us-east-1", "us-east-2", "us-west-2"],
    // The whole account this month: at least what the runs and other servers below add up to (about $22.76).
    // The safe default: a budget from the stack, which the panel only shows (made-up amount).
    budget: { exists: true, limitUsd: "50", stop: true, here: "stack", panelManages: false, at: iso(now, -30) },
    spend: { usd: "26.18", creditsUsd: "26.18", at: iso(now, -95) }, // made-up: an account still on its starting credits
    // Other servers in the account, read only (made-up).
    others: {
      problem: null, at: iso(now, 0),
      servers: [
        { name: "lab s4", type: "c7a.32xlarge", market: "spot", state: "running", region: "eu-north-1", since: iso(now, -137), minutes: 137, usdPerHour: "1.4682", costUsd: 3.35 },
        { name: null, type: "t3.small", market: "on-demand", state: "running", region: "eu-north-1", since: iso(now, -2900), minutes: 2900, usdPerHour: "0.0216", costUsd: 1.04 },
      ],
    },
    recipes: [
      { ...S, id: "measurements", name: n.data, type: "c7a.8xlarge", market: "on-demand", hours: 4, commit },
      { ...S, id: "prime-search", name: n.search, type: "c7a.metal-48xl", market: "spot", hours: 12, commit },
      { ...S, id: "render-frames", name: n.render, type: "c7g.16xlarge", market: "spot", hours: 3, commit },
      { ...S, id: "estimate-pi", name: n.pi, type: "c7a.2xlarge", market: "spot", hours: 1, diskGiB: 16, commit },
    ],
    runs: [
      {
        ...S, id: "smpl0001aaaa", recipeId: "measurements", recipeName: n.data, type: "c7a.8xlarge", market, hours: 4, diskGiB: 100,
        repo: "https://github.com/example/measurements", commit, state: "requested", requestedAt: iso(now, -2), quotedAt: iso(now, -1), maxCents: chosen.maxCents, terms: "sample",
        alt: market === "spot" ? { market: "on-demand", maxCents: base(chosen.region) } : { market: "spot", maxCents: Math.round(chosen.maxCents * SPOT) }, region: chosen.region, pinnedRegion: picked && chosen.region === picked ? picked : null, options, unpriced: [], regionCount: 6,
        dearer: [],
        capacity: { quota: 192 }, quote: quote(32, chosen.maxCents * 10_000, Math.round(PER_CORE_OHIO * (base(chosen.region) / 674) * (market === "spot" ? SPOT : 1))),
      },
      {
        ...S, id: "smpl0002bbbb", recipeId: "prime-search", recipeName: n.search, type: "c7a.metal-48xl", market: "spot", hours: 12, diskGiB: 200,
        commit, state: "running", region: "eu-north-1", launchedAt: iso(now, -260), deadlineAt: iso(now, 460), maxCents: 3172, spentCentsUpTo: 1146,
        instanceId: "i-0sample000000001", progress: lang === "de" ? "8.412 von 21.600 Teilaufgaben gelöst" : "8,412 of 21,600 subproblems solved", reportedAt: iso(now, -3), quote: quote(192, 31_720_000, 13_200),
      },
      {
        ...S, id: "smpl0003cccc", recipeId: "render-frames", recipeName: n.render, type: "c7g.16xlarge", market: "spot", hours: 3, diskGiB: 64,
        commit, state: "starting", region: "us-east-2", launchedAt: iso(now, -2), deadlineAt: iso(now, 178), maxCents: 312, spentCentsUpTo: 4,
        instanceId: "i-0sample000000002", quote: quote(64, 3_120_000, 15_100),
      },
      { ...S, id: "smpl0004dddd", recipeName: n.data, type: "c7a.8xlarge", market: "on-demand", hours: 4, commit, state: "done", requestedAt: iso(now, -1500), launchedAt: iso(now, -1498), endedAt: iso(now, -1320), maxCents: 674, spentCentsUpTo: 500, region: "us-east-2", diskGiB: 100 },
      { ...S, id: "smpl0005eeee", recipeName: n.render, type: "c7g.16xlarge", market: "spot", hours: 3, commit, state: "interrupted", requestedAt: iso(now, -3000), launchedAt: iso(now, -2998), endedAt: iso(now, -2890), maxCents: 312, spentCentsUpTo: 187, region: "us-east-2", diskGiB: 64 },
      { ...S, id: "smpl0006ffff", recipeName: n.search, type: "c7a.metal-48xl", market: "spot", hours: 12, commit, state: "launch_failed", region: "eu-north-1", errorCode: "VcpuLimitExceeded", requestedAt: iso(now, -4400), endedAt: iso(now, -4399), error: lang === "de" ? "Dein vCPU-Kontingent bei AWS ist für diesen Server zu klein." : "Your AWS vCPU quota is too small for this server." },
    ],
    board: {
      at: iso(now, -40),
      // Made-up per-core prices by family; one model is shown as cheaper in a region that is not allowed.
      ranked: TYPES.map(({ type, vcpu }) => {
        const fam = type.split(".")[0];
        const perCore = PER_CORE[fam];
        const usd = (perCore * vcpu).toFixed(4);
        return {
          type, usdPerHour: usd, perCoreHourMicro: Math.round(perCore * 1e6), region: fam.endsWith("g") ? "eu-north-1" : "us-east-2",
          ...(type === "c7a.8xlarge" ? { elsewhere: { region: "ca-central-1", usdPerHour: (perCore * vcpu * 0.93).toFixed(4) } } : {}),
        };
      }),
    },
  };
}
