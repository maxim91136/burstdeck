// The CloudFormation template that sets up Burstdeck in a person's own AWS account, built from the catalog.
// Output: infra/burstdeck.json (generated, checked in, linted in CI).
//
// What it creates, and nothing else:
//   - the panel as an OpenID Connect identity provider (no access keys anywhere)
//   - "start" role: may launch only catalog types, only the exact type, run and region the panel approved
//     (they arrive as session tags inside the signed token), only in the regions chosen here, only tagged,
//     only with IMDSv2, only Ubuntu, only behind a Burstdeck security group
//   - "control" role: read prices, quotas, costs and results; terminate only Burstdeck servers; create the
//     closed Burstdeck security group (no inbound rules, it cannot add any) once per allowed region
//   - "server" role: write results to its own bucket, nothing else
//   - a private, encrypted results bucket that expires old runs
//   - the pieces of the cost guard: the block policy and the role AWS Budgets uses to attach it. The budget
//     itself is in budgetTemplate() below, because CloudFormation does not offer budgets in every region.
//   - optionally the Spot service-linked role
import { TYPE_NAMES, LIMITS } from "../src/shared/catalog.js";

export const CANONICAL_OWNERS = ["099720109477", "amazon"]; // see Pitfall 2 in docs: Canonical images report "amazon"
import { AUDIENCE, SUB, TAG, START_TAGS, DEFAULT_REGIONS, BUDGET_REGIONS, BUDGET_TAG } from "./constants.js";
export { AUDIENCE, SUB, TAG, START_TAGS, DEFAULT_REGIONS, BUDGET_REGIONS, BUDGET_TAG };
export const UBUNTU_PARAMS = ["amd64", "arm64"].map((a) => `/aws/service/canonical/ubuntu/server/24.04/stable/current/${a}/hvm/ebs-gp3/ami-id`);

const arn = (service, resource, { region = true, account = true } = {}) => ({
  "Fn::Sub": `arn:\${AWS::Partition}:${service}:${region === "any" ? "*" : region ? "${AWS::Region}" : ""}:${account ? "${AWS::AccountId}" : ""}:${resource}`,
});
// Servers may run in any of the allowed regions, so EC2 resources are matched in every region and the
// region itself is pinned by conditions (aws:RequestedRegion).
const ec2 = (r) => arn("ec2", r, { region: "any" });
const ALLOWED_REGIONS = { Ref: "Regions" };

