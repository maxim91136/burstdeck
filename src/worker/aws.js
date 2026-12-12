/* global CompressionStream */
// The few AWS calls Burstdeck makes. No SDK: signed fetch calls, so the panel stays small and auditable.
// Every function takes `ctx = { fetch, now }` so the tests can put a fake AWS behind it.
import { sign } from "./sigv4.js";
import { parseXml, find, text, items } from "./xml.js";

export class AwsError extends Error {
  constructor(service, code, message, status) {
    super(`${service}: ${code}: ${message}`);
    this.service = service; this.code = code; this.awsMessage = message; this.status = status;
  }
}

const form = (params) => Object.entries(params).filter(([, v]) => v !== undefined && v !== null)
  .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join("&");

async function xmlError(service, r) {
  const body = await r.text();
  try {
    const doc = parseXml(body);
    return new AwsError(service, text(doc, "Code") || `HTTP${r.status}`, text(doc, "Message") || "", r.status);
  } catch {
    return new AwsError(service, `HTTP${r.status}`, body.slice(0, 200), r.status);
  }
}

// ---- STS: exchange a panel-signed token for short-lived credentials (no AWS key needed) ----------------
export async function assumeRole(ctx, { region, roleArn, token, session }) {
  const body = form({
    Action: "AssumeRoleWithWebIdentity", Version: "2011-06-15",
    RoleArn: roleArn, RoleSessionName: session, WebIdentityToken: token, DurationSeconds: 900,
  });
  const r = await ctx.fetch(`https://sts.${region}.amazonaws.com/`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body });
  if (!r.ok) throw await xmlError("sts", r);
  const doc = parseXml(await r.text());
  return {
    accessKeyId: text(doc, "Credentials", "AccessKeyId"),
    secretAccessKey: text(doc, "Credentials", "SecretAccessKey"),
    sessionToken: text(doc, "Credentials", "SessionToken"),
    expiration: text(doc, "Credentials", "Expiration"),
  };
}

// ---- signed request helpers ------------------------------------------------------------------------
async function query(ctx, creds, { service, host, region, params }) {
  const body = form(params);
  const url = `https://${host}/`;
  const { headers } = await sign({ method: "POST", url, body, region, service, credentials: creds, headers: { "content-type": "application/x-www-form-urlencoded; charset=utf-8" }, now: ctx.now() });
  const r = await ctx.fetch(url, { method: "POST", headers, body });
  if (!r.ok) throw await xmlError(service, r);
  return parseXml(await r.text());
}
async function jsonCall(ctx, creds, { service, host, region, target, payload, signingName = service }) {
  const body = JSON.stringify(payload);
  const url = `https://${host}/`;
  const { headers } = await sign({ method: "POST", url, body, region, service: signingName, credentials: creds, headers: { "content-type": "application/x-amz-json-1.1", "x-amz-target": target }, now: ctx.now() });
  const r = await ctx.fetch(url, { method: "POST", headers, body });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new AwsError(service, (data.__type || `HTTP${r.status}`).split("#").pop(), data.message || data.Message || "", r.status);
  return data;
}

// ---- EC2 -------------------------------------------------------------------------------------------
const EC2_VERSION = "2016-11-15";
export const ec2 = (ctx, creds, region, params) => query(ctx, creds, { service: "ec2", host: `ec2.${region}.amazonaws.com`, region, params: { Version: EC2_VERSION, ...params } });

/** Burstdeck's servers in this region (any state except terminated long ago). Each carries its region. */
export async function describeBurstdeckInstances(ctx, creds, region) {
  const doc = await ec2(ctx, creds, region, { Action: "DescribeInstances", "Filter.1.Name": "tag:burstdeck:managed", "Filter.1.Value.1": "true" });
  const out = [];
  for (const res of items(find(doc, "reservationSet"))) {
    for (const inst of items(find(res, "instancesSet"))) {
      const tags = Object.fromEntries(items(find(inst, "tagSet")).map((t) => [text(t, "key"), text(t, "value")]));
      out.push({
        instanceId: text(inst, "instanceId"),
        state: text(inst, "instanceState", "name"),
        type: text(inst, "instanceType"),
        launchTime: text(inst, "launchTime"),
        stateReason: text(inst, "stateReason", "message"),
        runId: tags["burstdeck:run"] || null,
        region,
      });
    }
  }
  return out;
}

