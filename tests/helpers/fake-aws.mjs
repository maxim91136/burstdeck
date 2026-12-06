import { gunzipSync } from "node:zlib";
// A fake AWS for the panel's tests. It speaks the same wire formats as AWS (query/XML, JSON, S3) and, most
// importantly, enforces the REAL policies from the generated CloudFormation template with tests/helpers/iam.mjs:
// a launch that the start role would not allow fails here too.
import { readFileSync } from "node:fs";
import { evaluate, evaluateRequest, resolve } from "./iam.mjs";
import { verifyToken } from "../../src/worker/oidc.js";

export const ACC = "123456789012";
export const REGION = "eu-north-1"; // home: the stack and the results bucket live here
export const REGIONS = ["eu-north-1", "eu-central-1", "us-east-1"]; // where servers may run
export const PANEL = "https://deck.example.com";
const VALUES = {
  "AWS::Partition": "aws", "AWS::Region": REGION, "AWS::AccountId": ACC, "AWS::StackName": "bd", Regions: REGIONS,
  "ServerRole.Arn": `arn:aws:iam::${ACC}:role/bd-server`,
  "ResultsBucket.Arn": "arn:aws:s3:::bd-results", "StartRole.Arn": `arn:aws:iam::${ACC}:role/bd-start`,
  PanelUrl: PANEL, PanelIdentityProvider: `arn:aws:iam::${ACC}:oidc-provider/deck.example.com`,
  BudgetDenyPolicy: `arn:aws:iam::${ACC}:policy/bd-budget-stop`,
  "BudgetActionRole.Arn": `arn:aws:iam::${ACC}:role/bd-budget-action`,
};
const tpl = JSON.parse(readFileSync(new URL("../../infra/burstdeck.json", import.meta.url), "utf8"));
const props = (id) => resolve(tpl.Resources[id].Properties, VALUES);
export const POLICIES = {
  start: props("StartRole").Policies.map((p) => p.PolicyDocument),
  control: props("ControlRole").Policies.map((p) => p.PolicyDocument),
  budgetStop: props("BudgetDenyPolicy").PolicyDocument,
  watch: props("WatchRole").Policies.map((p) => p.PolicyDocument),
  budget: props("BudgetAdminRole").Policies.map((p) => p.PolicyDocument),
};
/** A newer stack where the panel manages the budget (PanelManagesBudget = Yes), in a region without CloudFormation budgets. */
export const CONNECTION_PANEL_BUDGET = `${[
  `region=${REGION}`, `regions=${REGIONS.join(",")}`, `start=arn:aws:iam::${ACC}:role/bd-start`, `control=arn:aws:iam::${ACC}:role/bd-control`,
  "bucket=bd-results", `profile=arn:aws:iam::${ACC}:instance-profile/bd-server`, "budget=bd-monthly", "stack=bd",
].join(";")};budgetHere=skipped;budgetAdmin=arn:aws:iam::${ACC}:role/bd-budget-admin;budgetUsd=20;budgetEmail=me@example.com`;
export const CONNECTION = [
  `region=${REGION}`, `regions=${REGIONS.join(",")}`, `start=arn:aws:iam::${ACC}:role/bd-start`, `control=arn:aws:iam::${ACC}:role/bd-control`,
  "bucket=bd-results", `profile=arn:aws:iam::${ACC}:instance-profile/bd-server`, "budget=bd-monthly", "stack=bd",
].join(";");
const IMAGES = { "ami-0ubuntuamd64": "099720109477", "ami-0ubuntuarm64": "amazon" };

const xml = (body) => `<?xml version="1.0" encoding="UTF-8"?>\n${body}`;
const xmlErr = (status, code, message) => new Response(xml(`<Response><Errors><Error><Code>${code}</Code><Message>${message}</Message></Error></Errors><RequestID>x</RequestID></Response>`), { status });
const ok = (body) => new Response(xml(body), { status: 200 });
const jsonRes = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/x-amz-json-1.1" } });