/** The permission policy of the start role. Exported for the policy tests. */
export function startPolicy() {
  return {
    Version: "2012-10-17",
    Statement: [
      {
        Sid: "LaunchOnlyTheApprovedTypeForTheApprovedRun",
        Effect: "Allow",
        Action: "ec2:RunInstances",
        Resource: ec2("instance/*"),
        Condition: {
          StringEquals: {
            "ec2:InstanceType": "${aws:PrincipalTag/type}",
            "aws:RequestedRegion": "${aws:PrincipalTag/region}",
            [`aws:RequestTag/${TAG.run}`]: "${aws:PrincipalTag/run}",
            [`aws:RequestTag/${TAG.managed}`]: "true",
            "ec2:MetadataHttpTokens": "required",
          },
        },
      },
      {
        Sid: "NeverOutsideTheAllowedRegions",
        Effect: "Deny",
        Action: "ec2:RunInstances",
        Resource: "*",
        Condition: { StringNotEquals: { "aws:RequestedRegion": ALLOWED_REGIONS } },
      },
      {
        Sid: "NeverATypeOutsideTheCatalog",
        Effect: "Deny",
        Action: "ec2:RunInstances",
        Resource: ec2("instance/*"),
        Condition: { StringNotEquals: { "ec2:InstanceType": TYPE_NAMES } },
      },
      {
        Sid: "DiskOnlyTaggedAndWithinTheLimit",
        Effect: "Allow",
        Action: "ec2:RunInstances",
        Resource: ec2("volume/*"),
        Condition: {
          StringEquals: { [`aws:RequestTag/${TAG.run}`]: "${aws:PrincipalTag/run}" },
          NumericLessThanEquals: { "ec2:VolumeSize": String(LIMITS.maxDiskGiB) },
        },
      },
      {
        Sid: "OnlyOfficialUbuntuImages",
        Effect: "Allow",
        Action: "ec2:RunInstances",
        Resource: arn("ec2", "image/*", { region: "any", account: false }),
        Condition: { StringEquals: { "ec2:Owner": CANONICAL_OWNERS } },
      },
      {
        Sid: "NetworkInTheDefaultVpc",
        Effect: "Allow",
        Action: "ec2:RunInstances",
        Resource: [ec2("subnet/*"), ec2("network-interface/*")],
      },
      {
        Sid: "OnlyBehindTheClosedBurstdeckSecurityGroup",
        Effect: "Allow",
        Action: "ec2:RunInstances",
        Resource: ec2("security-group/*"),
        Condition: { StringEquals: { [`ec2:ResourceTag/${TAG.sg}`]: { "Fn::Sub": "${AWS::StackName}-closed" } } },
      },
      {
        Sid: "SpotRequestOnlyForTheApprovedRun",
        Effect: "Allow",
        Action: "ec2:RunInstances",
        Resource: ec2("spot-instances-request/*"),
        Condition: { StringEquals: { [`aws:RequestTag/${TAG.run}`]: "${aws:PrincipalTag/run}" } },
      },
      {
        Sid: "TagsOnlyWhileLaunching",
        Effect: "Allow",
        Action: "ec2:CreateTags",
        Resource: [ec2("instance/*"), ec2("volume/*"), ec2("spot-instances-request/*")],
        Condition: { StringEquals: { "ec2:CreateAction": "RunInstances" } },
      },
      {
        Sid: "HandOnlyTheServerRoleToEC2",
        Effect: "Allow",
        Action: "iam:PassRole",
        Resource: { "Fn::GetAtt": ["ServerRole", "Arn"] },
        Condition: { StringEquals: { "iam:PassedToService": "ec2.amazonaws.com" } },
      },
      {
        Sid: "LookUpTheCurrentUbuntuImage",
        Effect: "Allow",
        Action: "ssm:GetParameter",
        Resource: UBUNTU_PARAMS.map((p) => arn("ssm", `parameter${p}`, { region: "any", account: false })),
      },
      {
        // Private code: at approval the panel puts the archive of exactly this run's commit into the bucket.
        // Only under this run's own name (the run id from the token), only writing: no reading, listing or deleting.
        Sid: "PutCodeOfThisRunOnly",
        Effect: "Allow",
        Action: ["s3:PutObject", "s3:AbortMultipartUpload"],
        Resource: { "Fn::Sub": "\${ResultsBucket.Arn}/code/\${!aws:PrincipalTag/run}-*" },
      },
      {
        // Input files of exactly this run: put and remove. Nothing of other runs, and no reading.
        Sid: "InputsOfThisRunOnly",
        Effect: "Allow",
        Action: ["s3:PutObject", "s3:DeleteObject", "s3:AbortMultipartUpload"],
        Resource: { "Fn::Sub": "\${ResultsBucket.Arn}/inputs/\${!aws:PrincipalTag/run}-*" },
      },
      {
        // Before a start: are this run's files still there? One listing instead of one request per file (Cloudflare
        // allows 50 subrequests per request on the free plan). Only names under this run's own prefix.
        Sid: "ListInputsOfThisRunOnly",
        Effect: "Allow",
        Action: "s3:ListBucket",
        Resource: { "Fn::GetAtt": ["ResultsBucket", "Arn"] },
        Condition: { StringLike: { "s3:prefix": "inputs/\${aws:PrincipalTag/run}-*" } },
      },
    ],
  };
}

