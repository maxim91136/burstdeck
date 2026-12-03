// The CloudFormation template that sets up Burstdeck in a person's own AWS account, built from the catalog.
// Output: infra/burstdeck.json (generated, checked in, linted in CI).
//
// What it creates, and nothing else:
//   - the panel as an OpenID Connect identity provider (no access keys anywhere)
//   - "start" role: may launch only catalog types, only the exact type and run the panel approved
//     (both arrive as session tags inside the signed token), only tagged, only with IMDSv2, only Ubuntu
//   - "control" role: read prices, quotas, costs and results; terminate only Burstdeck servers
//   - "server" role: write results to its own bucket, nothing else
//   - a security group with no inbound rules (no SSH, nothing listens)
//   - a private, encrypted results bucket that expires old runs
//   - a monthly budget that blocks new starts at 100 % (running servers stop at their own limit)
//   - optionally the Spot service-linked role
import { TYPE_NAMES, LIMITS } from "../src/shared/catalog.js";

export const CANONICAL_OWNERS = ["099720109477", "amazon"]; // see Pitfall 2 in docs: Canonical images report "amazon"
export const TAG = { managed: "burstdeck:managed", run: "burstdeck:run" };
export const SUB = { start: "burstdeck:start", control: "burstdeck:control" };
export const AUDIENCE = "sts.amazonaws.com";
export const UBUNTU_PARAMS = ["amd64", "arm64"].map((a) => `/aws/service/canonical/ubuntu/server/24.04/stable/current/${a}/hvm/ebs-gp3/ami-id`);

const arn = (service, resource, { region = true, account = true } = {}) => ({
  "Fn::Sub": `arn:\${AWS::Partition}:${service}:${region ? "${AWS::Region}" : ""}:${account ? "${AWS::AccountId}" : ""}:${resource}`,
});
const ec2 = (r) => arn("ec2", r);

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
            [`aws:RequestTag/${TAG.run}`]: "${aws:PrincipalTag/run}",
            [`aws:RequestTag/${TAG.managed}`]: "true",
            "ec2:MetadataHttpTokens": "required",
          },
        },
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
        Resource: arn("ec2", "image/*", { account: false }),
        Condition: { StringEquals: { "ec2:Owner": CANONICAL_OWNERS } },
      },
      {
        Sid: "NetworkOnlyTheClosedSecurityGroup",
        Effect: "Allow",
        Action: "ec2:RunInstances",
        Resource: [ec2("subnet/*"), ec2("network-interface/*"), { "Fn::Sub": "arn:${AWS::Partition}:ec2:${AWS::Region}:${AWS::AccountId}:security-group/${ServerSecurityGroup.GroupId}" }],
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
        Resource: UBUNTU_PARAMS.map((p) => arn("ssm", `parameter${p}`, { account: false })),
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
          "ec2:DescribeInstances", "ec2:DescribeSpotPriceHistory", "ec2:DescribeVpcs", "ec2:DescribeInstanceTypeOfferings",
          "pricing:GetProducts", "servicequotas:GetServiceQuota", "ce:GetCostAndUsage",
        ],
        Resource: "*",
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
        Sid: "SetupCheckSimulateTheStartRole",
        Effect: "Allow",
        Action: "iam:SimulatePrincipalPolicy",
        Resource: { "Fn::GetAtt": ["StartRole", "Arn"] },
      },
      {
        Sid: "SetupCheckBudget",
        Effect: "Allow",
        Action: "budgets:ViewBudget",
        Resource: arn("budgets", "budget/${AWS::StackName}-monthly", { region: false }),
      },
    ],
  };
}

export function serverPolicy() {
  return {
    Version: "2012-10-17",
    Statement: [
      { Sid: "WriteOwnResults", Effect: "Allow", Action: "s3:PutObject", Resource: { "Fn::Sub": "${ResultsBucket.Arn}/runs/*" } },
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
          ...(tags ? { "ForAllValues:StringEquals": { "aws:TagKeys": ["run", "type"] } } : {}),
        },
      },
    ],
  };
  const text = JSON.stringify(doc).replaceAll("__PROVIDER__", "${PanelIdentityProvider}").replaceAll("__HOST__", "${PanelHost}");
  return { "Fn::Sub": [text, { PanelHost: { "Fn::Select": [1, { "Fn::Split": ["https://", { Ref: "PanelUrl" }] }] } }] };
}

