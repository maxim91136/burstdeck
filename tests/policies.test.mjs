// The permission matrix: what each role must be able to do, and everything it must not.
// Policies are taken from the generated template itself (infra/burstdeck.json), not from a copy.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { evaluate, evaluateRequest, resolve } from "./helpers/iam.mjs";
import { TYPE_NAMES } from "../src/shared/catalog.js";

const ACC = "123456789012"; // AWS documentation placeholder
const R = "eu-north-1";
const REGIONS = ["eu-north-1", "eu-central-1", "us-east-1"];
const VALUES = {
  "AWS::Partition": "aws", "AWS::Region": R, "AWS::AccountId": ACC, "AWS::StackName": "bd", Regions: REGIONS,
  "ServerRole.Arn": `arn:aws:iam::${ACC}:role/bd-server`,
  "ResultsBucket.Arn": "arn:aws:s3:::bd-results", "StartRole.Arn": `arn:aws:iam::${ACC}:role/bd-start`,
  PanelUrl: "https://deck.example.com", PanelIdentityProvider: `arn:aws:iam::${ACC}:oidc-provider/deck.example.com`,
  BudgetDenyPolicy: `arn:aws:iam::${ACC}:policy/bd-budget-stop`,
  "BudgetActionRole.Arn": `arn:aws:iam::${ACC}:role/bd-budget-action`,
};
const tpl = JSON.parse(readFileSync(new URL("../infra/burstdeck.json", import.meta.url), "utf8"));
const res = (id) => resolve(tpl.Resources[id].Properties, VALUES);
const inline = (id) => res(id).Policies.map((p) => p.PolicyDocument);
const trustOf = (id) => JSON.parse(res(id).AssumeRolePolicyDocument);
const START = inline("StartRole");
const CONTROL = inline("ControlRole");
const SERVER = inline("ServerRole");
const BUDGET_STOP = res("BudgetDenyPolicy").PolicyDocument;

const ec2 = (r, region = R) => `arn:aws:ec2:${region}:${ACC}:${r}`;
const RUN = "run0001abc";

/** A RunInstances call as the panel makes it, with the session tags from the approved token. */
function launch(o = {}) {
  const x = {
    tokenRun: RUN, tokenType: "c7a.large", type: "c7a.large", runTag: RUN, managed: "true", imds: "required",
    imageOwner: "099720109477", sgTag: "bd-closed", disk: 16, spot: false, region: R, tokenRegion: R, ...o,
  };
  const at = (r) => ec2(r, x.region);
  const reqTags = { ...(x.runTag !== null && { [`aws:RequestTag/burstdeck:run`]: x.runTag }), ...(x.managed !== null && { [`aws:RequestTag/burstdeck:managed`]: x.managed }) };
  const resources = [
    { arn: at("instance/*"), context: { "ec2:InstanceType": x.type, "ec2:MetadataHttpTokens": x.imds, ...reqTags } },
    { arn: at("volume/*"), context: { "ec2:VolumeSize": x.disk, ...reqTags } },
    { arn: `arn:aws:ec2:${x.region}::image/ami-0abc`, context: { "ec2:Owner": x.imageOwner } },
    { arn: at("subnet/subnet-1") }, { arn: at("network-interface/*") },
    { arn: at("security-group/sg-0abc"), context: x.sgTag === null ? {} : { "ec2:ResourceTag/burstdeck:sg": x.sgTag } },
    ...(x.spot ? [{ arn: at("spot-instances-request/*"), context: reqTags }] : []),
  ];
  const context = { "aws:RequestedRegion": x.region };
  if (x.tokenRegion !== null) context["aws:PrincipalTag/region"] = x.tokenRegion;
  if (x.tokenRun !== null) context["aws:PrincipalTag/run"] = x.tokenRun;
  if (x.tokenType !== null) context["aws:PrincipalTag/type"] = x.tokenType;
  return { action: "ec2:RunInstances", resources, context };
}
const may = (policies, req) => evaluateRequest(policies, req).allowed;