export function controlPolicy() {
  return {
    Version: "2012-10-17",
    Statement: [
      {
        Sid: "TerminateOnlyBurstdeckServers",
        Effect: "Allow",
        Action: "ec2:TerminateInstances",
        Resource: ec2("instance/*"),
        Condition: { StringEquals: { [`ec2:ResourceTag/${TAG.managed}`]: "true" } },
      },
      {
        Sid: "ReadServersPricesQuotasCosts",
        Effect: "Allow",
        Action: [
          "ec2:DescribeInstances", "ec2:DescribeSpotPriceHistory", "ec2:DescribeVpcs", "ec2:DescribeInstanceTypeOfferings", "ec2:DescribeSecurityGroups",
          "pricing:GetProducts", "servicequotas:GetServiceQuota", "ce:GetCostAndUsage",
        ],
        Resource: "*",
      },
      {
        // The only network change the panel can make: a security group without any inbound rule, in an
        // allowed region, marked as Burstdeck's. It cannot add rules to it or to any other group.
        Sid: "CreateTheClosedSecurityGroup",
        Effect: "Allow",
        Action: "ec2:CreateSecurityGroup",
        Resource: ec2("security-group/*"),
        Condition: {
          StringEquals: {
            "aws:RequestedRegion": ALLOWED_REGIONS,
            [`aws:RequestTag/${TAG.sg}`]: { "Fn::Sub": "${AWS::StackName}-closed" },
            [`aws:RequestTag/${TAG.managed}`]: "true",
          },
        },
      },
      {
        Sid: "CreateTheClosedSecurityGroupInTheDefaultVpc",
        Effect: "Allow",
        Action: "ec2:CreateSecurityGroup",
        Resource: ec2("vpc/*"),
        Condition: { StringEquals: { "aws:RequestedRegion": ALLOWED_REGIONS } },
      },
      {
        Sid: "TagTheSecurityGroupOnlyWhileCreatingIt",
        Effect: "Allow",
        Action: "ec2:CreateTags",
        Resource: ec2("security-group/*"),
        Condition: { StringEquals: { "ec2:CreateAction": "CreateSecurityGroup" } },
      },
      {
        Sid: "ReadResults",
        Effect: "Allow",
        Action: "s3:GetObject",
        Resource: { "Fn::Sub": "${ResultsBucket.Arn}/runs/*" },
      },
      {
        Sid: "ListResults",
        Effect: "Allow",
        Action: "s3:ListBucket",
        Resource: { "Fn::GetAtt": ["ResultsBucket", "Arn"] },
      },
      {
        Sid: "SetupCheckSpotRoleExists",
        Effect: "Allow",
        Action: "iam:GetRole",
        Resource: arn("iam", "role/aws-service-role/spot.amazonaws.com/AWSServiceRoleForEC2Spot", { region: false }),
      },
      {
        Sid: "SetupCheckSimulateOwnRoles",
        Effect: "Allow",
        Action: "iam:SimulatePrincipalPolicy",
        // The control role's own ARN is written out: a role cannot refer to itself with GetAtt.
        Resource: [{ "Fn::GetAtt": ["StartRole", "Arn"] }, arn("iam", "role/${AWS::StackName}-control", { region: false })],
      },
      {
        Sid: "SetupCheckBudget",
        Effect: "Allow",
        Action: ["budgets:ViewBudget", "budgets:DescribeBudgetActionsForBudget"],
        Resource: [arn("budgets", "budget/${AWS::StackName}-monthly", { region: false }), arn("budgets", "budget/${AWS::StackName}-monthly/action/*", { region: false })],
      },
    ],
  };
}

export function serverPolicy() {
  return {
    Version: "2012-10-17",
    Statement: [
      { Sid: "WriteOwnResults", Effect: "Allow", Action: "s3:PutObject", Resource: { "Fn::Sub": "${ResultsBucket.Arn}/runs/*" } },
      // Private code: the server fetches its archive by its exact, unguessable name. No ListBucket anywhere.
      { Sid: "ReadCodeByExactName", Effect: "Allow", Action: "s3:GetObject", Resource: { "Fn::Sub": "${ResultsBucket.Arn}/code/*" } },
      { Sid: "ReadInputsByExactName", Effect: "Allow", Action: "s3:GetObject", Resource: { "Fn::Sub": "${ResultsBucket.Arn}/inputs/*" } },
    ],
  };
}

