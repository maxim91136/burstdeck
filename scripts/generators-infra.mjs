// Generated infrastructure: the CloudFormation template.
import { template } from "../infra/template.mjs";

export async function generate() {
  const json = JSON.stringify(template(), null, 2) + "\n";
  // The panel offers the same template for download on its setup screen.
  return { "infra/burstdeck.json": json, "web/burstdeck.json": json };
}
