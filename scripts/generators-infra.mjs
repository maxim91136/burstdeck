// Generated infrastructure: the CloudFormation template.
import { template } from "../infra/template.mjs";

export async function generate() {
  return { "infra/burstdeck.json": JSON.stringify(template(), null, 2) + "\n" };
}
