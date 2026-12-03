// Names shared by the CloudFormation template and the panel. Changing one changes both.
export const AUDIENCE = "sts.amazonaws.com";
export const SUB = Object.freeze({ start: "burstdeck:start", control: "burstdeck:control" });
export const TAG = Object.freeze({ managed: "burstdeck:managed", run: "burstdeck:run" });