// CloudFormation cannot compute a map key, so the trust condition is written with Fn::Sub on the whole document.
function trustDocument(sub, tags) {
  const doc = {
    Version: "2012-10-17",
    Statement: [
      {
        Effect: "Allow",
        Principal: { Federated: "__PROVIDER__" },
        Action: tags ? ["sts:AssumeRoleWithWebIdentity", "sts:TagSession"] : ["sts:AssumeRoleWithWebIdentity"],
        Condition: {
          StringEquals: { "__HOST__:aud": AUDIENCE, "__HOST__:sub": sub },
          ...(tags ? { "ForAllValues:StringEquals": { "aws:TagKeys": [...START_TAGS] } } : {}),
        },
      },
    ],
  };
  const text = JSON.stringify(doc).replaceAll("__PROVIDER__", "${PanelIdentityProvider}").replaceAll("__HOST__", "${PanelHost}");
  return { "Fn::Sub": [text, { PanelHost: { "Fn::Select": [1, { "Fn::Split": ["https://", { Ref: "PanelUrl" }] }] } }] };
}

/** Read only: list servers in the allowed regions. EC2 cannot narrow DescribeInstances to a tag; the panel filters. */
export function watchPolicy() {
  return {
    Version: "2012-10-17",
    Statement: [{
      Sid: "ListServersOnly", Effect: "Allow", Action: "ec2:DescribeInstances", Resource: "*",
      Condition: { StringEquals: { "aws:RequestedRegion": ALLOWED_REGIONS } },
    }],
  };
}

export function budgetDenyPolicy() {
  return {
    Version: "2012-10-17",
    Statement: [{ Sid: "BudgetReachedNoNewServers", Effect: "Deny", Action: ["ec2:RunInstances", "ec2:RequestSpotInstances"], Resource: "*" }],
  };
}

/**
 * Only with PanelManagesBudget = Yes: what the panel may do to this one budget, in a role it takes only for that.
 * AWS has a single write right for budgets (budgets:ModifyBudget), which also covers deleting one. So with Yes a
 * faulty or misused panel could raise or delete the budget; the stack says so where the choice is made.
 */
export function budgetAdminPolicy() {
  const budget = arn("budgets", "budget/${AWS::StackName}-monthly", { region: false });
  return {
    Version: "2012-10-17",
    Statement: [
      { Sid: "ThisBudgetOnly", Effect: "Allow", Action: ["budgets:ViewBudget", "budgets:ModifyBudget", "budgets:TagResource", "budgets:ListTagsForResource"], Resource: budget },
      { Sid: "AddTheStopOnce", Effect: "Allow", Action: ["budgets:CreateBudgetAction", "budgets:DescribeBudgetAction", "budgets:DescribeBudgetActionsForBudget"],
        Resource: [budget, arn("budgets", "budget/${AWS::StackName}-monthly/action/*", { region: false })] },
      { Sid: "HandTheStopRoleToBudgetsOnly", Effect: "Allow", Action: "iam:PassRole", Resource: { "Fn::GetAtt": ["BudgetActionRole", "Arn"] },
        Condition: { StringEquals: { "iam:PassedToService": "budgets.amazonaws.com" } } },
    ],
  };
}

