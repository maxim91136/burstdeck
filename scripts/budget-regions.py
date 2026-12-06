"""Checks BUDGET_REGIONS in infra/constants.js against the per-region CloudFormation schemas cfn-lint ships.

A region belongs in the list exactly when CloudFormation there knows both AWS::Budgets::Budget and
AWS::Budgets::BudgetsAction. Run with the cfn-lint the CI pins; exits 1 and says what differs.
"""
import json, os, re, sys
import cfnlint

root = os.path.dirname(os.path.abspath(__file__))
src = open(os.path.join(root, "..", "infra", "constants.js"), encoding="utf-8").read()
block = re.search(r"BUDGET_REGIONS = Object\.freeze\(\[(.*?)\]\)", src, re.S).group(1)
listed = set(re.findall(r'"([a-z0-9-]+)"', block))
defaults = set(re.findall(r'"([a-z0-9-]+)"', re.search(r"DEFAULT_REGIONS = Object\.freeze\(\[(.*?)\]\)", src, re.S).group(1)))

providers = os.path.join(os.path.dirname(cfnlint.__file__), "data", "schemas", "providers")
can = set()
for region in defaults:
    names = json.load(open(os.path.join(providers, f"{region}.json"), encoding="utf-8"))
    if "AWS::Budgets::Budget" in names and "AWS::Budgets::BudgetsAction" in names:
        can.add(region)

if listed != can:
    print("BUDGET_REGIONS differs from CloudFormation's schemas:")
    print("  listed but not supported:", sorted(listed - can))
    print("  supported but not listed:", sorted(can - listed))
    sys.exit(1)
print(f"BUDGET_REGIONS matches CloudFormation: {len(can)} of {len(defaults)} default regions")
