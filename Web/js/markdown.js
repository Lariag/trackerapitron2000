// Markdown rendering for the views: marked turns it into HTML, DOMPurify takes out anything that could run (a text
// is written by whoever has a key: it is never trusted), and every reference (`#12`) outside code becomes a link to
// its item (`#12` in the address, which the window follows).

// A reference to an item, the CLI's rule (track.py REFERENCE), and the code in a markdown text (a fence or a span),
// where a link would show as its raw text.
const REFERENCE = /(?<![\w#&])#(\d+)\b/g;
const CODE = /(```[\s\S]*?```|`[^`\n]*`)/;

// A markdown text with each reference outside code made a link to the item.
export function linkedMarkdown(text) {
  const parts = (text || "").split(CODE);
  for (let i = 0; i < parts.length; i += 2) {  // the even parts are outside code
    parts[i] = parts[i].replace(REFERENCE, (match, id) => `[${match}](#${id})`);
  }
  return parts.join("");
}

// A link out of the page opens in a new tab, never in place of the tracker.
window.DOMPurify.addHook("afterSanitizeAttributes", node => {
  if (node.tagName === "A" && !(node.getAttribute("href") || "").startsWith("#")) {
    node.setAttribute("target", "_blank");
    node.setAttribute("rel", "noopener noreferrer");
  }
});

// Markdown as safe HTML.
export function render(markdown) {
  // No styles either: an item's text never restyles the page (and the page's policy would block them anyway).
  return window.DOMPurify.sanitize(window.marked.parse(markdown || "", { gfm: true, breaks: false }),
    { FORBID_TAGS: ["style"], FORBID_ATTR: ["style"] });
}

// Fill an element with a markdown text rendered, its references linked.
export function show(element, markdown) {
  element.innerHTML = render(linkedMarkdown(markdown));
}

// Text made safe to put in HTML.
export function escape(text) {
  return String(text ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}
