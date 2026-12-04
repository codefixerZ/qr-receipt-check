// DOM helpers shared by the page scripts. No innerHTML: every value is set as text, so a
// seller name from a QR code can never become markup (and Trusted Types stay happy).
export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "text") node.textContent = String(v);
    else if (k === "class") node.className = v;
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

const ICONS = { Pass: "✓", Warning: "!", Fail: "✗", Unreadable: "?", pass: "✓", warning: "!", fail: "✗", info: "i" };

/** A verdict or status, in words plus an icon, never by colour alone (NF-11). */
export function verdictBadge(value) {
  const key = String(value).toLowerCase();
  const word = { pass: "Pass", warning: "Warning", fail: "Fail", unreadable: "Unreadable", info: "Info" }[key] || value;
  return el("span", { class: `verdict v-${key}` }, el("span", { class: "icon", "aria-hidden": "true", text: ICONS[value] || "" }), word);
}

/** Append children, skipping null/undefined/false (Element.append(null) prints "null"). */
export function append(parent, ...children) {
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    parent.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return parent;
}

export function clear(node) {
  while (node.firstChild) node.firstChild.remove();
}