export class FakeAws {
  constructor({ deck, clock }) {
    this.uploads = new Map();
    this.failPart = null;
    this.githubSeen = [];
    this.github = { owner: "you", name: "secret-sim", token: "github_pat_TESTTOKEN0123456789abcdefABCDEF", commit: "a".repeat(40), files: ["run.py", "requirements.txt"], tarball: new Uint8Array([31, 139, 8, 0, 1, 2, 3, 4]) };
    this.deck = deck; // to read the panel's public keys, like AWS fetches them from /.well-known
    this.clock = clock;
    this.sessions = new Map();
    this.instances = new Map();
    this.tokens = new Map(); // ClientToken -> instance id
    this.s3 = new Map();
    this.calls = [];
    this.budgetStopAttached = false;
    this.budget = { limit: "20.0", stop: true }; // null: no budget created
    this.scp = null; // e.g. "spot" to simulate an organization policy that blocks Spot
    this.spotRole = true;
    this.defaultVpc = true;
    this.noDefaultVpc = new Set(); // regions without a default VPC
    this.groups = new Map(); // security groups the panel created
    this.odByRegion = {}; // region -> { type: price }, overrides the defaults below
    this.quota = { "L-1216C47A": 32, "L-34B43A08": 32 };
    this.od = { "c7a.medium": "0.0614", "c7a.large": "0.1228", "c7a.8xlarge": "1.9648", "c7a.metal-48xl": "11.7888", "c7g.large": "0.0816" };
    this.spot = { "c7a.large": [["eu-north-1a", "0.0400"], ["eu-north-1b", "0.0452"], ["eu-north-1c", "0.0431"]] };
    this.gp3 = "0.0836";
    this.ipv4 = "0.005";
    this.fail = {}; // action -> {code, message, status}
    // Public Git repositories: path -> { head, branch, files }
    this.repos = { "/octo/stats": { head: "a".repeat(40), branch: "main", files: ["requirements.txt", "main.py", "README.md"] } };
    this.seq = 0;
    this.fetch = this.fetch.bind(this);
  }

  /** Moves time-dependent states on, as AWS would. */
  /** On-demand price: as configured for the home region, 10 % more elsewhere unless set in odByRegion. */
  odFor(region, type) {
    if (this.odByRegion[region]?.[type]) return this.odByRegion[region][type];
    const base = this.od[type];
    if (!base) return null;
    return region === REGION ? base : (Number(base) * 1.1).toFixed(4);
  }

  advance() {
    for (const i of this.instances.values()) {
      if (i.state === "pending") i.state = "running";
      else if (i.state === "shutting-down") i.state = "terminated";
    }
  }
  /** What the server would write to S3. */
  report(runId, phase, extra = {}) {
    this.s3.set(`bd-results/runs/${runId}/status.json`, JSON.stringify({ runId, phase, exitCode: null, detail: "", progress: "", updatedAt: Math.floor(this.clock.now().getTime() / 1000), ...extra }));
  }
  /** The server shutting itself down after its run. */
  selfShutdown(id) { const i = this.instances.get(id); if (i) i.state = "shutting-down"; }

  async fetch(url, init = {}) {
    const u = new URL(url);
    const body = typeof init.body === "string" ? init.body : "";
    const host = u.hostname;
    if (host === "github.com" || host === "raw.githubusercontent.com" || host === "git.example.org") return this.git(u, init);
    if (host === "api.github.com" || host === "codeload.github.com") return this.githubApi(u, init);
    if (host.startsWith("sts.")) return this.sts(new URLSearchParams(body));
    const session = this.session(init.headers || {});
    if (!session) return xmlErr(403, "InvalidClientTokenId", "The security token included in the request is invalid.");
    if (host.startsWith("ec2.")) return this.ec2(session, new URLSearchParams(body), host.split(".")[1]);
    if (host === "api.pricing.us-east-1.amazonaws.com") return this.pricing(session, JSON.parse(body));
    if (host.startsWith("servicequotas.")) return jsonRes({ Quota: { Value: this.quota[JSON.parse(body).QuotaCode] ?? 0 } });
    if (host.startsWith("ssm.")) return this.ssm(session, { ...JSON.parse(body), region: host.split(".")[1] });
    if (host === "ce.us-east-1.amazonaws.com") return this.allowed(session, "ce:GetCostAndUsage") ? jsonRes({ ResultsByTime: [{ Groups: [
        { Keys: ["Usage"], Metrics: { UnblendedCost: { Amount: "3.07", Unit: "USD" } } },
        { Keys: ["Tax"], Metrics: { UnblendedCost: { Amount: "0.10", Unit: "USD" } } },
        { Keys: ["Credit"], Metrics: { UnblendedCost: { Amount: "-3.17", Unit: "USD" } } },
      ], Estimated: true }] }) : jsonRes({ __type: "AccessDeniedException" }, 400);
    if (host.endsWith(".amazonaws.com") && host.includes(".s3.") && ["PUT", "POST", "DELETE"].includes(init.method)) {
      return this.s3Write(session, host.split(".s3.")[0], decodeURIComponent(u.pathname.slice(1)), u, init);
    }
    if (host.endsWith(".amazonaws.com") && host.includes(".s3.") && u.searchParams.get("list-type") === "2") {
      const bucket = host.split(".s3.")[0], prefix = u.searchParams.get("prefix") || "";
      this.calls.push("s3:LIST");
      if (!this.allowed(session, "s3:ListBucket", `arn:aws:s3:::${bucket}`, { "s3:prefix": prefix })) return xmlErr(403, "AccessDenied", "Access Denied");
      const items = [...this.s3.entries()].filter(([k]) => k.startsWith(`${bucket}/${prefix}`))
        .map(([k, v]) => `<Contents><Key>${k.slice(bucket.length + 1)}</Key><Size>${v.length}</Size></Contents>`).join("");
      return new Response(`<ListBucketResult>${items}</ListBucketResult>`, { status: 200 });
    }
    if (host.endsWith(".amazonaws.com") && host.includes(".s3.")) {
      const r = this.s3Get(session, host.split(".s3.")[0], decodeURIComponent(u.pathname.slice(1)));
      if (init.method !== "HEAD") return r;
      this.calls.push("s3:HEAD");
      const v = this.s3.get(`${host.split(".s3.")[0]}/${decodeURIComponent(u.pathname.slice(1))}`);
      return new Response(null, { status: r.status, headers: r.ok && v ? { "content-length": String(v.length) } : {} });
    }
    if (host === "iam.amazonaws.com") return this.iam(session, new URLSearchParams(body));
    if (host === "budgets.amazonaws.com") return this.budgets(session, JSON.parse(body), init.headers["x-amz-target"]);
    throw new Error(`fake AWS: unexpected host ${host}`);
  }