/** Every server in a region that is starting, running or stopping, with what the panel shows of them. Read only. */
export async function describeOtherInstances(ctx, creds, region) {
  const doc = await ec2(ctx, creds, region, {
    Action: "DescribeInstances",
    "Filter.1.Name": "instance-state-name", "Filter.1.Value.1": "pending", "Filter.1.Value.2": "running", "Filter.1.Value.3": "shutting-down", "Filter.1.Value.4": "stopping",
  });
  const out = [];
  for (const res of items(find(doc, "reservationSet"))) {
    for (const inst of items(find(res, "instancesSet"))) {
      const tags = Object.fromEntries(items(find(inst, "tagSet")).map((t) => [text(t, "key"), text(t, "value")]));
      out.push({ state: text(inst, "instanceState", "name"), type: text(inst, "instanceType"), launchTime: text(inst, "launchTime"),
        spot: text(inst, "instanceLifecycle") === "spot", tags, region });
    }
  }
  return out;
}

/** Builds the RunInstances parameters. The same parameters are sent first as a dry run. */
/**
 * User data as EC2 wants it: gzip-compressed, then base64. EC2 allows 16 KB before base64; cloud-init on Ubuntu
 * sees the gzip header and unpacks the script before running it. Compressed, the script is about a third.
 */
export async function packUserData(text) {
  const gz = new Uint8Array(await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer());
  if (gz.length > 16 * 1024) throw new Error(`user data over the EC2 limit of 16 KB even compressed (${gz.length} bytes)`);
  let bin = "";
  for (let i = 0; i < gz.length; i += 8192) bin += String.fromCharCode(...gz.subarray(i, i + 8192));
  return btoa(bin);
}

export function runInstancesParams({ run, imageId, userData, profile, securityGroup, dryRun }) {
  const p = {
    Action: "RunInstances", ImageId: imageId, InstanceType: run.type, MinCount: 1, MaxCount: 1,
    UserData: userData, // already packed: packUserData
    "IamInstanceProfile.Arn": profile,
    "SecurityGroupId.1": securityGroup,
    InstanceInitiatedShutdownBehavior: "terminate",
    "MetadataOptions.HttpTokens": "required",
    "MetadataOptions.HttpEndpoint": "enabled",
    "BlockDeviceMapping.1.DeviceName": "/dev/sda1",
    "BlockDeviceMapping.1.Ebs.VolumeSize": run.diskGiB,
    "BlockDeviceMapping.1.Ebs.VolumeType": "gp3",
    "BlockDeviceMapping.1.Ebs.DeleteOnTermination": "true",
    "BlockDeviceMapping.1.Ebs.Encrypted": "true",
    ClientToken: run.id, // AWS starts at most one server per run, even if this call is repeated
  };
  const kinds = ["instance", "volume", ...(run.market === "spot" ? ["spot-instances-request"] : [])];
  kinds.forEach((kind, i) => {
    const n = i + 1;
    p[`TagSpecification.${n}.ResourceType`] = kind;
    p[`TagSpecification.${n}.Tag.1.Key`] = "burstdeck:managed"; p[`TagSpecification.${n}.Tag.1.Value`] = "true";
    p[`TagSpecification.${n}.Tag.2.Key`] = "burstdeck:run"; p[`TagSpecification.${n}.Tag.2.Value`] = run.id;
    p[`TagSpecification.${n}.Tag.3.Key`] = "Name"; p[`TagSpecification.${n}.Tag.3.Value`] = `burstdeck-${run.recipeId}`;
  });
  if (run.market === "spot") {
    p["InstanceMarketOptions.MarketType"] = "spot";
    p["InstanceMarketOptions.SpotOptions.MaxPrice"] = run.spotMaxUsdPerHour;
    p["InstanceMarketOptions.SpotOptions.SpotInstanceType"] = "one-time";
    p["InstanceMarketOptions.SpotOptions.InstanceInterruptionBehavior"] = "terminate";
  }
  if (dryRun) p.DryRun = "true";
  return p;
}