/** The monthly budget and its stop, shared by the main stack (where CloudFormation can) and the small budget stack. */
function budgetResources({ name, usd, email, actionRole, stopPolicy, startRole, condition }) {
  const cond = condition ? { Condition: condition } : {};
  return {
    MonthlyBudget: {
      Type: "AWS::Budgets::Budget", ...cond,
      Properties: {
        Budget: {
          BudgetName: name, BudgetType: "COST", TimeUnit: "MONTHLY",
          BudgetLimit: { Amount: usd, Unit: "USD" },
          // Gross cost: credits do not hide spending from the guard.
          CostTypes: { IncludeCredit: false, IncludeRefund: false },
        },
        NotificationsWithSubscribers: [50, 80, 100].map((t) => ({
          Notification: { NotificationType: "ACTUAL", ComparisonOperator: "GREATER_THAN", Threshold: t, ThresholdType: "PERCENTAGE" },
          Subscribers: [{ SubscriptionType: "EMAIL", Address: email }],
        })),
      },
    },
    BudgetStopAction: {
      Type: "AWS::Budgets::BudgetsAction", ...cond,
      Properties: {
        BudgetName: { Ref: "MonthlyBudget" },
        NotificationType: "ACTUAL",
        ActionType: "APPLY_IAM_POLICY",
        ActionThreshold: { Type: "PERCENTAGE", Value: 100 },
        ExecutionRoleArn: actionRole,
        ApprovalModel: "AUTOMATIC",
        Definition: { IamActionDefinition: { PolicyArn: stopPolicy, Roles: [startRole] } },
        Subscribers: [{ Type: "EMAIL", Address: email }],
      },
    },
  };
}

const eqRegion = (r) => ({ "Fn::Equals": [{ Ref: "AWS::Region" }, r] });

