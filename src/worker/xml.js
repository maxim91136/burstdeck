// Just enough XML for AWS query APIs (EC2, STS, IAM): elements and text, no attributes, no DTDs.
const ENTITIES = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
const unescape = (s) => s.replace(/&(#x?[0-9a-fA-F]+|[a-z]+);/g, (m, e) => {
  if (e[0] === "#") return String.fromCodePoint(e[1] === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
  return ENTITIES[e] ?? m;
});

/** Parses into nodes {name, children, text}. Throws on mismatched tags. */
export function parseXml(xml) {
  const root = { name: "#root", children: [], text: "" };
  const stack = [root];
  const re = /<(\/?)([A-Za-z_][\w.:-]*)[^>]*?(\/?)>|<\?[^>]*\?>|<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|([^<]+)/g;
  let m;
  while ((m = re.exec(xml))) {
    const top = stack[stack.length - 1];
    if (m[5] !== undefined) { top.text += unescape(m[5]); continue; }
    if (m[4] !== undefined) { top.text += m[4]; continue; }
    if (!m[2]) continue; // declaration or comment
    const name = m[2].includes(":") ? m[2].split(":").pop() : m[2];
    if (m[1]) {
      if (top.name !== name) throw new Error(`xml: </${name}> closes <${top.name}>`);
      top.text = top.text.trim();
      stack.pop();
    } else {
      const node = { name, children: [], text: "" };
      top.children.push(node);
      if (!m[3]) stack.push(node);
    }
  }
  if (stack.length !== 1) throw new Error("xml: unclosed element");
  return root;
}

/** First descendant at a path, e.g. find(doc, "Credentials", "AccessKeyId"). */
export function find(node, ...path) {
  let cur = node;
  for (const name of path) {
    cur = descend(cur, name);
    if (!cur) return null;
  }
  return cur;
}
function descend(node, name) {
  for (const c of node.children) {
    if (c.name === name) return c;
    const d = descend(c, name);
    if (d) return d;
  }
  return null;
}
export const text = (node, ...path) => find(node, ...path)?.text ?? null;
/** Direct children named `name` (EC2 lists use <item>, IAM uses <member>). */
export const items = (node, name = "item") => (node ? node.children.filter((c) => c.name === name) : []);