export async function runInstances(ctx, creds, region, params) {
  const doc = await ec2(ctx, creds, region, params);
  return text(find(doc, "instancesSet"), "instanceId");
}

export async function terminate(ctx, creds, region, instanceId) {
  await ec2(ctx, creds, region, { Action: "TerminateInstances", "InstanceId.1": instanceId });
}

/** Current Spot price per zone. Pitfall 7: no --max-items paging; ask for "now" and take the maximum ourselves. */
export async function spotPrices(ctx, creds, region, type) {
  const now = ctx.now();
  const doc = await ec2(ctx, creds, region, {
    Action: "DescribeSpotPriceHistory", "InstanceType.1": type, "ProductDescription.1": "Linux/UNIX", StartTime: now.toISOString(),
  });
  const latest = new Map();
  for (const it of items(find(doc, "spotPriceHistorySet"))) {
    const zone = text(it, "availabilityZone");
    const ts = text(it, "timestamp");
    if (!latest.has(zone) || latest.get(zone).at < ts) latest.set(zone, { zone, usdPerHour: text(it, "spotPrice"), at: ts });
  }
  return [...latest.values()];
}

// ---- SSM: the current official Ubuntu image ------------------------------------------------------------
export async function ubuntuImage(ctx, creds, region, arch) {
  const a = arch === "arm64" ? "arm64" : "amd64";
  const d = await jsonCall(ctx, creds, {
    service: "ssm", host: `ssm.${region}.amazonaws.com`, region, target: "AmazonSSM.GetParameter",
    payload: { Name: `/aws/service/canonical/ubuntu/server/24.04/stable/current/${a}/hvm/ebs-gp3/ami-id` },
  });
  return d.Parameter.Value;
}

// ---- Pricing (served from us-east-1 for all regions) ---------------------------------------------------
export async function priceProducts(ctx, creds, serviceCode, filters, maxPages = 5) {
  const out = [];
  let NextToken;
  for (let page = 0; page < maxPages; page++) {
    const d = await jsonCall(ctx, creds, {
      service: "pricing", host: "api.pricing.us-east-1.amazonaws.com", region: "us-east-1", target: "AWSPriceListService.GetProducts",
      payload: { ServiceCode: serviceCode, FormatVersion: "aws_v1", MaxResults: 100, Filters: Object.entries(filters).map(([Field, Value]) => ({ Type: "TERM_MATCH", Field, Value })), ...(NextToken && { NextToken }) },
    });
    for (const s of d.PriceList || []) out.push(typeof s === "string" ? JSON.parse(s) : s);
    if (!d.NextToken) break;
    NextToken = d.NextToken;
  }
  return out;
}

// ---- Service Quotas, Cost Explorer, S3, IAM simulator ---------------------------------------------------
export async function serviceQuota(ctx, creds, region, quotaCode) {
  const d = await jsonCall(ctx, creds, {
    service: "servicequotas", host: `servicequotas.${region}.amazonaws.com`, region, target: "ServiceQuotasV20190624.GetServiceQuota",
    payload: { ServiceCode: "ec2", QuotaCode: quotaCode },
  });
  return d.Quota?.Value ?? null;
}

export async function monthCost(ctx, creds) {
  const now = ctx.now();
  const start = `${now.toISOString().slice(0, 7)}-01`;
  const tomorrow = new Date(now.getTime() + 86400_000).toISOString().slice(0, 10);
  const d = await jsonCall(ctx, creds, {
    service: "ce", host: "ce.us-east-1.amazonaws.com", region: "us-east-1", target: "AWSInsightsIndexService.GetCostAndUsage",
    payload: {
      // One request (each costs 0.01 $), split by record type: what was used, and what credits paid of it.
      TimePeriod: { Start: start, End: tomorrow }, Granularity: "MONTHLY", Metrics: ["UnblendedCost"],
      GroupBy: [{ Type: "DIMENSION", Key: "RECORD_TYPE" }],
    },
  });
  const r = d.ResultsByTime?.[0];
  if (!r) return null;
  let cost = 0, credits = 0;
  for (const g of r.Groups || []) {
    const v = Number(g.Metrics?.UnblendedCost?.Amount || 0);
    const type = g.Keys?.[0];
    if (type === "Credit") credits += v; // negative: what credits paid
    else if (type !== "Refund") cost += v; // usage, tax, fees: before credits
  }
  return { usd: cost.toFixed(2), creditsUsd: (-credits).toFixed(2), from: start, at: now.toISOString(), estimated: r.Estimated === true };
}

