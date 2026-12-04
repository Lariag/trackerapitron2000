// The fixed sections of an item's body, as the CLI has them (track.py): every type's titles, the template a new
// body starts as, and why a body does not follow them. Used by the New item form and by the item being edited.
import { session, tracker } from "./api.js";

// The heading level of an item's fixed sections; only deeper subsections can be added (the CLI refuses the rest).
export const SECTION_LEVEL = 2;

// Every type's fixed sections ({type: [titles]}, `sections --types`), asked once per project; null when the server's
// CLI cannot tell (an older one): the forms then work without a template.
let typeSections = { project: null, promise: null };
export function loadTypeSections() {
  if (typeSections.project !== session.project || !typeSections.promise) {
    typeSections = { project: session.project, promise: tracker.query("sections", "--types").catch(() => null) };
  }
  return typeSections.promise;
}

// A body with a type's sections, empty: the CLI's template (track.py template_body).
export const template = titles => titles.map(title => "#".repeat(SECTION_LEVEL) + " " + title).join("\n\n");

// The sections of a body, in order, as the CLI parses them (track.py parse_sections): {level, title, line, end}, `line`
// the heading's line and `end` where the section's content ends (the next heading of the same or a higher level, so a
// section's subsections are part of it). A heading is 1-6 `#`s then a space or nothing; none inside a fenced block.
export function parseSections(body) {
  const lines = body ? body.split("\n") : [], found = [];
  let fence = null;
  lines.forEach((line, index) => {
    const marker = /^ {0,3}(```|~~~)/.exec(line)?.[1] ?? null;
    if (fence) { if (marker === fence) fence = null; return; }
    if (marker) { fence = marker; return; }
    const heading = /^(#{1,6})(?:[ \t]+(.*))?$/.exec(line);
    if (heading) found.push({ level: heading[1].length, title: (heading[2] ?? "").trim(), line: index, end: lines.length });
  });
  for (const [i, section] of found.entries()) {
    section.end = found.slice(i + 1).find(later => later.level <= section.level)?.line ?? lines.length;
  }
  return { lines, sections: found };
}

// Why a body does not follow a type's sections, or "" when it does: the CLI's rule (track.py template_problem), so
// a form says it before the CLI refuses.
export function sectionProblem(body, titles) {
  const { lines, sections } = parseSections(body);
  const top = sections.filter(section => section.level <= SECTION_LEVEL);
  // Anything but blank lines before the first fixed section (text, a code block, a subsection) is outside them.
  if (lines.slice(0, top.length ? top[0].line : lines.length).some(line => line.trim())) return "text before the first section";
  const found = top.map(section => "#".repeat(section.level) + " " + section.title);
  const expected = titles.map(title => "#".repeat(SECTION_LEVEL) + " " + title);
  return found.join("\n") === expected.join("\n") ? ""
    : `expected ${expected.join(", ")}; found ${found.join(", ") || "no sections"}`;
}

// A body with a subsection added, as `add-section` adds it (track.py cmd_add_section, insert_section): at the end, or
// at the end of section `after`'s content (after its own subsections); a blank line around it where text touches it.
// An error message instead (a string in `error`) when the CLI would refuse it.
export function insertSection(body, { title, level, text = "", after = null }) {
  const { lines, sections } = parseSections(body);
  // `#`s typed in the title set the level, as in the CLI.
  const typed = /^(#{1,6})[ \t]+(.*)$/.exec(title.trim());
  if (typed) [level, title] = [typed[1].length, typed[2]];
  if (!title.trim()) return { error: "empty section title" };
  if (level <= SECTION_LEVEL) return { error: `only subsections (${"#".repeat(SECTION_LEVEL + 1)} or deeper) can be added` };
  if (sections.some(section => section.title.toLowerCase() === title.trim().toLowerCase())) {
    return { error: `section '${title.trim()}' already exists` };
  }
  const at = after ? sections.find(section => section.title === after)?.end ?? lines.length : lines.length;
  const added = ["#".repeat(level) + " " + title.trim(), ...(text ? text.split("\n") : [])];
  if (at < lines.length) added.push("");
  if (at > 0 && lines[at - 1].trim() !== "") added.unshift("");
  // `line`: where its heading is.
  return { body: [...lines.slice(0, at), ...added, ...lines.slice(at)].join("\n"), line: at + (added[0] === "" ? 1 : 0) };
}