  session(headers) {
    const auth = headers.authorization || "";
    const m = auth.match(/Credential=([^/]+)\//);
    return m ? this.sessions.get(m[1]) : null;
  }
  allowed(session, action, resource = "*", context = {}) {
    return evaluate(this.policiesOf(session), { action, resource, context: { ...session.ctx, ...context } }) === "allowed";
  }
  policiesOf(session) {
    if (session.role === "start") return [...POLICIES.start, ...(this.budgetStopAttached ? [POLICIES.budgetStop] : [])];
    if (session.role === "watch") return POLICIES.watch;
    if (session.role === "budget") return POLICIES.budget;
    return POLICIES.control;
  }

  async sts(p) {
    this.calls.push("sts:AssumeRoleWithWebIdentity");
    const keys = (await this.deck.jwks()).keys;
    const claims = await verifyToken(p.get("WebIdentityToken"), keys, { issuer: PANEL, now: this.clock.now() });
    if (!claims) return xmlErr(400, "InvalidIdentityToken", "Couldn't verify the token.");
    const arn = p.get("RoleArn");
    const role = arn.endsWith("/bd-start") ? "start" : arn.endsWith("/bd-control") ? "control" : arn.endsWith("/bd-watch") && this.watchRole ? "watch" : arn.endsWith("/bd-budget-admin") ? "budget" : null;
    if (!role || claims.sub !== `burstdeck:${role}`) return xmlErr(403, "AccessDenied", "Not authorized to perform sts:AssumeRoleWithWebIdentity");
    const tags = claims["https://aws.amazon.com/tags"]?.principal_tags || {};
    if (role === "control" && Object.keys(tags).length) return xmlErr(403, "AccessDenied", "Not authorized to perform sts:TagSession");
    const id = `FAKE${String(++this.seq).padStart(16, "0")}`;
    const ctx = Object.fromEntries(Object.entries(tags).map(([k, v]) => [`aws:PrincipalTag/${k}`, v[0]]));
    this.sessions.set(id, { role, ctx });
    const exp = new Date(this.clock.now().getTime() + 900_000).toISOString();
    return ok(`<AssumeRoleWithWebIdentityResponse><AssumeRoleWithWebIdentityResult><Credentials><AccessKeyId>${id}</AccessKeyId><SecretAccessKey>s${id}</SecretAccessKey><SessionToken>t${id}</SessionToken><Expiration>${exp}</Expiration></Credentials></AssumeRoleWithWebIdentityResult></AssumeRoleWithWebIdentityResponse>`);
  }

  ec2(session, p, region) {
    const action = p.get("Action");
    this.calls.push(`ec2:${action}${p.get("DryRun") ? ":dry" : ""}${region === REGION ? "" : `@${region}`}`);
    if (this.fail[action]) { const f = this.fail[action]; return xmlErr(f.status || 400, f.code, f.message || ""); }
    const arn = (r) => `arn:aws:ec2:${region}:${ACC}:${r}`;
    const where = { "aws:RequestedRegion": region };
    const denied = () => xmlErr(403, "UnauthorizedOperation", "You are not authorized to perform this operation.");
    switch (action) {
      case "RunInstances": return this.runInstances(session, p, arn, region);
      case "DescribeInstances": {
        if (!this.allowed(session, "ec2:DescribeInstances", "*", where)) return denied();
        // Burstdeck asks for its own servers by tag; the watch role asks for every live server.
        const own = p.get("Filter.1.Name") === "tag:burstdeck:managed";
        const list = [...this.instances.values()].filter((i) => i.region === region && (own ? i.tags["burstdeck:managed"] === "true" : ["pending", "running", "stopping", "shutting-down"].includes(i.state)));
        return ok(`<DescribeInstancesResponse><reservationSet>${list.map((i) => `<item><instancesSet><item><instanceId>${i.id}</instanceId><instanceType>${i.type}</instanceType><launchTime>${i.launchTime}</launchTime><instanceState><name>${i.state}</name></instanceState>${i.spot ? "<instanceLifecycle>spot</instanceLifecycle>" : ""}${i.reason ? `<stateReason><message>${i.reason}</message></stateReason>` : ""}<tagSet>${Object.entries(i.tags).map(([k, v]) => `<item><key>${k}</key><value>${v}</value></item>`).join("")}</tagSet></item></instancesSet></item>`).join("")}</reservationSet></DescribeInstancesResponse>`);
      }
      case "TerminateInstances": {
        const i = this.instances.get(p.get("InstanceId.1"));
        if (!i) return xmlErr(400, "InvalidInstanceID.NotFound", "no such instance");
        if (i.region !== region) return xmlErr(400, "InvalidInstanceID.NotFound", "no such instance in this region");
        if (!this.allowed(session, "ec2:TerminateInstances", arn(`instance/${i.id}`), { ...where, ...Object.fromEntries(Object.entries(i.tags).map(([k, v]) => [`ec2:ResourceTag/${k}`, v])) }))
          return xmlErr(403, "UnauthorizedOperation", "You are not authorized to perform this operation.");
        if (i.state !== "terminated") i.state = "shutting-down";
        return ok(`<TerminateInstancesResponse><instancesSet><item><instanceId>${i.id}</instanceId></item></instancesSet></TerminateInstancesResponse>`);
      }
      case "DescribeSpotPriceHistory": {
        const now = this.clock.now().toISOString();
        const rows = region === REGION ? this.spot[p.get("InstanceType.1")] || [] : [];
        return ok(`<DescribeSpotPriceHistoryResponse><spotPriceHistorySet>${rows.map(([z, pr]) => `<item><availabilityZone>${z}</availabilityZone><spotPrice>${pr}</spotPrice><timestamp>${now}</timestamp></item>`).join("")}</spotPriceHistorySet></DescribeSpotPriceHistoryResponse>`);
      }
      case "DescribeVpcs": {
        const has = this.defaultVpc && !this.noDefaultVpc.has(region);
        return ok(`<DescribeVpcsResponse><vpcSet>${has ? `<item><vpcId>vpc-${region}</vpcId><isDefault>true</isDefault></item>` : ""}</vpcSet></DescribeVpcsResponse>`);
      }
      case "DescribeSecurityGroups": {
        if (!this.allowed(session, "ec2:DescribeSecurityGroups", "*", where)) return denied();
        const vpc = p.get("Filter.1.Value.1"); const name = p.get("Filter.2.Value.1");
        const found = [...this.groups.values()].filter((g) => g.region === region && g.vpc === vpc && g.tags["burstdeck:sg"] === name);
        return ok(`<DescribeSecurityGroupsResponse><securityGroupInfo>${found.map((g) => `<item><groupId>${g.id}</groupId></item>`).join("")}</securityGroupInfo></DescribeSecurityGroupsResponse>`);
      }
      case "CreateSecurityGroup": {
        const tags = {};
        for (let k = 1; p.get(`TagSpecification.1.Tag.${k}.Key`); k++) tags[p.get(`TagSpecification.1.Tag.${k}.Key`)] = p.get(`TagSpecification.1.Tag.${k}.Value`);
        const reqTags = Object.fromEntries(Object.entries(tags).map(([k, v]) => [`aws:RequestTag/${k}`, v]));
        const decision = evaluateRequest(this.policiesOf(session), { action: "ec2:CreateSecurityGroup", context: { ...session.ctx, ...where }, resources: [
          { arn: arn("security-group/*"), context: reqTags }, { arn: arn(`vpc/${p.get("VpcId")}`) },
        ] });
        const tagOk = this.allowed(session, "ec2:CreateTags", arn("security-group/*"), { ...where, "ec2:CreateAction": "CreateSecurityGroup" });
        if (!decision.allowed || !tagOk) return denied();
        const id = `sg-0${String(this.groups.size + 1).padStart(16, "0")}`;
        this.groups.set(id, { id, region, vpc: p.get("VpcId"), name: p.get("GroupName"), tags, inbound: [] });
        return ok(`<CreateSecurityGroupResponse><groupId>${id}</groupId></CreateSecurityGroupResponse>`);
      }
      default:
        throw new Error(`fake EC2: unexpected action ${action}`);
    }
  }

  runInstances(session, p, arn, region) {
    const tagsFor = (kind) => {
      for (let n = 1; p.get(`TagSpecification.${n}.ResourceType`); n++) {
        if (p.get(`TagSpecification.${n}.ResourceType`) !== kind) continue;
        const t = {};
        for (let k = 1; p.get(`TagSpecification.${n}.Tag.${k}.Key`); k++) t[p.get(`TagSpecification.${n}.Tag.${k}.Key`)] = p.get(`TagSpecification.${n}.Tag.${k}.Value`);
        return t;
      }
      return {};
    };
    const reqTags = (kind) => Object.fromEntries(Object.entries(tagsFor(kind)).map(([k, v]) => [`aws:RequestTag/${k}`, v]));
    const spot = p.get("InstanceMarketOptions.MarketType") === "spot";
    const image = p.get("ImageId");
    const group = this.groups.get(p.get("SecurityGroupId.1"));
    if (!group || group.region !== region) return xmlErr(400, "InvalidGroup.NotFound", `The security group '${p.get("SecurityGroupId.1")}' does not exist in ${region}`);
    const resources = [
      { arn: arn("instance/*"), context: { "ec2:InstanceType": p.get("InstanceType"), "ec2:MetadataHttpTokens": p.get("MetadataOptions.HttpTokens") || "optional", ...reqTags("instance") } },
      { arn: arn("volume/*"), context: { "ec2:VolumeSize": Number(p.get("BlockDeviceMapping.1.Ebs.VolumeSize") || 8), ...reqTags("volume") } },
      { arn: `arn:aws:ec2:${region}::image/${image}`, context: { "ec2:Owner": IMAGES[image] || "unknown-owner" } },
      { arn: arn("subnet/subnet-1") }, { arn: arn("network-interface/*") },
      { arn: arn(`security-group/${p.get("SecurityGroupId.1")}`), context: Object.fromEntries(Object.entries(group?.tags || {}).map(([k, v]) => [`ec2:ResourceTag/${k}`, v])) },
      ...(spot ? [{ arn: arn("spot-instances-request/*"), context: reqTags("spot-instances-request") }] : []),
    ];
    const decision = evaluateRequest(this.policiesOf(session), { action: "ec2:RunInstances", resources, context: { ...session.ctx, "aws:RequestedRegion": region } });
    const tagOk = ["instance", "volume", ...(spot ? ["spot-instances-request"] : [])].every((k) =>
      this.allowed(session, "ec2:CreateTags", arn(`${k}/*`), { "ec2:CreateAction": "RunInstances", "aws:RequestedRegion": region }));
    if (!decision.allowed || !tagOk) return xmlErr(403, "UnauthorizedOperation", "You are not authorized to perform this operation.");
    if (spot && this.scp === "spot") return xmlErr(403, "UnauthorizedOperation", "You are not authorized to perform this operation. User is not authorized with an explicit deny in a service control policy");
    if (spot && !this.spotRole) return xmlErr(403, "AuthFailure.ServiceLinkedRoleCreationNotPermitted", "The provided credentials do not have permission to create the service-linked role for EC2 Spot Instances.");
    if (p.get("DryRun") === "true") return xmlErr(412, "DryRunOperation", "Request would have succeeded, but DryRun flag is set.");
    if (p.get("InstanceInitiatedShutdownBehavior") !== "terminate") throw new Error("fake EC2: a Burstdeck server must terminate on shutdown");
    const token = p.get("ClientToken");
    if (token && this.tokens.has(token)) return ok(`<RunInstancesResponse><instancesSet><item><instanceId>${this.tokens.get(token)}</instanceId></item></instancesSet></RunInstancesResponse>`);
    const id = `i-${String(this.instances.size + 1).padStart(17, "0")}`;
    // Like cloud-init: user data that starts with the gzip header is unpacked first. EC2 checks the 16 KB.
    const raw = Uint8Array.from(atob(p.get("UserData")), (c) => c.charCodeAt(0));
    if (raw.length > 16 * 1024) return xmlErr(400, "InvalidParameterValue", "User data is limited to 16384 bytes");
    const userData = new TextDecoder().decode(raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw) : raw);
    this.instances.set(id, { id, region, securityGroup: group.id, type: p.get("InstanceType"), state: "pending", launchTime: this.clock.now().toISOString(), tags: tagsFor("instance"), userData, spot, maxPrice: p.get("InstanceMarketOptions.SpotOptions.MaxPrice"), params: Object.fromEntries(p) });
    if (token) this.tokens.set(token, id);
    return ok(`<RunInstancesResponse><instancesSet><item><instanceId>${id}</instanceId></item></instancesSet></RunInstancesResponse>`);
  }