test("start role: the approved launch works, on-demand and Spot", () => {
  assert.equal(may(START, launch()), true, JSON.stringify(evaluateRequest(START, launch()).results));
  assert.equal(may(START, launch({ spot: true })), true);
  assert.equal(may(START, launch({ type: "c7g.large", tokenType: "c7g.large", imageOwner: "amazon" })), true, "Canonical images report owner 'amazon'");
});

test("start role: everything outside the approval is refused", () => {
  const refused = {
    "another type than approved": { type: "c7a.48xlarge" },
    "a type outside the catalog, even if the token says so": { type: "p5.48xlarge", tokenType: "p5.48xlarge" },
    "no run tag": { runTag: null },
    "the tag of another run": { runTag: "run0002xyz" },
    "not marked as Burstdeck": { managed: null },
    "IMDSv1 allowed": { imds: "optional" },
    "an image not from Canonical": { imageOwner: "111122223333" },
    "a security group that is not Burstdeck's": { sgTag: null },
    "the closed group of another stack": { sgTag: "other-closed" },
    "another region than approved": { region: "eu-central-1" },
    "a region outside the stack, even if the token says so": { region: "ap-south-1", tokenRegion: "ap-south-1" },
    "a token without a region": { tokenRegion: null },
    "a disk over the limit": { disk: 1001 },
    "a token without tags": { tokenRun: null, tokenType: null, tokenRegion: null },
    "Spot request for another run": { spot: true, runTag: RUN },
  };
  for (const [why, o] of Object.entries(refused)) {
    if (why === "Spot request for another run") {
      const req = launch({ spot: true });
      req.resources.at(-1).context = { "aws:RequestTag/burstdeck:run": "run0002xyz" };
      assert.equal(may(START, req), false, why);
      continue;
    }
    assert.equal(may(START, launch(o)), false, why);
  }
});

test("start role: every allowed region works when it is the approved one", () => {
  for (const r of REGIONS) assert.equal(may(START, launch({ region: r, tokenRegion: r })), true, r);
});

test("start role: every catalog type can be launched when approved, nothing else", () => {
  for (const t of TYPE_NAMES) assert.equal(may(START, launch({ type: t, tokenType: t })), true, t);
});

test("start role: tags only while launching, only the server role handed on", () => {
  const tag = (createAction) => evaluate(START, { action: "ec2:CreateTags", resource: ec2("instance/i-1"), context: createAction ? { "ec2:CreateAction": createAction } : {} });
  assert.equal(tag("RunInstances"), "allowed");
  assert.equal(tag(null), "implicitDeny");
  assert.equal(tag("CreateVolume"), "implicitDeny");
  const pass = (role, svc = "ec2.amazonaws.com") => evaluate(START, { action: "iam:PassRole", resource: role, context: { "iam:PassedToService": svc } });
  assert.equal(pass(VALUES["ServerRole.Arn"]), "allowed");
  assert.equal(pass(`arn:aws:iam::${ACC}:role/admin`), "implicitDeny");
  assert.equal(pass(VALUES["ServerRole.Arn"], "lambda.amazonaws.com"), "implicitDeny");
  for (const a of ["ec2:TerminateInstances", "ec2:ModifyInstanceAttribute", "iam:CreateUser", "s3:GetObject", "ec2:AuthorizeSecurityGroupIngress"])
    assert.equal(evaluate(START, { action: a, resource: "*" }), "implicitDeny", a);
});

test("budget stop: once attached, nothing can start", () => {
  assert.equal(may([...START, BUDGET_STOP], launch()), false);
  assert.equal(evaluate([...START, BUDGET_STOP], { action: "ec2:RunInstances", resource: ec2("instance/*") }), "explicitDeny");
});

