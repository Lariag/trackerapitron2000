// The differences between two versions of an item, for the history window: the fields that changed, then the body
// line by line (raw markdown, as the editor shows it), each changed line's changed words marked in a stronger tone.
// The line and word diffs are jsdiff's (vendor/diff.min.js, the global `Diff`). With `onlyChanges`, unchanged text
// is shown only around each change: up to CONTEXT_CHARS characters on each side, at most CONTEXT_LINES lines. With
// `trimLines` too, a changed line keeps only TRIM_CHARS characters of unchanged text on each side of its changes.
import { escape } from "./markdown.js";

const CONTEXT_CHARS = 75;
const CONTEXT_LINES = 3;
const TRIM_CHARS = 100;
const FIELDS = ["title", "type", "status", "subject", "parent"];

// A text's lines, without the empty one after a final line break.
function lines(text) {
  const all = text.split("\n");
  if (all.length && all[all.length - 1] === "") all.pop();
  return all;
}

// One side of a word diff (`keep`: "added" or "removed") as lines, each a list of segments {text, mark}: the changed
// words marked, a line break ending a line (so a mark never spans one).
function segmentLines(parts, keep) {
  const out = [[]];
  for (const part of parts) {
    if (part.added && keep !== "added" || part.removed && keep !== "removed") continue;
    const mark = Boolean(part.added || part.removed);
    part.value.split("\n").forEach((piece, i) => {
      if (i > 0) out.push([]);
      if (piece) out[out.length - 1].push({ text: piece, mark });
    });
  }
  if (out.length > 1 && out[out.length - 1].length === 0) out.pop();
  return out;
}

// A changed line's segments as HTML, its changed words marked. With `trim`, the unchanged text keeps only TRIM_CHARS
// characters next to each change: before the first, after the last, and on each side of a long one between two. A
// line with no changed words (its words all kept, the change only where it breaks) keeps its first and last TRIM_CHARS.
function lineHtml(segments, trim) {
  const marks = segments.map((segment, i) => (segment.mark ? i : -1)).filter(i => i >= 0);
  if (trim && !marks.length) {
    const text = segments.map(segment => segment.text).join("");
    return text.length <= 2 * TRIM_CHARS ? escape(text)
      : escape(text.slice(0, TRIM_CHARS)) + '<span class="diff-cut"> … </span>' + escape(text.slice(-TRIM_CHARS));
  }
  return segments.map((segment, i) => {
    if (segment.mark) return `<mark>${escape(segment.text)}</mark>`;
    const text = segment.text;
    if (!trim || !marks.length || text.length <= TRIM_CHARS) return escape(text);
    const before = marks.some(m => m < i), after = marks.some(m => m > i);
    if (before && after) {
      return text.length <= 2 * TRIM_CHARS ? escape(text)
        : escape(text.slice(0, TRIM_CHARS)) + '<span class="diff-cut"> … </span>' + escape(text.slice(-TRIM_CHARS));
    }
    return after ? '<span class="diff-cut">…</span>' + escape(text.slice(-TRIM_CHARS))
      : escape(text.slice(0, TRIM_CHARS)) + '<span class="diff-cut">…</span>';
  }).join("");
}

// The rows of the body's diff: {kind: same|del|add, old, new (line numbers), text (raw, for unchanged lines), html}.
function rows(oldBody, newBody, trim) {
  const out = [];
  let oldNo = 1, newNo = 1;
  const parts = window.Diff.diffLines(oldBody, newBody);
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!part.added && !part.removed) {
      for (const text of lines(part.value)) out.push({ kind: "same", old: oldNo++, new: newNo++, text, html: escape(text) });
      continue;
    }
    // A removal followed by an addition is one change: its words compared, the changed ones marked on each side.
    const removed = part.removed ? part : null;
    const added = removed && parts[i + 1]?.added ? parts[++i] : part.added ? part : null;
    const words = removed && added ? window.Diff.diffWordsWithSpace(removed.value, added.value) : null;
    if (removed) {
      const htmls = words ? segmentLines(words, "removed").map(segments => lineHtml(segments, trim)) : lines(removed.value).map(escape);
      for (const html of htmls) out.push({ kind: "del", old: oldNo++, new: null, html });
    }
    if (added) {
      const htmls = words ? segmentLines(words, "added").map(segments => lineHtml(segments, trim)) : lines(added.value).map(escape);
      for (const html of htmls) out.push({ kind: "add", old: null, new: newNo++, html });
    }
  }
  return out;
}