export function budgetDenyPolicy() {
  return {
    Version: "2012-10-17",
    Statement: [{ Sid: "BudgetReachedNoNewServers", Effect: "Deny", Action: ["ec2:RunInstances", "ec2:RequestSpotInstances"], Resource: "*" }],
  };
}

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
          { Label: { default: "Cost guard" }, Parameters: ["MonthlyBudgetUsd", "BudgetEmail"] },
          { Label: { default: "Options" }, Parameters: ["ResultsRetentionDays", "CreateSpotServiceRole"] },
        ],
        ParameterLabels: {
          PanelUrl: { default: "Panel address (https://…, exactly as shown in your panel's setup screen)" },
          MonthlyBudgetUsd: { default: "Monthly budget in USD. At 100 % no new server can start." },
          BudgetEmail: { default: "Email for budget alerts (50, 80, 100 %)" },
          ResultsRetentionDays: { default: "Delete results after this many days" },
          CreateSpotServiceRole: { default: "Create the Spot service role? Choose No if this account has used Spot before." },
        },
      },
    },
    Parameters: {
      PanelUrl: { Type: "String", AllowedPattern: "^https://[a-z0-9.-]+$", ConstraintDescription: "https:// followed by the host name, no path, no trailing slash" },
      MonthlyBudgetUsd: { Type: "Number", Default: 50, MinValue: 1, MaxValue: 100000 },
      BudgetEmail: { Type: "String", AllowedPattern: "^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$", ConstraintDescription: "an email address" },
      ResultsRetentionDays: { Type: "Number", Default: 30, MinValue: 1, MaxValue: 3650 },
      CreateSpotServiceRole: { Type: "String", AllowedValues: ["Yes", "No"], Default: "No" },
    },
    Conditions: { CreateSpot: { "Fn::Equals": [{ Ref: "CreateSpotServiceRole" }, "Yes"] } },
    Resources: {
      PanelIdentityProvider: {
        Type: "AWS::IAM::OIDCProvider",
        Properties: { Url: { Ref: "PanelUrl" }, ClientIdList: [AUDIENCE] },
      },
      ServerSecurityGroup: {
        Type: "AWS::EC2::SecurityGroup",
        Properties: { GroupDescription: "Burstdeck servers: nothing inbound", Tags: tags },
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
      MonthlyBudget: {
        Type: "AWS::Budgets::Budget",
        Properties: {
          Budget: {
            BudgetName: name("monthly"),
            BudgetType: "COST",
            TimeUnit: "MONTHLY",
            BudgetLimit: { Amount: { Ref: "MonthlyBudgetUsd" }, Unit: "USD" },
            // Gross cost: credits do not hide spending from the guard.
            CostTypes: { IncludeCredit: false, IncludeRefund: false },
          },
          NotificationsWithSubscribers: [50, 80, 100].map((t) => ({
            Notification: { NotificationType: "ACTUAL", ComparisonOperator: "GREATER_THAN", Threshold: t, ThresholdType: "PERCENTAGE" },
            Subscribers: [{ SubscriptionType: "EMAIL", Address: { Ref: "BudgetEmail" } }],
          })),
        },
      },
      BudgetStopAction: {
        Type: "AWS::Budgets::BudgetsAction",
        Properties: {
          BudgetName: { Ref: "MonthlyBudget" },
          NotificationType: "ACTUAL",
          ActionType: "APPLY_IAM_POLICY",
          ActionThreshold: { Type: "PERCENTAGE", Value: 100 },
          ExecutionRoleArn: { "Fn::GetAtt": ["BudgetActionRole", "Arn"] },
          ApprovalModel: "AUTOMATIC",
          Definition: { IamActionDefinition: { PolicyArn: { Ref: "BudgetDenyPolicy" }, Roles: [{ Ref: "StartRole" }] } },
          Subscribers: [{ Type: "EMAIL", Address: { Ref: "BudgetEmail" } }],
        },
      },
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
            "region=${AWS::Region};start=${StartArn};control=${ControlArn};bucket=${ResultsBucket};securityGroup=${ServerSecurityGroup.GroupId};profile=${ProfileArn};budget=${AWS::StackName}-monthly",
            { StartArn: { "Fn::GetAtt": ["StartRole", "Arn"] }, ControlArn: { "Fn::GetAtt": ["ControlRole", "Arn"] }, ProfileArn: { "Fn::GetAtt": ["ServerInstanceProfile", "Arn"] } },
          ],
        },
      },
    },
  };
}