test("control role: terminates only Burstdeck servers, never starts one", () => {
  const term = (tags) => evaluate(CONTROL, { action: "ec2:TerminateInstances", resource: ec2("instance/i-1"), context: tags });
  assert.equal(term({ "ec2:ResourceTag/burstdeck:managed": "true" }), "allowed");
  assert.equal(term({}), "implicitDeny");
  assert.equal(term({ "ec2:ResourceTag/burstdeck:managed": "false" }), "implicitDeny");
  assert.equal(may(CONTROL, launch()), false);
  for (const a of ["ec2:DescribeInstances", "ec2:DescribeSpotPriceHistory", "pricing:GetProducts", "servicequotas:GetServiceQuota", "ce:GetCostAndUsage"])
    assert.equal(evaluate(CONTROL, { action: a, resource: "*" }), "allowed", a);
  assert.equal(evaluate(CONTROL, { action: "s3:GetObject", resource: "arn:aws:s3:::bd-results/runs/x/status.json" }), "allowed");
  assert.equal(evaluate(CONTROL, { action: "s3:GetObject", resource: "arn:aws:s3:::other-bucket/runs/x" }), "implicitDeny");
  assert.equal(evaluate(CONTROL, { action: "s3:PutObject", resource: "arn:aws:s3:::bd-results/runs/x" }), "implicitDeny");
  assert.equal(evaluate(CONTROL, { action: "iam:SimulatePrincipalPolicy", resource: VALUES["StartRole.Arn"] }), "allowed");
  assert.equal(evaluate(CONTROL, { action: "iam:SimulatePrincipalPolicy", resource: `arn:aws:iam::${ACC}:role/admin` }), "implicitDeny");
  assert.equal(evaluate(CONTROL, { action: "iam:SimulatePrincipalPolicy", resource: `arn:aws:iam::${ACC}:role/bd-control` }), "allowed");
});

test("control role: may create the closed group in allowed regions, never open one", () => {
  const create = (region, tags = { "aws:RequestTag/burstdeck:sg": "bd-closed", "aws:RequestTag/burstdeck:managed": "true" }) => evaluateRequest(CONTROL, {
    action: "ec2:CreateSecurityGroup", context: { "aws:RequestedRegion": region },
    resources: [{ arn: ec2("security-group/*", region), context: tags }, { arn: ec2("vpc/vpc-1", region) }],
  }).allowed;
  for (const r of REGIONS) assert.equal(create(r), true, r);
  assert.equal(create("ap-south-1"), false, "outside the stack's regions");
  assert.equal(create(R, { "aws:RequestTag/burstdeck:managed": "true" }), false, "without the stack's group tag");
  assert.equal(create(R, { "aws:RequestTag/burstdeck:sg": "other-closed", "aws:RequestTag/burstdeck:managed": "true" }), false);
  const tag = (createAction) => evaluate(CONTROL, { action: "ec2:CreateTags", resource: ec2("security-group/sg-1"), context: createAction ? { "ec2:CreateAction": createAction } : {} });
  assert.equal(tag("CreateSecurityGroup"), "allowed");
  assert.equal(tag(null), "implicitDeny", "cannot re-tag an existing group into a Burstdeck group");
  for (const a of ["ec2:AuthorizeSecurityGroupIngress", "ec2:AuthorizeSecurityGroupEgress", "ec2:ModifySecurityGroupRules", "ec2:DeleteSecurityGroup", "ec2:RunInstances"])
    assert.equal(evaluate(CONTROL, { action: a, resource: "*" }), "implicitDeny", a);
});

test("server role: writes its results, reads and touches nothing else", () => {
  assert.equal(evaluate(SERVER, { action: "s3:PutObject", resource: "arn:aws:s3:::bd-results/runs/r/results.tar.gz" }), "allowed");
  assert.equal(evaluate(SERVER, { action: "s3:PutObject", resource: "arn:aws:s3:::bd-results/other" }), "implicitDeny");
  assert.equal(evaluate(SERVER, { action: "s3:GetObject", resource: "arn:aws:s3:::bd-results/runs/r/x" }), "implicitDeny");
  assert.equal(evaluate(SERVER, { action: "ec2:RunInstances", resource: "*" }), "implicitDeny");
});