// The context kept from a run of unchanged lines next to a change: lines taken from the change outwards until
// CONTEXT_CHARS characters or CONTEXT_LINES lines, the farthest one cut to what remains (marked with an ellipsis).
// `fromStart`: the run follows a change (its first lines kept); otherwise it precedes one (its last lines kept).
function context(run, fromStart) {
  const kept = [];
  let budget = CONTEXT_CHARS;
  const order = fromStart ? run : [...run].reverse();
  for (const row of order) {
    if (kept.length === CONTEXT_LINES || budget <= 0) break;
    if (row.text.length <= budget) {
      kept.push(row);
      budget -= row.text.length;
      continue;
    }
    const cut = fromStart ? escape(row.text.slice(0, budget)) + "…" : "…" + escape(row.text.slice(row.text.length - budget));
    kept.push({ ...row, html: cut });
    break;
  }
  return fromStart ? kept : kept.reverse();
}

// Only the changes: each run of unchanged lines reduced to the context after the change before it and before the
// change after it, with the count of the lines left out between; a run short enough to keep whole is kept whole.
function onlyChangedRows(all) {
  const out = [];
  let i = 0;
  while (i < all.length) {
    if (all[i].kind !== "same") {
      out.push(all[i++]);
      continue;
    }
    const start = i;
    while (i < all.length && all[i].kind === "same") i++;
    const run = all.slice(start, i);
    const head = start > 0 ? context(run, true) : [];
    const tail = i < all.length ? context(run, false) : [];
    if (head.length + tail.length >= run.length) {
      // The two contexts meet: the run shown once, a line both cut shown as its start and its end (or whole if short).
      out.push(...run.map((row, k) => {
        const fromHead = k < head.length ? head[k] : null, fromTail = k >= run.length - tail.length ? tail[k - (run.length - tail.length)] : null;
        if (fromHead && fromTail && fromHead.html !== row.html && fromTail.html !== row.html) {
          return row.text.length <= 2 * CONTEXT_CHARS ? row : { ...row, html: escape(row.text.slice(0, CONTEXT_CHARS))
            + '<span class="diff-cut"> … </span>' + escape(row.text.slice(-CONTEXT_CHARS)) };
        }
        return fromHead || fromTail || row;
      }));
      continue;
    }
    const hidden = run.length - head.length - tail.length;
    out.push(...head);
    if (hidden > 0) out.push({ kind: "gap", html: `⋯ ${hidden} unchanged line${hidden === 1 ? "" : "s"}` });
    out.push(...tail);
  }
  return out;
}

// The fields that differ, as HTML lines: `status: open → done`.
function fieldChanges(older, newer) {
  const value = (item, field) => escape(item[field] === null || item[field] === "" ? "(none)" : String(item[field]));
  return FIELDS.filter(field => older[field] !== newer[field])
    .map(field => `<div class="diff-field"><span class="muted">${field}</span> ${value(older, field)} → ${value(newer, field)}</div>`);
}

// The whole comparison of two versions (`older` before `newer`), as HTML. `trimLines` applies with `onlyChanges` only.
export function renderDiff(older, newer, onlyChanges, trimLines = false) {
  // A version by its number, or by its label (an edit not saved yet: "unsaved").
  const name = version => escape(version.label ?? `v${version.version}`);
  const head = `<div class="diff-head"><b>#${older.item_id}</b>: ${name(older)} → ${name(newer)}`
    + `<span class="muted">  ·  ${escape(older.changed)} → ${escape(newer.changed)}${newer.changed_by ? " by " + escape(newer.changed_by) : ""}</span></div>`;
  const fields = fieldChanges(older, newer);
  const all = rows(older.body, newer.body, onlyChanges && trimLines);
  const changed = all.some(row => row.kind !== "same");
  const shown = onlyChanges ? onlyChangedRows(all) : all;
  const sign = { same: " ", del: "−", add: "+", gap: "" };
  const body = !changed ? `<p class="muted">The body is the same.</p>` : `<div class="diff">${shown.map(row =>
    `<div class="diff-row ${row.kind}"><span class="diff-no">${row.old ?? ""}</span><span class="diff-no">${row.new ?? ""}</span>`
    + `<span class="diff-sign">${sign[row.kind]}</span><span class="diff-text">${row.html || "&nbsp;"}</span></div>`).join("")}</div>`;
  const nothing = !fields.length && !changed ? `<p class="muted">No differences.</p>` : "";
  return head + (fields.length ? `<div class="diff-fields">${fields.join("")}</div>` : "") + (nothing || body);
}