export async function s3Exists(ctx, creds, region, bucket, key) {
  const url = `https://${bucket}.s3.${region}.amazonaws.com/${key.split("/").map(encodeURIComponent).join("/")}`;
  const { headers } = await sign({ method: "HEAD", url, region, service: "s3", credentials: creds, now: ctx.now() });
  const r = await ctx.fetch(url, { method: "HEAD", headers });
  // The control role may list the bucket, so a missing object is a 404. A 403 is a real permission problem.
  if (r.status === 404) return false;
  if (!r.ok) throw new AwsError("s3", `HTTP${r.status}`, "", r.status);
  return true;
}

export async function s3Get(ctx, creds, region, bucket, key) {
  const url = `https://${bucket}.s3.${region}.amazonaws.com/${key.split("/").map(encodeURIComponent).join("/")}`;
  const { headers } = await sign({ method: "GET", url, region, service: "s3", credentials: creds, now: ctx.now() });
  const r = await ctx.fetch(url, { method: "GET", headers });
  if (r.status === 404) return null;
  if (!r.ok) throw await xmlError("s3", r);
  return r.text();
}

export async function simulate(ctx, creds, { roleArn, actions, resourceArns = ["*"], contextEntries = [] }) {
  const params = { Action: "SimulatePrincipalPolicy", Version: "2010-05-08", PolicySourceArn: roleArn };
  actions.forEach((a, i) => { params[`ActionNames.member.${i + 1}`] = a; });
  resourceArns.forEach((r, i) => { params[`ResourceArns.member.${i + 1}`] = r; });
  contextEntries.forEach((c, i) => {
    params[`ContextEntries.member.${i + 1}.ContextKeyName`] = c.key;
    params[`ContextEntries.member.${i + 1}.ContextKeyType`] = c.type || "string";
    params[`ContextEntries.member.${i + 1}.ContextKeyValues.member.1`] = c.value;
  });
  const doc = await query(ctx, creds, { service: "iam", host: "iam.amazonaws.com", region: "us-east-1", params });
  return items(find(doc, "EvaluationResults"), "member").map((m) => ({ action: text(m, "EvalActionName"), decision: text(m, "EvalDecision") }));
}

/** The budget and its actions, or null if there is no such budget. Budgets is served from us-east-1. */
export async function budgetGuard(ctx, creds, { accountId, name }) {
  const call = (target, payload) => jsonCall(ctx, creds, { service: "budgets", host: "budgets.amazonaws.com", region: "us-east-1", target: `AWSBudgetServiceGateway.${target}`, payload });
  try {
    const b = await call("DescribeBudget", { AccountId: accountId, BudgetName: name });
    const a = await call("DescribeBudgetActionsForBudget", { AccountId: accountId, BudgetName: name });
    return { limitUsd: b.Budget?.BudgetLimit?.Amount ?? null, actions: (a.Actions || []).map((x) => ({ type: x.ActionType, policy: x.Definition?.IamActionDefinition?.PolicyArn, roles: x.Definition?.IamActionDefinition?.Roles || [], approval: x.ApprovalModel })) };
  } catch (e) {
    if (e.code === "NotFoundException") return null;
    throw e;
  }
}

// ---- the budget (only with PanelManagesBudget = Yes, through the budget-admin role) ----
const budgetsCall = (ctx, creds, target, payload) => jsonCall(ctx, creds, { service: "budgets", host: "budgets.amazonaws.com", region: "us-east-1", target: `AWSBudgetServiceGateway.${target}`, payload });
const budgetArn = (accountId, name) => `arn:aws:budgets::${accountId}:budget/${name}`;