test("trust: each role accepts only its own token from the panel", () => {
  const host = "deck.example.com";
  const assume = (role, ctx, action = "sts:AssumeRoleWithWebIdentity") => {
    const doc = trustOf(role);
    assert.equal(doc.Statement[0].Principal.Federated, VALUES.PanelIdentityProvider);
    return evaluate([{ Statement: doc.Statement.map((s) => ({ ...s, Resource: "*" })) }], { action, resource: "role", context: ctx });
  };
  const tok = (sub, aud = "sts.amazonaws.com") => ({ [`${host}:sub`]: sub, [`${host}:aud`]: aud });
  assert.equal(assume("StartRole", tok("burstdeck:start")), "allowed");
  assert.equal(assume("StartRole", tok("burstdeck:control")), "implicitDeny");
  assert.equal(assume("StartRole", tok("burstdeck:start", "other")), "implicitDeny");
  assert.equal(assume("ControlRole", tok("burstdeck:control")), "allowed");
  assert.equal(assume("ControlRole", tok("burstdeck:start")), "implicitDeny");
  assert.equal(assume("StartRole", { ...tok("burstdeck:start"), "aws:TagKeys": ["run", "type", "region"] }, "sts:TagSession"), "allowed");
  assert.equal(assume("StartRole", { ...tok("burstdeck:start"), "aws:TagKeys": ["run", "type", "admin"] }, "sts:TagSession"), "implicitDeny");
  assert.equal(assume("ControlRole", { ...tok("burstdeck:control"), "aws:TagKeys": ["run"] }, "sts:TagSession"), "implicitDeny");
  assert.equal(assume("WatchRole", tok("burstdeck:watch")), "allowed");
  assert.equal(assume("WatchRole", tok("burstdeck:control")), "implicitDeny");
  assert.equal(assume("ControlRole", tok("burstdeck:watch")), "implicitDeny");
  assert.equal(assume("StartRole", tok("burstdeck:watch")), "implicitDeny");
});

test("watch role: lists servers in the allowed regions, and can do nothing else", () => {
  const WATCH = inline("WatchRole");
  const ctx = (region) => ({ "aws:RequestedRegion": region });
  assert.equal(tpl.Resources.WatchRole.Condition, "CreateWatch", "only created when asked for");
  assert.equal(evaluate(WATCH, { action: "ec2:DescribeInstances", resource: "*", context: ctx("eu-north-1") }), "allowed");
  assert.equal(evaluate(WATCH, { action: "ec2:DescribeInstances", resource: "*", context: ctx("ap-south-1") }), "implicitDeny");
  for (const a of ["ec2:TerminateInstances", "ec2:StopInstances", "ec2:StartInstances", "ec2:RunInstances", "ec2:CreateTags", "ec2:ModifyInstanceAttribute",
    "ec2:GetConsoleOutput", "ssm:SendCommand", "s3:GetObject", "iam:PassRole", "sts:AssumeRole"]) {
    assert.equal(evaluate(WATCH, { action: a, resource: "*", context: ctx("eu-north-1") }), "implicitDeny", a);
  }
});

test("the evaluator refuses constructs it does not understand", () => {
  assert.throws(() => evaluate([{ Statement: [{ Effect: "Allow", Action: "*", Resource: "*", Condition: { DateGreaterThan: { "aws:CurrentTime": "x" } } }] }], { action: "a", resource: "r" }));
  assert.throws(() => evaluate([{ Statement: [{ Effect: "Allow", NotAction: "x", Resource: "*" }] }], { action: "a", resource: "r" }));
});