export function template() {
  const name = (suffix) => ({ "Fn::Sub": `\${AWS::StackName}-${suffix}` });
  const tags = [{ Key: TAG.managed, Value: "true" }];
  return {
    AWSTemplateFormatVersion: "2010-09-09",
    Description: "Burstdeck: start compute runs on this account from your phone. Price first, explicit approval, self-deleting servers, no access keys.",
    Metadata: {
      "AWS::CloudFormation::Interface": {
        ParameterGroups: [
          { Label: { default: "Your panel" }, Parameters: ["PanelUrl"] },
          { Label: { default: "Where servers may run" }, Parameters: ["Regions"] },
          { Label: { default: "Cost guard: monthly budget with emergency stop" }, Parameters: ["MonthlyBudgetUsd", "BudgetEmail", "PanelManagesBudget"] },
          { Label: { default: "Options" }, Parameters: ["ResultsRetentionDays", "CreateSpotServiceRole", "CreateWatchRole"] },
        ],
        ParameterLabels: {
          PanelUrl: { default: "Panel address (https://…, exactly as shown in your panel's setup screen)" },
          Regions: { default: "Regions where servers may start (comma separated). The panel picks the cheapest of them for each run. Results are always stored in this stack's region." },
          ResultsRetentionDays: { default: "Delete results after this many days" },
          CreateSpotServiceRole: { default: "Create the Spot service role? Choose No if this account has used Spot before." },
          CreateWatchRole: { default: "Show the other servers of this account in the panel, read only? The panel can then list servers, nothing else." },
          MonthlyBudgetUsd: { default: "Monthly budget in USD for this whole AWS account (AWS counts everything, not only Burstdeck). At 100 % no new server can start. 0 = no budget from this stack (for example if you already have one)." },
          BudgetEmail: { default: "Email for budget alerts at 50, 80 and 100 %. Needed when the budget is above 0." },
          PanelManagesBudget: { default: "Let the panel change this budget? Yes: you can set the amount and email in the panel, but a faulty or misused panel could then also raise or delete the budget and with it the emergency stop. No (recommended): the budget is set here and the panel cannot touch it." },
        },
      },
    },
    Parameters: {
      PanelUrl: { Type: "String", AllowedPattern: "^https://[a-z0-9.-]+$", ConstraintDescription: "https:// followed by the host name, no path, no trailing slash" },
      Regions: { Type: "CommaDelimitedList", Default: DEFAULT_REGIONS.join(",") },
      ResultsRetentionDays: { Type: "Number", Default: 30, MinValue: 1, MaxValue: 3650 },
      CreateSpotServiceRole: { Type: "String", AllowedValues: ["Yes", "No"], Default: "No" },
      CreateWatchRole: { Type: "String", AllowedValues: ["Yes", "No"], Default: "No" },
      MonthlyBudgetUsd: { Type: "Number", Default: 0, MinValue: 0, MaxValue: 100000 },
      BudgetEmail: { Type: "String", Default: "", AllowedPattern: "^$|^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$", ConstraintDescription: "an email address, or empty" },
      PanelManagesBudget: { Type: "String", AllowedValues: ["Yes", "No"], Default: "No" },
    },
    // Checked in the AWS form before anything is created.
    Rules: {
      BudgetNeedsEmail: {
        RuleCondition: { "Fn::Not": [{ "Fn::Equals": [{ Ref: "MonthlyBudgetUsd" }, "0"] }] },
        Assertions: [{ Assert: { "Fn::Not": [{ "Fn::Equals": [{ Ref: "BudgetEmail" }, ""] }] }, AssertDescription: "A budget above 0 needs an email address for its alerts." }],
      },
    },
    Conditions: {
      CreateSpot: { "Fn::Equals": [{ Ref: "CreateSpotServiceRole" }, "Yes"] },
      CreateWatch: { "Fn::Equals": [{ Ref: "CreateWatchRole" }, "Yes"] },
      // Fn::Or takes at most 10 conditions: the 15 regions in two groups.
      BudgetRegionsA: { "Fn::Or": BUDGET_REGIONS.slice(0, 8).map(eqRegion) },
      BudgetRegionsB: { "Fn::Or": BUDGET_REGIONS.slice(8).map(eqRegion) },
      CanBudgetHere: { "Fn::Or": [{ Condition: "BudgetRegionsA" }, { Condition: "BudgetRegionsB" }] },
      HasBudgetAmount: { "Fn::Not": [{ "Fn::Equals": [{ Ref: "MonthlyBudgetUsd" }, "0"] }] },
      HasBudgetEmail: { "Fn::Not": [{ "Fn::Equals": [{ Ref: "BudgetEmail" }, ""] }] },
      PanelBudget: { "Fn::Equals": [{ Ref: "PanelManagesBudget" }, "Yes"] },
      // The stack keeps the budget only when the panel does not manage it: never a budget both claim.
      StackBudget: { "Fn::And": [{ Condition: "CanBudgetHere" }, { Condition: "HasBudgetAmount" }, { Condition: "HasBudgetEmail" }, { "Fn::Not": [{ Condition: "PanelBudget" }] }] },
    },
    Resources: {
      PanelIdentityProvider: {
        Type: "AWS::IAM::OIDCProvider",
        Properties: { Url: { Ref: "PanelUrl" }, ClientIdList: [AUDIENCE] },
      },
      ResultsBucket: {
        Type: "AWS::S3::Bucket",
        DeletionPolicy: "Retain",
        UpdateReplacePolicy: "Retain",
        Properties: {
          PublicAccessBlockConfiguration: { BlockPublicAcls: true, BlockPublicPolicy: true, IgnorePublicAcls: true, RestrictPublicBuckets: true },
          OwnershipControls: { Rules: [{ ObjectOwnership: "BucketOwnerEnforced" }] },
          BucketEncryption: { ServerSideEncryptionConfiguration: [{ ServerSideEncryptionByDefault: { SSEAlgorithm: "AES256" } }] },
          LifecycleConfiguration: {
            Rules: [
              { Id: "expire-runs", Status: "Enabled", Prefix: "runs/", ExpirationInDays: { Ref: "ResultsRetentionDays" } },
              { Id: "expire-code", Status: "Enabled", Prefix: "code/", ExpirationInDays: 1 },
              { Id: "expire-inputs", Status: "Enabled", Prefix: "inputs/", ExpirationInDays: 3 },
              { Id: "abort-uploads", Status: "Enabled", AbortIncompleteMultipartUpload: { DaysAfterInitiation: 1 } },
            ],
          },
          Tags: tags,
        },
      },
      ResultsBucketPolicy: {
        Type: "AWS::S3::BucketPolicy",
        Properties: {
          Bucket: { Ref: "ResultsBucket" },
          PolicyDocument: {
            Version: "2012-10-17",
            Statement: [{
              Sid: "TlsOnly", Effect: "Deny", Principal: "*", Action: "s3:*",
              Resource: [{ "Fn::GetAtt": ["ResultsBucket", "Arn"] }, { "Fn::Sub": "${ResultsBucket.Arn}/*" }],
              Condition: { Bool: { "aws:SecureTransport": "false" } },
            }],
          },
        },
      },
      ServerRole: {
        Type: "AWS::IAM::Role",
        Properties: {
          RoleName: name("server"),
          AssumeRolePolicyDocument: { Version: "2012-10-17", Statement: [{ Effect: "Allow", Principal: { Service: "ec2.amazonaws.com" }, Action: "sts:AssumeRole" }] },
          Policies: [{ PolicyName: "results", PolicyDocument: serverPolicy() }],
          Tags: tags,
        },
      },
      ServerInstanceProfile: {
        Type: "AWS::IAM::InstanceProfile",
        Properties: { InstanceProfileName: name("server"), Roles: [{ Ref: "ServerRole" }] },
      },
      StartRole: {
        Type: "AWS::IAM::Role",
        Properties: {
          RoleName: name("start"),
          MaxSessionDuration: 3600,
          AssumeRolePolicyDocument: trustDocument(SUB.start, true),
          Policies: [{ PolicyName: "start", PolicyDocument: startPolicy() }],
          Tags: tags,
        },
      },
      ControlRole: {
        Type: "AWS::IAM::Role",
        Properties: {
          RoleName: name("control"),
          MaxSessionDuration: 3600,
          AssumeRolePolicyDocument: trustDocument(SUB.control, false),
          Policies: [{ PolicyName: "control", PolicyDocument: controlPolicy() }],
          Tags: tags,
        },
      },
      WatchRole: {
        Type: "AWS::IAM::Role",
        Condition: "CreateWatch",
        Properties: {
          RoleName: name("watch"),
          MaxSessionDuration: 3600,
          AssumeRolePolicyDocument: trustDocument(SUB.watch, false),
          Policies: [{ PolicyName: "watch", PolicyDocument: watchPolicy() }],
          Tags: tags,
        },
      },
      BudgetDenyPolicy: {
        Type: "AWS::IAM::ManagedPolicy",
        Properties: { ManagedPolicyName: name("budget-stop"), Description: "Attached to the start role by AWS Budgets at 100 %.", PolicyDocument: budgetDenyPolicy() },
      },
      BudgetActionRole: {
        Type: "AWS::IAM::Role",
        Properties: {
          RoleName: name("budget-action"),
          AssumeRolePolicyDocument: { Version: "2012-10-17", Statement: [{ Effect: "Allow", Principal: { Service: "budgets.amazonaws.com" }, Action: "sts:AssumeRole" }] },
          Policies: [{
            PolicyName: "attach-stop-to-start-role",
            PolicyDocument: {
              Version: "2012-10-17",
              Statement: [{
                Effect: "Allow", Action: ["iam:AttachRolePolicy", "iam:DetachRolePolicy"],
                Resource: { "Fn::GetAtt": ["StartRole", "Arn"] },
                Condition: { ArnEquals: { "iam:PolicyARN": { Ref: "BudgetDenyPolicy" } } },
              }],
            },
          }],
          Tags: tags,
        },
      },
      BudgetAdminRole: {
        Type: "AWS::IAM::Role",
        Condition: "PanelBudget",
        Properties: {
          RoleName: name("budget-admin"),
          MaxSessionDuration: 3600,
          AssumeRolePolicyDocument: trustDocument(SUB.budget, false),
          Policies: [{ PolicyName: "this-budget", PolicyDocument: budgetAdminPolicy() }],
          Tags: tags,
        },
      },
      ...budgetResources({
        name: name("monthly"), usd: { Ref: "MonthlyBudgetUsd" }, email: { Ref: "BudgetEmail" }, condition: "StackBudget",
        actionRole: { "Fn::GetAtt": ["BudgetActionRole", "Arn"] }, stopPolicy: { Ref: "BudgetDenyPolicy" }, startRole: { Ref: "StartRole" },
      }),
      SpotServiceRole: {
        Type: "AWS::IAM::ServiceLinkedRole",
        Condition: "CreateSpot",
        Properties: { AWSServiceName: "spot.amazonaws.com", Description: "Lets EC2 launch Spot servers (one per account)." },
      },
    },
    Outputs: {
      PanelConnection: {
        Description: "Paste this whole line into your panel's setup screen.",
        Value: {
          "Fn::Sub": [
            "region=${AWS::Region};regions=${AllowedRegions};start=${StartArn};control=${ControlArn};bucket=${ResultsBucket};profile=${ProfileArn};budget=${AWS::StackName}-monthly;stack=${AWS::StackName};budgetHere=${BudgetHere};budgetAdmin=${BudgetAdmin};budgetUsd=${MonthlyBudgetUsd};budgetEmail=${BudgetEmail}",
            {
              // stack: this stack keeps the budget. skipped: the region could, but no amount or the panel manages it.
              // unsupported-region: CloudFormation has no budgets here; the setup offers the small template or the panel.
              BudgetHere: { "Fn::If": ["StackBudget", "stack", { "Fn::If": ["CanBudgetHere", "skipped", "unsupported-region"] }] },
              BudgetAdmin: { "Fn::If": ["PanelBudget", { "Fn::GetAtt": ["BudgetAdminRole", "Arn"] }, "none"] },
              AllowedRegions: { "Fn::Join": [",", { Ref: "Regions" }] },
              StartArn: { "Fn::GetAtt": ["StartRole", "Arn"] }, ControlArn: { "Fn::GetAtt": ["ControlRole", "Arn"] }, ProfileArn: { "Fn::GetAtt": ["ServerInstanceProfile", "Arn"] },
            },
          ],
        },
      },
    },
  };
}