  pricing(session, req) {
    this.calls.push("pricing:GetProducts");
    if (!this.allowed(session, "pricing:GetProducts")) return jsonRes({ __type: "AccessDeniedException" }, 400);
    const f = Object.fromEntries(req.Filters.map((x) => [x.Field, x.Value]));
    const product = (unit, usd, attributes = {}) => JSON.stringify({ product: { attributes }, terms: { OnDemand: { a: { priceDimensions: { b: { unit, pricePerUnit: { USD: usd } } } } } } });
    const regions = f.regionCode ? [f.regionCode] : (this.extraRegions || REGIONS);
    if (req.ServiceCode === "AmazonEC2" && f.instanceType)
      return jsonRes({ PriceList: regions.map((r) => [r, this.odFor(r, f.instanceType)]).filter(([, v]) => v).map(([r, v]) => product("Hrs", v, { regionCode: r })) });
    if (req.ServiceCode === "AmazonEC2" && f.volumeApiName === "gp3") return jsonRes({ PriceList: this.gp3 ? regions.map((r) => product("GB-Mo", this.gp3, { regionCode: r })) : [] });
    if (req.ServiceCode === "AmazonVPC") {
      // Real responses mix many VPC products; only the in-use public IPv4 one counts.
      return jsonRes({ PriceList: [product("Hrs", "0.05", { usagetype: "EUN1-VpcEndpoint-Hours" }), ...(this.ipv4 ? [product("Hrs", this.ipv4, { usagetype: "EUN1-PublicIPv4:InUseAddress" })] : []), product("Hrs", "0.005", { usagetype: "EUN1-PublicIPv4:IdleAddress" })] });
    }
    return jsonRes({ PriceList: [] });
  }