/** The budget as the guard needs it: gross monthly cost, alerts at 50/80/100 % to one email, a tag saying who made it. */
export async function createBudget(ctx, creds, { accountId, name, usd, email, tag }) {
  await budgetsCall(ctx, creds, "CreateBudget", {
    AccountId: accountId,
    Budget: { BudgetName: name, BudgetType: "COST", TimeUnit: "MONTHLY", BudgetLimit: { Amount: String(usd), Unit: "USD" }, CostTypes: { IncludeCredit: false, IncludeRefund: false } },
    NotificationsWithSubscribers: [50, 80, 100].map((t) => ({
      Notification: { NotificationType: "ACTUAL", ComparisonOperator: "GREATER_THAN", Threshold: t, ThresholdType: "PERCENTAGE" },
      Subscribers: [{ SubscriptionType: "EMAIL", Address: email }],
    })),
    ResourceTags: [{ Key: tag.key, Value: tag.value }],
  });
}

/** The emergency stop: at 100 % AWS Budgets attaches the stop policy to the start role, without asking. */
export async function createBudgetStop(ctx, creds, { accountId, name, actionRoleArn, stopPolicyArn, startRoleName, email }) {
  await budgetsCall(ctx, creds, "CreateBudgetAction", {
    AccountId: accountId, BudgetName: name, NotificationType: "ACTUAL", ActionType: "APPLY_IAM_POLICY",
    ActionThreshold: { ActionThresholdValue: 100, ActionThresholdType: "PERCENTAGE" },
    Definition: { IamActionDefinition: { PolicyArn: stopPolicyArn, Roles: [startRoleName] } },
    ExecutionRoleArn: actionRoleArn, ApprovalModel: "AUTOMATIC",
    Subscribers: [{ SubscriptionType: "EMAIL", Address: email }],
  });
}

export async function budgetTags(ctx, creds, { accountId, name }) {
  const d = await budgetsCall(ctx, creds, "ListTagsForResource", { ResourceARN: budgetArn(accountId, name) });
  return Object.fromEntries((d.ResourceTags || []).map((t) => [t.Key, t.Value]));
}

/** A new monthly amount; everything else of the budget stays as it is. */
export async function setBudgetAmount(ctx, creds, { accountId, name, usd }) {
  const d = await budgetsCall(ctx, creds, "DescribeBudget", { AccountId: accountId, BudgetName: name });
  const b = d.Budget;
  await budgetsCall(ctx, creds, "UpdateBudget", {
    AccountId: accountId,
    NewBudget: { BudgetName: b.BudgetName, BudgetType: b.BudgetType, TimeUnit: b.TimeUnit, CostTypes: b.CostTypes, BudgetLimit: { Amount: String(usd), Unit: "USD" } },
  });
}

/** The email of each alert: old address replaced by the new one. Returns the old addresses. */
export async function setBudgetEmail(ctx, creds, { accountId, name, email }) {
  const n = await budgetsCall(ctx, creds, "DescribeNotificationsForBudget", { AccountId: accountId, BudgetName: name });
  const old = new Set();
  for (const notification of n.Notifications || []) {
    const s = await budgetsCall(ctx, creds, "DescribeSubscribersForNotification", { AccountId: accountId, BudgetName: name, Notification: notification });
    for (const sub of (s.Subscribers || []).filter((x) => x.SubscriptionType === "EMAIL")) {
      old.add(sub.Address);
      if (sub.Address !== email) {
        await budgetsCall(ctx, creds, "UpdateSubscriber", { AccountId: accountId, BudgetName: name, Notification: notification, OldSubscriber: sub, NewSubscriber: { SubscriptionType: "EMAIL", Address: email } });
      }
    }
  }
  return [...old];
}

/** What the setup and the budget card show: amount, alert email, whether the stop is attached. */
export async function budgetStatus(ctx, creds, { accountId, name, startRoleName }) {
  const g = await budgetGuard(ctx, creds, { accountId, name });
  if (!g) return null;
  const stop = g.actions.some((x) => x.type === "APPLY_IAM_POLICY" && x.roles.includes(startRoleName) && /budget-stop$/.test(x.policy || "") && x.approval === "AUTOMATIC");
  return { limitUsd: g.limitUsd, stop };
}

export async function roleExists(ctx, creds, roleName) {
  try {
    await query(ctx, creds, { service: "iam", host: "iam.amazonaws.com", region: "us-east-1", params: { Action: "GetRole", Version: "2010-05-08", RoleName: roleName } });
    return true;
  } catch (e) {
    if (e.code === "NoSuchEntity") return false;
    throw e;
  }
}

