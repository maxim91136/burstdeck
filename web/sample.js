// Sample state for the design preview (open the panel with #preview). Every number here is made up for
// layout only, and the page says so in a banner. The real panel never shows this data.
const iso = (now, minutes) => new Date(now.getTime() + minutes * 60_000).toISOString();
const S = { sample: true };
const commit = "4f1c2a9e8b7d6c5f4e3d2c1b0a9f8e7d6c5b4a39";

const NAMES = {
  de: { render: "Bilder rendern (480 Bilder)", search: "Primzahl-Suche", data: "Messreihe auswerten" },
  en: { render: "Render 480 frames", search: "Prime number search", data: "Analyse a measurement series" },
};

export function SAMPLE(now, lang = "en") {
  const n = NAMES[lang] || NAMES.en;
  const quote = (cores, maxMicro, perCore) => ({ cores, maxMicro, perCoreHourMicro: perCore, asOf: iso(now, -1), excludes: ["data transfer out of AWS", "S3 storage of results after the run", "taxes"] });
  return {
    now: now.toISOString(),
    configured: !location.hash.includes("setup"),
    region: "eu-north-1",
    spend: { usd: "4.82", at: iso(now, -95) },
    recipes: [
      { ...S, id: "measurements", name: n.data, type: "c7a.8xlarge", market: "on-demand", hours: 4, commit },
      { ...S, id: "prime-search", name: n.search, type: "c7a.metal-48xl", market: "spot", hours: 12, commit },
      { ...S, id: "render-frames", name: n.render, type: "c7g.16xlarge", market: "spot", hours: 3, commit },
    ],
    runs: [
      {
        ...S, id: "smpl0001aaaa", recipeId: "measurements", recipeName: n.data, type: "c7a.8xlarge", market: "on-demand", hours: 4, diskGiB: 100,
        repo: "https://github.com/example/measurements", commit, state: "requested", requestedAt: iso(now, -2), quotedAt: iso(now, -1), maxCents: 804, terms: "sample",
        capacity: { quota: 192 }, quote: quote(32, 8_040_000, 61_400),
      },
      {
        ...S, id: "smpl0002bbbb", recipeName: n.search, type: "c7a.metal-48xl", market: "spot", hours: 12, diskGiB: 200,
        commit, state: "running", launchedAt: iso(now, -260), deadlineAt: iso(now, 460), maxCents: 3172, spentCentsUpTo: 1146,
        instanceId: "i-0sample000000001", progress: lang === "de" ? "8.412 von 21.600 Teilaufgaben gelöst" : "8,412 of 21,600 subproblems solved", reportedAt: iso(now, -3), quote: quote(192, 31_720_000, 13_200),
      },
      {
        ...S, id: "smpl0003cccc", recipeName: n.render, type: "c7g.16xlarge", market: "spot", hours: 3, diskGiB: 64,
        commit, state: "starting", launchedAt: iso(now, -2), deadlineAt: iso(now, 178), maxCents: 312, spentCentsUpTo: 4,
        instanceId: "i-0sample000000002", quote: quote(64, 3_120_000, 15_100),
      },
      { ...S, id: "smpl0004dddd", recipeName: n.data, type: "c7a.8xlarge", market: "on-demand", hours: 4, commit, state: "done", requestedAt: iso(now, -1500), endedAt: iso(now, -1320), spentCentsUpTo: 615 },
      { ...S, id: "smpl0005eeee", recipeName: n.render, type: "c7g.16xlarge", market: "spot", hours: 3, commit, state: "interrupted", requestedAt: iso(now, -3000), endedAt: iso(now, -2890), spentCentsUpTo: 71 },
      { ...S, id: "smpl0006ffff", recipeName: n.search, type: "c7a.metal-48xl", market: "spot", hours: 12, commit, state: "launch_failed", requestedAt: iso(now, -4400), endedAt: iso(now, -4399), error: lang === "de" ? "Dein vCPU-Kontingent bei AWS ist für diesen Server zu klein." : "Your AWS vCPU quota is too small for this server." },
    ],
    board: {
      at: iso(now, -40),
      ranked: [
        ["c7a.metal-48xl", 52_100], ["c7g.metal", 54_400], ["c7g.16xlarge", 54_400], ["c7g.8xlarge", 54_400],
        ["c7a.48xlarge", 57_300], ["c7a.16xlarge", 61_400], ["c7a.8xlarge", 61_400], ["m7g.16xlarge", 68_000],
      ].map(([type, perCoreHourMicro]) => ({ type, perCoreHourMicro })),
    },
  };
}