  git(u, init) {
    if (u.hostname === "raw.githubusercontent.com") {
      const [, owner, name, commit, ...file] = u.pathname.split("/");
      const repo = this.repos[`/${owner}/${name}`];
      return new Response(null, { status: repo && repo.head === commit && repo.files.includes(file.join("/")) ? 200 : 404 });
    }
    const path = u.pathname.replace(/\.git\/info\/refs$/, "");
    const repo = this.repos[path];
    if (!repo || u.searchParams.get("service") !== "git-upload-pack") return new Response("not found", { status: 404 });
    const line = `${repo.head} HEAD\0multi_ack symref=HEAD:refs/heads/${repo.branch} agent=git/2\n`;
    return new Response(`001e# service=git-upload-pack\n0000${(line.length + 4).toString(16).padStart(4, "0")}${line}0000`, { status: 200 });
  }

  ssm(session, req) {
    if (!this.allowed(session, "ssm:GetParameter", `arn:aws:ssm:${req.region}::parameter${req.Name}`)) return jsonRes({ __type: "AccessDeniedException", message: "not allowed" }, 400);
    return jsonRes({ Parameter: { Value: req.Name.includes("/arm64/") ? "ami-0ubuntuarm64" : "ami-0ubuntuamd64" } });
  }

  /** S3 writes: a single PUT, or a multipart upload (start, parts, complete, abort). Bodies are bytes. */
  s3Write(session, bucket, key, u, init) {
    const arn = `arn:aws:s3:::${bucket}/${key}`;
    const q = u.searchParams;
    this.calls.push(`s3:${init.method}${q.has("uploads") ? ":start" : q.has("partNumber") ? ":part" : q.has("uploadId") ? (init.method === "DELETE" ? ":abort" : ":complete") : init.method === "DELETE" ? ":object" : ""}`);
    if (init.method === "DELETE" && !q.has("uploadId")) {
      if (!this.allowed(session, "s3:DeleteObject", arn)) return xmlErr(403, "AccessDenied", "Access Denied");
      this.s3.delete(`${bucket}/${key}`);
      return new Response(null, { status: 204 });
    }
    if (init.method === "DELETE") {
      if (!this.allowed(session, "s3:AbortMultipartUpload", arn)) return xmlErr(403, "AccessDenied", "Access Denied");
      this.uploads.delete(q.get("uploadId"));
      return new Response(null, { status: 204 });
    }
    if (!this.allowed(session, "s3:PutObject", arn)) return xmlErr(403, "AccessDenied", "Access Denied");
    const bytes = init.body ? new Uint8Array(init.body) : new Uint8Array(0);
    if (q.has("uploads")) {
      const id = `up${this.uploads.size + 1}`;
      this.uploads.set(id, { key: `${bucket}/${key}`, parts: [] });
      return new Response(`<InitiateMultipartUploadResult><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`, { status: 200 });
    }
    if (q.has("partNumber")) {
      if (this.failPart === Number(q.get("partNumber"))) return xmlErr(500, "InternalError", "We encountered an internal error.");
      this.uploads.get(q.get("uploadId")).parts[Number(q.get("partNumber")) - 1] = bytes;
      return new Response(null, { status: 200, headers: { etag: `"etag${q.get("partNumber")}"` } });
    }
    if (q.has("uploadId")) {
      const up = this.uploads.get(q.get("uploadId"));
      const all = new Uint8Array(up.parts.reduce((n, p) => n + p.length, 0));
      let at = 0; for (const p of up.parts) { all.set(p, at); at += p.length; }
      this.s3.set(up.key, all); this.uploads.delete(q.get("uploadId"));
      return new Response("<CompleteMultipartUploadResult/>", { status: 200 });
    }
    this.s3.set(`${bucket}/${key}`, bytes);
    return new Response(null, { status: 200, headers: { etag: '"single"' } });
  }

