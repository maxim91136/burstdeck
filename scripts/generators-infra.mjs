// Generated infrastructure: the CloudFormation template.
import { template, budgetTemplate } from "../infra/template.mjs";

export async function generate() {
  const json = JSON.stringify(template(), null, 2) + "\n";
  // The panel offers the same template for download on its setup screen.
  const budget = JSON.stringify(budgetTemplate(), null, 2) + "\n";
  return { "infra/burstdeck.json": json, "web/burstdeck.json": json, "infra/burstdeck-budget.json": budget, "web/burstdeck-budget.json": budget };
}