test("private code: the start role writes only this run's archive, and never reads, lists or deletes", () => {
  const as = (action, key, run = RUN) => evaluate(START, { action, resource: `arn:aws:s3:::bd-results/${key}`, context: { "aws:PrincipalTag/run": run } });
  assert.equal(as("s3:PutObject", `code/${RUN}-0123456789abcdef0123456789abcdef.tar.gz`), "allowed");
  assert.equal(as("s3:AbortMultipartUpload", `code/${RUN}-0123456789abcdef0123456789abcdef.tar.gz`), "allowed");
  assert.notEqual(as("s3:PutObject", "code/otherrun99-0123.tar.gz"), "allowed", "not under another run's name");
  assert.notEqual(as("s3:PutObject", `runs/${RUN}/results.tar.gz`), "allowed", "not into the results");
  assert.notEqual(evaluate(START, { action: "s3:PutObject", resource: `arn:aws:s3:::bd-results/code/${RUN}-x.tar.gz`, context: {} }), "allowed", "not without the run tag");
  for (const a of ["s3:GetObject", "s3:DeleteObject", "s3:ListBucket"]) assert.notEqual(as(a, `code/${RUN}-x.tar.gz`), "allowed", a);
});

test("private code: the server reads an archive by its exact name but cannot list the bucket; the control role cannot write code", () => {
  assert.equal(evaluate(SERVER, { action: "s3:GetObject", resource: "arn:aws:s3:::bd-results/code/run0001abc-0123.tar.gz" }), "allowed");
  assert.notEqual(evaluate(SERVER, { action: "s3:ListBucket", resource: "arn:aws:s3:::bd-results" }), "allowed");
  assert.notEqual(evaluate(SERVER, { action: "s3:PutObject", resource: "arn:aws:s3:::bd-results/code/run0001abc-0123.tar.gz" }), "allowed");
  assert.notEqual(evaluate(SERVER, { action: "s3:GetObject", resource: "arn:aws:s3:::bd-results/runs/run0001abc/results.tar.gz" }), "allowed");
  for (const a of ["s3:PutObject", "s3:GetObject", "s3:DeleteObject"]) assert.notEqual(evaluate(CONTROL, { action: a, resource: "arn:aws:s3:::bd-results/code/run0001abc-0123.tar.gz" }), "allowed", a);
});

test("private code: archives expire after one day, unfinished uploads too", () => {
  const rules = tpl.Resources.ResultsBucket.Properties.LifecycleConfiguration.Rules;
  assert.deepEqual(rules.find((r) => r.Id === "expire-code"), { Id: "expire-code", Status: "Enabled", Prefix: "code/", ExpirationInDays: 1 });
  assert.equal(rules.find((r) => r.Id === "abort-uploads").AbortIncompleteMultipartUpload.DaysAfterInitiation, 1);
  assert.equal(rules.find((r) => r.Id === "abort-uploads").Prefix, undefined, "for the whole bucket");
});

test("input files: the start role handles only this run's files; the server reads by exact name; nobody lists", () => {
  const as = (action, key, run = RUN) => evaluate(START, { action, resource: `arn:aws:s3:::bd-results/${key}`, context: { "aws:PrincipalTag/run": run } });
  const mine = `inputs/${RUN}-0123456789abcdef0123456789abcdef/data.csv`;
  for (const a of ["s3:PutObject", "s3:DeleteObject", "s3:AbortMultipartUpload"]) assert.equal(as(a, mine), "allowed", a);
  assert.notEqual(as("s3:GetObject", mine), "allowed", "the panel does not read the files back");
  const list = (prefix, run = RUN) => evaluate(START, { action: "s3:ListBucket", resource: "arn:aws:s3:::bd-results", context: { "aws:PrincipalTag/run": run, "s3:prefix": prefix } });
  assert.equal(list(`inputs/${RUN}-0123456789abcdef0123456789abcdef/`), "allowed");
  for (const p of ["inputs/", "", "runs/", `inputs/otherrun99-0123/`, "code/"]) assert.notEqual(list(p), "allowed", `list ${p || "(all)"}`);
  for (const a of ["s3:PutObject", "s3:DeleteObject"]) assert.notEqual(as(a, "inputs/otherrun99-0123/data.csv"), "allowed", `${a} on another run`);
  assert.notEqual(evaluate(START, { action: "s3:PutObject", resource: `arn:aws:s3:::bd-results/${mine}`, context: {} }), "allowed", "not without the run tag");
  assert.notEqual(as("s3:GetObject", `runs/${RUN}/results.tar.gz`), "allowed", "no reading of results");
  assert.equal(evaluate(SERVER, { action: "s3:GetObject", resource: `arn:aws:s3:::bd-results/${mine}` }), "allowed");
  for (const a of ["s3:PutObject", "s3:DeleteObject"]) assert.notEqual(evaluate(SERVER, { action: a, resource: `arn:aws:s3:::bd-results/${mine}` }), "allowed", a);
  assert.notEqual(evaluate(SERVER, { action: "s3:ListBucket", resource: "arn:aws:s3:::bd-results" }), "allowed");
});