export async function defaultVpc(ctx, creds, region) {
  const doc = await ec2(ctx, creds, region, { Action: "DescribeVpcs", "Filter.1.Name": "isDefault", "Filter.1.Value.1": "true" });
  const first = items(find(doc, "vpcSet"))[0];
  return first ? text(first, "vpcId") : null;
}
export const hasDefaultVpc = async (ctx, creds, region) => Boolean(await defaultVpc(ctx, creds, region));

/** The closed Burstdeck security group of this stack in this VPC, or null. */
export async function findClosedGroup(ctx, creds, region, { vpcId, name }) {
  const doc = await ec2(ctx, creds, region, {
    Action: "DescribeSecurityGroups",
    "Filter.1.Name": "vpc-id", "Filter.1.Value.1": vpcId,
    "Filter.2.Name": "tag:burstdeck:sg", "Filter.2.Value.1": name,
  });
  const first = items(find(doc, "securityGroupInfo"))[0];
  return first ? text(first, "groupId") : null;
}

/** Creates the closed group: a new group has no inbound rule, and the panel has no right to add one. */
export async function createClosedGroup(ctx, creds, region, { vpcId, name }) {
  const doc = await ec2(ctx, creds, region, {
    Action: "CreateSecurityGroup", GroupName: name, VpcId: vpcId,
    GroupDescription: "Burstdeck servers: nothing inbound. Created by the Burstdeck panel.",
    "TagSpecification.1.ResourceType": "security-group",
    "TagSpecification.1.Tag.1.Key": "burstdeck:managed", "TagSpecification.1.Tag.1.Value": "true",
    "TagSpecification.1.Tag.2.Key": "burstdeck:sg", "TagSpecification.1.Tag.2.Value": name,
  });
  return text(doc, "groupId");
}

// ---- S3: putting the archive of private code into the bucket --------------------------------------------
// Signed with UNSIGNED-PAYLOAD (allowed over HTTPS), so the panel never hashes a part just for the signature.
const objectUrl = (bucket, region, key, query = "") => `https://${bucket}.s3.${region}.amazonaws.com/${key.split("/").map(encodeURIComponent).join("/")}${query}`;

async function s3Send(ctx, creds, region, method, url, body) {
  const extra = body ? { "content-length": String(body.length) } : {};
  const { headers } = await sign({ method, url, headers: extra, region, service: "s3", credentials: creds, now: ctx.now(), unsignedPayload: true });
  const r = await ctx.fetch(url, { method, headers, body });
  if (!r.ok) throw await xmlError("s3", r);
  return r;
}

/** Puts a small object (a few KB, like a manifest) in one request. */
export async function putSmallObject(ctx, creds, region, bucket, key, bytes) {
  await s3Send(ctx, creds, region, "PUT", objectUrl(bucket, region, key), bytes);
}

/** Deletes one object. S3 answers 204 also when it was already gone. */
export async function deleteObject(ctx, creds, region, bucket, key) {
  await s3Send(ctx, creds, region, "DELETE", objectUrl(bucket, region, key));
}

/**
 * Tests whether these credentials may write `key`, without leaving anything behind: starts a multipart
 * upload (that needs s3:PutObject) and aborts it at once. True when allowed, false on AccessDenied.
 * A real test instead of the IAM simulator, which cannot fill ${aws:PrincipalTag/...} in resource names.
 */
export async function probeWrite(ctx, creds, region, bucket, key) {
  let r;
  try { r = await s3Send(ctx, creds, region, "POST", objectUrl(bucket, region, key, "?uploads")); }
  catch (e) { if (e?.code === "AccessDenied") return false; throw e; }
  const uploadId = text(parseXml(await r.text()), "UploadId");
  if (uploadId) await s3Send(ctx, creds, region, "DELETE", objectUrl(bucket, region, key, `?uploadId=${encodeURIComponent(uploadId)}`)).catch(() => {}); // else the lifecycle aborts it after a day
  return true;
}

