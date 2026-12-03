import { TYPES } from "./catalog.generated.js";
// Sample state for the design preview (open the panel with #preview). Every number here is made up for
// layout only, and the page says so in a banner. The real panel never shows this data.
const iso = (now, minutes) => new Date(now.getTime() + minutes * 60_000).toISOString();
const S = { sample: true };
const commit = "4f1c2a9e8b7d6c5f4e3d2c1b0a9f8e7d6c5b4a39";

const NAMES = {
  de: { render: "Bilder rendern (480 Bilder)", search: "Primzahl-Suche", data: "Messreihe auswerten" },
  en: { render: "Render 480 frames", search: "Prime number search", data: "Analyse a measurement series" },
};

// Made-up prices per region for the sample ticket, cheapest first. One region is shown as out of quota.
const SAMPLE_OPTIONS = [
  ["us-east-2", 742], ["eu-north-1", 781], ["eu-central-1", 804], ["eu-west-1", 829], ["us-west-2", 845], ["us-east-1", 742, true],
];

export function SAMPLE(now, lang = "en", picked = null) {
  const blockedNote = lang === "de" ? "Kontingent in us-east-1 voll" : "Quota in us-east-1 is full";
  const options = SAMPLE_OPTIONS.filter(([, , b]) => !b).map(([region, maxCents]) => ({ region, maxCents }))
    .concat(SAMPLE_OPTIONS.filter(([, , b]) => b).map(([region, maxCents]) => ({ region, maxCents, blocked: blockedNote })));
  const chosen = options.find((o) => o.region === picked && !o.blocked) || options[0];
  const n = NAMES[lang] || NAMES.en;
  const quote = (cores, maxMicro, perCore) => ({ cores, maxMicro, perCoreHourMicro: perCore, asOf: iso(now, -1), excludes: ["data transfer out of AWS", "S3 storage of results after the run", "taxes"] });
  return {
    now: now.toISOString(),
    configured: !location.hash.includes("setup"),
    region: "eu-central-1",
    regions: ["eu-central-1", "eu-west-1", "eu-north-1", "us-east-1", "us-east-2", "us-west-2"],
    spend: { usd: "4.82", at: iso(now, -95) },
    // Watched lab, read only (made-up numbers in the shape of the real status file).
    lab: {
      name: lang === "de" ? "Beweislage-Labor" : "Beweislage lab", source: "https://example.org/status.json", readAt: iso(now, 0), problem: null, stale: false,
      at: iso(now, -4), running: true, liveAt: iso(now, 0), liveProblem: null,
      runs: [{ experiment: "s5", type: "c7a.32xlarge", market: "spot", state: "running", since: iso(now, -137), minutes: 137, maxHours: 4, usdPerHour: 1.4682, costUsd: 3.35, doneAtStart: 506,
        progress: { solver: "cadical153 + drat-trim", ruledOut: 4210, unconfirmed: 0, split: 288, waiting: 1650, minutes: 135 }, event: null, endedOk: null, live: true },
        { experiment: "s4", type: "c7a.8xlarge", market: "spot", state: "pending", since: iso(now, -1), minutes: 1, maxHours: 2, usdPerHour: null, costUsd: null, progress: null, live: true, fresh: true }],
      recent: [
        { experiment: "s5", type: "c7a.metal-48xl", market: "spot", state: "beendet", since: iso(now, -400), minutes: 42, maxHours: 4, usdPerHour: 1.9567, costUsd: 1.36, progress: { ruledOut: 259, split: 246, waiting: 4880 }, event: "spot-reclaimed", endedOk: null },
        { experiment: "s4", type: "c7a.8xlarge", market: "spot", state: "beendet", since: iso(now, -900), minutes: 120, maxHours: 24, usdPerHour: 0.4344, costUsd: 0.87, progress: { ruledOut: 2324, split: 539, waiting: 9353 }, event: null, endedOk: true },
      ],
      credit: { usd: 174.12, issuedUsd: 180, at: iso(now, -300) }, quota: { spot: 192, onDemand: 32 },
    },
    recipes: [
      { ...S, id: "measurements", name: n.data, type: "c7a.8xlarge", market: "on-demand", hours: 4, commit },
      { ...S, id: "prime-search", name: n.search, type: "c7a.metal-48xl", market: "spot", hours: 12, commit },
      { ...S, id: "render-frames", name: n.render, type: "c7g.16xlarge", market: "spot", hours: 3, commit },
    ],
    runs: [
      {
        ...S, id: "smpl0001aaaa", recipeId: "measurements", recipeName: n.data, type: "c7a.8xlarge", market: "on-demand", hours: 4, diskGiB: 100,
        repo: "https://github.com/example/measurements", commit, state: "requested", requestedAt: iso(now, -2), quotedAt: iso(now, -1), maxCents: chosen.maxCents, terms: "sample",
        alt: { market: "spot", maxCents: Math.round(chosen.maxCents * 0.42) }, region: chosen.region, pinnedRegion: picked && chosen.region === picked ? picked : null, options, unpriced: [], regionCount: 6,
        dearer: [["eu-west-2", 861], ["ca-central-1", 866], ["eu-west-3", 872], ["ap-south-1", 880], ["ap-northeast-3", 905], ["ap-southeast-1", 911], ["ap-northeast-2", 915], ["ap-southeast-2", 932], ["ap-northeast-1", 948], ["us-west-1", 956], ["sa-east-1", 1188]].map(([region, fromCents]) => ({ region, fromCents })),
        capacity: { quota: 192 }, quote: quote(32, chosen.maxCents * 10_000, 61_400),
      },
      {
        ...S, id: "smpl0002bbbb", recipeName: n.search, type: "c7a.metal-48xl", market: "spot", hours: 12, diskGiB: 200,
        commit, state: "running", region: "eu-north-1", launchedAt: iso(now, -260), deadlineAt: iso(now, 460), maxCents: 3172, spentCentsUpTo: 1146,
        instanceId: "i-0sample000000001", progress: lang === "de" ? "8.412 von 21.600 Teilaufgaben gelöst" : "8,412 of 21,600 subproblems solved", reportedAt: iso(now, -3), quote: quote(192, 31_720_000, 13_200),
      },
      {
        ...S, id: "smpl0003cccc", recipeName: n.render, type: "c7g.16xlarge", market: "spot", hours: 3, diskGiB: 64,
        commit, state: "starting", region: "us-east-2", launchedAt: iso(now, -2), deadlineAt: iso(now, 178), maxCents: 312, spentCentsUpTo: 4,
        instanceId: "i-0sample000000002", quote: quote(64, 3_120_000, 15_100),
      },
      { ...S, id: "smpl0004dddd", recipeName: n.data, type: "c7a.8xlarge", market: "on-demand", hours: 4, commit, state: "done", requestedAt: iso(now, -1500), launchedAt: iso(now, -1498), endedAt: iso(now, -1320), spentCentsUpTo: 615 },
      { ...S, id: "smpl0005eeee", recipeName: n.render, type: "c7g.16xlarge", market: "spot", hours: 3, commit, state: "interrupted", requestedAt: iso(now, -3000), launchedAt: iso(now, -2998), endedAt: iso(now, -2890), spentCentsUpTo: 71 },
      { ...S, id: "smpl0006ffff", recipeName: n.search, type: "c7a.metal-48xl", market: "spot", hours: 12, commit, state: "launch_failed", requestedAt: iso(now, -4400), endedAt: iso(now, -4399), error: lang === "de" ? "Dein vCPU-Kontingent bei AWS ist für diesen Server zu klein." : "Your AWS vCPU quota is too small for this server." },
    ],
    board: {
      at: iso(now, -40),
      // Made-up per-core prices by family; one model is shown as cheaper in a region that is not allowed.
      ranked: TYPES.map(({ type, vcpu }) => {
        const fam = type.split(".")[0];
        const perCore = { c7g: 0.0387, c7a: 0.0521, m7g: 0.0434, m7a: 0.0598, r7a: 0.0745 }[fam];
        const usd = (perCore * vcpu).toFixed(4);
        return {
          type, usdPerHour: usd, perCoreHourMicro: Math.round(perCore * 1e6), region: fam.endsWith("g") ? "eu-north-1" : "us-east-2",
          ...(type === "c7a.8xlarge" ? { elsewhere: { region: "ca-central-1", usdPerHour: (perCore * vcpu * 0.93).toFixed(4) } } : {}),
        };
      }),
    },
  };
}