  /** GitHub's API for one private repository, and its download host. Remembers what headers it saw. */
  githubApi(u, init) {
    const h = init.headers || {};
    this.githubSeen.push({ host: u.hostname, path: u.pathname, auth: h.authorization || null });
    const gh = this.github;
    if (u.hostname === "codeload.github.com") {
      if (h.authorization) return new Response("token sent to codeload", { status: 400 });
      return u.searchParams.get("token") === "short" ? new Response(gh.tarball, { status: 200, headers: { "content-length": String(gh.tarball.length) } }) : new Response("expired", { status: 403 });
    }
    if (h.authorization !== `Bearer ${gh.token}`) return new Response('{"message":"Bad credentials"}', { status: 401 });
    const base = `/repos/${gh.owner}/${gh.name}`;
    if (u.pathname === base) return jsonRes({ default_branch: "main", private: true });
    if (u.pathname === `${base}/commits/main`) return jsonRes({ sha: gh.commit });
    if (u.pathname === `${base}/contents` && u.searchParams.get("ref") === gh.commit) return jsonRes(gh.files.map((name) => ({ name, type: "file" })));
    if (u.pathname === `${base}/tarball/${gh.commit}`) return new Response(null, { status: 302, headers: { location: gh.redirect || `https://codeload.github.com/${gh.owner}/${gh.name}/legacy.tar.gz/${gh.commit}?token=short` } });
    return new Response('{"message":"Not Found"}', { status: 404 });
  }