/** Sizes of the objects under a prefix, by key: one request for up to 1000 objects (enough for 20 files). */
export async function listSizes(ctx, creds, region, bucket, prefix) {
  const url = `https://${bucket}.s3.${region}.amazonaws.com/?list-type=2&prefix=${encodeURIComponent(prefix)}&max-keys=1000`;
  const { headers } = await sign({ method: "GET", url, headers: {}, region, service: "s3", credentials: creds, now: ctx.now(), unsignedPayload: true });
  const r = await ctx.fetch(url, { method: "GET", headers });
  const xml = await r.text();
  if (!r.ok) { const e = parseXml(xml); throw new AwsError("s3", text(e, "Code") || `HTTP${r.status}`, text(e, "Message") || `list answered ${r.status}`, r.status); }
  const sizes = new Map();
  for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
    const key = m[1].match(/<Key>([^<]*)<\/Key>/)?.[1];
    const size = m[1].match(/<Size>(\d+)<\/Size>/)?.[1];
    if (key) sizes.set(key.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">"), Number(size));
  }
  return sizes;
}

export const PART_BYTES = 16 * 1024 * 1024; // S3 wants at least 5 MB per part; 16 MB keeps a 100 MB archive at 7 parts

/**
 * Streams an archive into the bucket and returns { bytes, sha256 }. Up to one part (16 MB) it is a single
 * PUT, which is almost every source tree; above that a multipart upload, which is aborted on any failure.
 * Only one part is held in memory at a time. `hash` is fed every byte (see sha256.js).
 */
export async function uploadArchive(ctx, creds, region, bucket, key, stream, { maxBytes, hash, partBytes = PART_BYTES }) {
  const reader = stream.getReader();
  const buf = new Uint8Array(partBytes);
  let total = 0, done = false, pending = null; // pending: the rest of a chunk that did not fit into the last part
  const nextPart = async () => {
    // Fill one part, or less if the stream ends first. A chunk may be larger than a whole part.
    let fill = 0;
    while (fill < partBytes) {
      let chunk = pending;
      pending = null;
      if (!chunk) {
        if (done) break;
        const { value, done: end } = await reader.read();
        if (end) { done = true; break; }
        total += value.length;
        if (total > maxBytes) { await reader.cancel().catch(() => {}); throw new AwsError("s3", "TooLarge", `over ${maxBytes} bytes`, 413); }
        hash.update(value);
        chunk = value;
      }
      const n = Math.min(partBytes - fill, chunk.length);
      buf.set(chunk.subarray(0, n), fill);
      fill += n;
      if (n < chunk.length) pending = chunk.subarray(n);
    }
    return buf.slice(0, fill);
  };
  const ended = () => done && !pending;

  const first = await nextPart();
  if (ended()) {
    await s3Send(ctx, creds, region, "PUT", objectUrl(bucket, region, key), first);
    return { bytes: total, sha256: hash.hex() };
  }
  const start = await s3Send(ctx, creds, region, "POST", objectUrl(bucket, region, key, "?uploads"));
  const uploadId = text(parseXml(await start.text()), "UploadId");
  if (!uploadId) throw new AwsError("s3", "NoUploadId", "S3 did not start the upload", 500);
  const etags = [];
  try {
    let part = first;
    for (let n = 1; ; n++) {
      const r = await s3Send(ctx, creds, region, "PUT", objectUrl(bucket, region, key, `?partNumber=${n}&uploadId=${encodeURIComponent(uploadId)}`), part);
      etags.push(r.headers.get("etag"));
      if (ended()) break;
      part = await nextPart();
      if (part.length === 0) break;
    }
    const xml = `<CompleteMultipartUpload>${etags.map((e, i) => `<Part><PartNumber>${i + 1}</PartNumber><ETag>${e}</ETag></Part>`).join("")}</CompleteMultipartUpload>`;
    await s3Send(ctx, creds, region, "POST", objectUrl(bucket, region, key, `?uploadId=${encodeURIComponent(uploadId)}`), new TextEncoder().encode(xml));
  } catch (e) {
    await s3Send(ctx, creds, region, "DELETE", objectUrl(bucket, region, key, `?uploadId=${encodeURIComponent(uploadId)}`)).catch(() => {});
    throw e;
  }
  return { bytes: total, sha256: hash.hex() };
}
