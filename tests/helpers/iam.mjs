// A small, strict IAM policy evaluator for the tests, plus a resolver for the CloudFormation functions we use.
//
// It is NOT a replacement for AWS: it covers only what our policies use (Allow/Deny, Action and Resource
// wildcards, the condition operators below, policy variables). The setup check in the panel runs the same
// matrix against the real IAM policy simulator in the person's account. Anything unknown here throws,
// so a new construct in a policy cannot slip through untested.

const glob = (pattern, value) => {
  const re = new RegExp("^" + pattern.split("*").map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("?", ".")).join(".*") + "$", "i");
  return re.test(value);
};
const list = (v) => (Array.isArray(v) ? v : [v]);

function substitute(value, ctx) {
  return value.replace(/\$\{([^}]+)\}/g, (_, key) => {
    if (!(key in ctx)) return "\u0000missing\u0000"; // an absent variable never matches anything
    return ctx[key];
  });
}

const OPERATORS = {
  StringEquals: (actual, wanted) => wanted.some((w) => actual === w),
  StringNotEquals: (actual, wanted) => wanted.every((w) => actual !== w),
  StringLike: (actual, wanted) => wanted.some((w) => glob(w, actual)),
  ArnEquals: (actual, wanted) => wanted.some((w) => actual === w),
  NumericLessThanEquals: (actual, wanted) => wanted.some((w) => Number(actual) <= Number(w)),
  Bool: (actual, wanted) => wanted.some((w) => String(actual) === String(w)),
};

function conditionHolds(op, key, wantedRaw, ctx) {
  let set = null;
  let base = op;
  if (op.startsWith("ForAllValues:")) { set = "all"; base = op.slice(13); }
  const fn = OPERATORS[base];
  if (!fn) throw new Error(`evaluator: unsupported operator ${op}`);
  const wanted = list(wantedRaw).map((w) => substitute(String(w), ctx));
  const actual = ctx[key];
  if (set === "all") return actual === undefined ? true : list(actual).every((a) => fn(a, wanted));
  if (actual === undefined) return base.includes("Not"); // negated operators match an absent key
  if (Array.isArray(actual)) throw new Error(`evaluator: ${key} is multi-valued, use a set operator`);
  return fn(String(actual), wanted);
}

function statementApplies(st, action, resource, ctx) {
  if (st.NotAction || st.NotResource || st.NotPrincipal) throw new Error("evaluator: Not* elements are not supported");
  if (!list(st.Action).some((a) => glob(a, action))) return false;
  if (!list(st.Resource).some((r) => glob(substitute(r, ctx), resource))) return false;
  for (const [op, keys] of Object.entries(st.Condition || {})) {
    for (const [key, wanted] of Object.entries(keys)) if (!conditionHolds(op, key, wanted, ctx)) return false;
  }
  return true;
}

/** One authorization check. Returns "allowed", "explicitDeny" or "implicitDeny". */
export function evaluate(policies, { action, resource, context = {} }) {
  let allowed = false;
  for (const p of policies) {
    for (const st of p.Statement) {
      if (!statementApplies(st, action, resource, context)) continue;
      if (st.Effect === "Deny") return "explicitDeny";
      if (st.Effect === "Allow") allowed = true;
    }
  }
  return allowed ? "allowed" : "implicitDeny";
}

/** A request touching several resources (like RunInstances) is allowed only if every resource is. */
export function evaluateRequest(policies, { action, resources, context = {} }) {
  const results = resources.map((r) => ({ resource: r.arn, decision: evaluate(policies, { action, resource: r.arn, context: { ...context, ...r.context } }) }));
  return { allowed: results.every((r) => r.decision === "allowed"), results };
}

/** Resolves Ref, Fn::Sub, Fn::GetAtt, Fn::Select and Fn::Split with fixed test values. */
export function resolve(node, values) {
  if (Array.isArray(node)) return node.map((n) => resolve(n, values));
  if (!node || typeof node !== "object") return node;
  const keys = Object.keys(node);
  if (keys.length === 1) {
    const [k] = keys; const v = node[k];
    if (k === "Ref") { if (!(v in values)) throw new Error(`resolve: no value for Ref ${v}`); return values[v]; }
    if (k === "Fn::GetAtt") { const id = v.join("."); if (!(id in values)) throw new Error(`resolve: no value for ${id}`); return values[id]; }
    if (k === "Fn::Split") return resolve(v[1], values).split(v[0]);
    if (k === "Fn::Select") return resolve(v[1], values)[v[0]];
    if (k === "Fn::Sub") {
      const [text, vars] = Array.isArray(v) ? [v[0], resolve(v[1], values)] : [v, {}];
      return text.replace(/\$\{([^}!][^}]*)\}/g, (m, name) => {
        if (name in vars) return vars[name];
        if (name in values) return values[name];
        if (name.includes(":")) return m; // an IAM policy variable such as ${aws:PrincipalTag/run}
        throw new Error(`resolve: no value for \${${name}}`);
      }).replace(/\$\{!/g, "${"); // ${!x} is CloudFormation's way to write a literal ${x}
    }
  }
  return Object.fromEntries(keys.map((k) => [k, resolve(node[k], values)]));
}
