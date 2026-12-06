// Names shared by the CloudFormation template and the panel. Changing one changes both.
export const AUDIENCE = "sts.amazonaws.com";
export const SUB = Object.freeze({ start: "burstdeck:start", control: "burstdeck:control", watch: "burstdeck:watch", budget: "burstdeck:budget" });
export const TAG = Object.freeze({ managed: "burstdeck:managed", run: "burstdeck:run", sg: "burstdeck:sg" });
// Session tags a start token may carry. Each one narrows what the start role can do for that one launch.
export const START_TAGS = Object.freeze(["run", "type", "region"]);
// Regions offered by default: every region AWS enables for every account without an extra opt-in step
// (opt-in regions would make starts fail until the person enables them). The price decides among them;
// regions without a price for a server type simply drop out of that quote. A person can narrow the list
// when creating the stack, for example to EU regions only.
// Regions where CloudFormation offers AWS::Budgets::Budget and AWS::Budgets::BudgetsAction (per-region resource
// schemas AWS publishes, as bundled in cfn-lint 1.61.0, checked 06.12.2026). Not eu-north-1, not ap-northeast-3.
export const BUDGET_REGIONS = Object.freeze([
  "us-east-1", "us-east-2", "us-west-1", "us-west-2", "ca-central-1", "sa-east-1",
  "eu-central-1", "eu-west-1", "eu-west-2", "eu-west-3",
  "ap-south-1", "ap-northeast-1", "ap-northeast-2", "ap-southeast-1", "ap-southeast-2",
]);
export const BUDGET_TAG = Object.freeze({ key: "burstdeck:created-by", panel: "panel" });
export const DEFAULT_REGIONS = Object.freeze([
  "us-east-1", "us-east-2", "us-west-1", "us-west-2", "ca-central-1", "sa-east-1",
  "eu-central-1", "eu-west-1", "eu-west-2", "eu-west-3", "eu-north-1",
  "ap-south-1", "ap-northeast-1", "ap-northeast-2", "ap-northeast-3", "ap-southeast-1", "ap-southeast-2",
]);
