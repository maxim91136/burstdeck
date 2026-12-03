// Names shared by the CloudFormation template and the panel. Changing one changes both.
export const AUDIENCE = "sts.amazonaws.com";
export const SUB = Object.freeze({ start: "burstdeck:start", control: "burstdeck:control" });
export const TAG = Object.freeze({ managed: "burstdeck:managed", run: "burstdeck:run", sg: "burstdeck:sg" });
// Session tags a start token may carry. Each one narrows what the start role can do for that one launch.
export const START_TAGS = Object.freeze(["run", "type", "region"]);
// Regions offered by default. A person can narrow or widen this list when creating the stack.
export const DEFAULT_REGIONS = Object.freeze(["eu-central-1", "eu-west-1", "eu-north-1", "us-east-1", "us-east-2", "us-west-2"]);