  s3Get(session, bucket, key) {
    if (!this.allowed(session, "s3:GetObject", `arn:aws:s3:::${bucket}/${key}`)) return xmlErr(403, "AccessDenied", "Access Denied");
    const v = this.s3.get(`${bucket}/${key}`);
    return v === undefined ? xmlErr(404, "NoSuchKey", "The specified key does not exist.") : new Response(v, { status: 200 });
  }

  budgets(session, req, target) {
    // The budget as AWS Budgets keeps it: { limit, stop, tags, email, type }. Each call checked against the real policies.
    const name = req.BudgetName ?? req.Budget?.BudgetName ?? req.NewBudget?.BudgetName ?? (req.ResourceARN || "").split("/").pop();
    const arn = `arn:aws:budgets::${ACC}:budget/${name}`;
    const op = target.split(".").pop();
    const deny = () => jsonRes({ __type: "AccessDeniedException", Message: "not authorized" }, 400);
    const missing = () => jsonRes({ __type: "NotFoundException", Message: "no budget" }, 400);
    this.calls.push(`budgets:${op}`);
    const need = { DescribeBudget: "ViewBudget", DescribeBudgetActionsForBudget: "DescribeBudgetActionsForBudget", CreateBudget: "ModifyBudget", UpdateBudget: "ModifyBudget",
      DescribeNotificationsForBudget: "ViewBudget", DescribeSubscribersForNotification: "ViewBudget", UpdateSubscriber: "ModifyBudget", ListTagsForResource: "ListTagsForResource", CreateBudgetAction: "CreateBudgetAction" }[op];
    const resource = op.includes("Action") ? `${arn}/action/x` : arn;
    if (!need || !this.allowed(session, `budgets:${need}`, resource)) return deny();
    const b = this.budget;
    switch (op) {
      case "DescribeBudget": return b ? jsonRes({ Budget: { BudgetName: name, BudgetType: "COST", TimeUnit: "MONTHLY", CostTypes: { IncludeCredit: false }, BudgetLimit: { Amount: String(b.limit), Unit: "USD" } } }) : missing();
      case "DescribeBudgetActionsForBudget": return jsonRes({ Actions: b?.stop ? [{ ActionType: "APPLY_IAM_POLICY", ApprovalModel: "AUTOMATIC", Definition: { IamActionDefinition: { PolicyArn: `arn:aws:iam::${ACC}:policy/bd-budget-stop`, Roles: ["bd-start"] } } }] : [] });
      case "CreateBudget": {
        if (b) return jsonRes({ __type: "DuplicateRecordException" }, 400);
        if (req.ResourceTags?.length && !this.allowed(session, "budgets:TagResource", arn)) return deny();
        this.budget = { limit: Number(req.Budget.BudgetLimit.Amount), stop: false, email: req.NotificationsWithSubscribers[0].Subscribers[0].Address,
          tags: Object.fromEntries((req.ResourceTags || []).map((t) => [t.Key, t.Value])), costTypes: req.Budget.CostTypes };
        return jsonRes({});
      }
      case "CreateBudgetAction": {
        if (!b) return missing();
        if (!this.allowed(session, "iam:PassRole", req.ExecutionRoleArn, { "iam:PassedToService": "budgets.amazonaws.com" })) return deny();
        const d = req.Definition.IamActionDefinition;
        b.stop = req.ApprovalModel === "AUTOMATIC" && d.PolicyArn === `arn:aws:iam::${ACC}:policy/bd-budget-stop` && d.Roles.includes("bd-start") && req.ActionThreshold.ActionThresholdValue === 100;
        return jsonRes({ ActionId: "a1" });
      }
      case "UpdateBudget": if (!b) return missing(); b.limit = Number(req.NewBudget.BudgetLimit.Amount); return jsonRes({});
      case "ListTagsForResource": return b ? jsonRes({ ResourceTags: Object.entries(b.tags || {}).map(([Key, Value]) => ({ Key, Value })) }) : missing();
      case "DescribeNotificationsForBudget": return jsonRes({ Notifications: [50, 80, 100].map((t) => ({ NotificationType: "ACTUAL", ComparisonOperator: "GREATER_THAN", Threshold: t, ThresholdType: "PERCENTAGE" })) });
      case "DescribeSubscribersForNotification": return jsonRes({ Subscribers: b?.email ? [{ SubscriptionType: "EMAIL", Address: b.email }] : [] });
      case "UpdateSubscriber": b.email = req.NewSubscriber.Address; return jsonRes({});
    }
    return deny();
  }