test("budget in the main stack: conditions within CloudFormation's limits, never claimed by both stack and panel", async () => {
  const { template, BUDGET_REGIONS } = await import("../infra/template.mjs");
  const t = template();
  for (const [name, c] of Object.entries(t.Conditions)) {
    const op = Object.keys(c)[0];
    if (op === "Fn::Or" || op === "Fn::And") assert.ok(c[op].length >= 2 && c[op].length <= 10, `${name}: ${c[op].length} conditions`);
  }
  const regions = [...t.Conditions.BudgetRegionsA["Fn::Or"], ...t.Conditions.BudgetRegionsB["Fn::Or"]].map((e) => e["Fn::Equals"][1]);
  assert.deepEqual(regions.sort(), [...BUDGET_REGIONS].sort());
  assert.ok(!regions.includes("eu-north-1"), "CloudFormation has no budgets in Stockholm");
  assert.equal(t.Resources.MonthlyBudget.Condition, "StackBudget");
  assert.equal(t.Resources.BudgetStopAction.Condition, "StackBudget");
  assert.deepEqual(t.Conditions.StackBudget["Fn::And"].at(-1), { "Fn::Not": [{ Condition: "PanelBudget" }] }, "no stack budget when the panel manages it");
  assert.equal(t.Resources.BudgetAdminRole.Condition, "PanelBudget");
  assert.equal(t.Parameters.PanelManagesBudget.Default, "No");
  assert.ok(t.Rules.BudgetNeedsEmail, "an amount without an email is stopped in the form");
});

test("budget admin role: only this budget, only passing the stop role to AWS Budgets, nothing else", async () => {
  const { budgetAdminPolicy } = await import("../infra/template.mjs");
  const P = inline("BudgetAdminRole");
  void budgetAdminPolicy;
  const budget = `arn:aws:budgets::${ACC}:budget/bd-monthly`;
  for (const a of ["budgets:ModifyBudget", "budgets:ViewBudget", "budgets:TagResource", "budgets:ListTagsForResource"]) assert.equal(evaluate(P, { action: a, resource: budget }), "allowed", a);
  assert.notEqual(evaluate(P, { action: "budgets:ModifyBudget", resource: `arn:aws:budgets::${ACC}:budget/other` }), "allowed", "other budgets");
  assert.equal(evaluate(P, { action: "budgets:CreateBudgetAction", resource: `${budget}/action/x` }), "allowed");
  for (const a of ["budgets:DeleteBudgetAction", "budgets:UpdateBudgetAction", "budgets:ExecuteBudgetAction"]) assert.notEqual(evaluate(P, { action: a, resource: `${budget}/action/x` }), "allowed", a);
  const pass = (service) => evaluate(P, { action: "iam:PassRole", resource: `arn:aws:iam::${ACC}:role/bd-budget-action`, context: { "iam:PassedToService": service } });
  assert.equal(pass("budgets.amazonaws.com"), "allowed");
  assert.notEqual(pass("ec2.amazonaws.com"), "allowed");
  assert.notEqual(evaluate(P, { action: "iam:PassRole", resource: `arn:aws:iam::${ACC}:role/bd-start`, context: { "iam:PassedToService": "budgets.amazonaws.com" } }), "allowed");
});