/**
 * The monthly budget with its emergency stop, as a second, small template. CloudFormation offers budgets
 * only in some regions; where it does not, the same budget is created in the AWS Budgets console (the
 * guide says how). Names follow the main stack, so this template needs only that stack's name.
 */
export function budgetTemplate() {
  const role = (suffix) => ({ "Fn::Sub": `arn:\${AWS::Partition}:iam::\${AWS::AccountId}:role/\${BurstdeckStack}-${suffix}` });
  return {
    AWSTemplateFormatVersion: "2010-09-09",
    Description: "Burstdeck cost guard: a monthly budget for this AWS account that blocks new Burstdeck starts at 100 %.",
    Metadata: {
      "AWS::CloudFormation::Interface": {
        ParameterLabels: {
          BurstdeckStack: { default: "Name of your Burstdeck stack" },
          MonthlyBudgetUsd: { default: "Monthly budget in USD for this whole AWS account (AWS counts everything, not only Burstdeck). At 100 % no new server can start." },
          BudgetEmail: { default: "Email for budget alerts (50, 80, 100 %)." },
        },
      },
    },
    Parameters: {
      BurstdeckStack: { Type: "String", Default: "burstdeck", AllowedPattern: "^[A-Za-z][A-Za-z0-9-]{0,127}$" },
      MonthlyBudgetUsd: { Type: "Number", Default: 20, MinValue: 1, MaxValue: 100000 },
      BudgetEmail: { Type: "String", AllowedPattern: "^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$", ConstraintDescription: "an email address" },
    },
    Resources: budgetResources({
      name: { "Fn::Sub": "${BurstdeckStack}-monthly" }, usd: { Ref: "MonthlyBudgetUsd" }, email: { Ref: "BudgetEmail" },
      actionRole: role("budget-action"),
      stopPolicy: { "Fn::Sub": "arn:${AWS::Partition}:iam::${AWS::AccountId}:policy/${BurstdeckStack}-budget-stop" },
      startRole: { "Fn::Sub": "${BurstdeckStack}-start" },
    }),
  };
}