  iam(session, p) {
    const action = p.get("Action");
    if (action === "GetRole") {
      if (!this.allowed(session, "iam:GetRole", `arn:aws:iam::${ACC}:role/aws-service-role/spot.amazonaws.com/${p.get("RoleName")}`)) return xmlErr(403, "AccessDenied", "not allowed");
      return this.spotRole ? ok("<GetRoleResponse><GetRoleResult><Role><RoleName>AWSServiceRoleForEC2Spot</RoleName></Role></GetRoleResult></GetRoleResponse>") : xmlErr(404, "NoSuchEntity", "The role cannot be found.");
    }
    if (action === "SimulatePrincipalPolicy") {
      if (!this.allowed(session, "iam:SimulatePrincipalPolicy", p.get("PolicySourceArn"))) return xmlErr(403, "AccessDenied", "not allowed");
      const names = [...p.entries()].filter(([k]) => k.startsWith("ActionNames.member.")).map(([, v]) => v);
      const policies = this.policiesOf({ role: p.get("PolicySourceArn").endsWith("/bd-control") ? "control" : "start" });
      const resource = p.get("ResourceArns.member.1") || "*";
      const context = {};
      for (const [k, v] of p.entries()) {
        const m = k.match(/^ContextEntries\.member\.(\d+)\.ContextKeyName$/);
        if (m) context[v] = p.get(`ContextEntries.member.${m[1]}.ContextKeyValues.member.1`);
      }
      const members = names.map((a) => `<member><EvalActionName>${a}</EvalActionName><EvalDecision>${evaluate(policies, { action: a, resource, context })}</EvalDecision></member>`);
      return ok(`<SimulatePrincipalPolicyResponse><SimulatePrincipalPolicyResult><EvaluationResults>${members.join("")}</EvaluationResults></SimulatePrincipalPolicyResult></SimulatePrincipalPolicyResponse>`);
    }
    throw new Error(`fake IAM: unexpected action ${action}`);
  }
}

export class Clock {
  constructor(iso = "2026-12-03T12:00:00Z") { this.t = Date.parse(iso); this.now = () => new Date(this.t); }
  add(ms) { this.t += ms; }
}

export class MemoryStorage {
  constructor() { this.map = new Map(); }
  async get(k) { const v = this.map.get(k); return v === undefined ? undefined : structuredClone(v); }
  async put(k, v) {
    if (typeof k === "object") { for (const [kk, vv] of Object.entries(k)) this.map.set(kk, structuredClone(vv)); return; }
    this.map.set(k, structuredClone(v));
  }
}
