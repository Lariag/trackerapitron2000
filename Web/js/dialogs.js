// The dialogs, as the desktop GUI has them: a question with buttons, quick add (Enter creates), add section, history
// (versions with the old bodies), the report; and the login.
import { CLOSED, CliError, TYPES, fileStamp, saveFile, session, tracker } from "./api.js";
import { paintChosen } from "./colours.js";
import { addSheetClose, placeSheet } from "./layout.js";
import { SECTION_LEVEL, loadTypeSections, sectionProblem, template } from "./sections.js";
import { renderDiff } from "./diff.js";
import { escape, show } from "./markdown.js";

const $ = id => document.getElementById(id);

// Close a dialog with a value, settling whoever waits on it. The page closes its dialogs itself and never waits for
// the browser's `close` event, which some browsers deliver late or not at all (an embedded or unfocused page).
export function closeDialog(dialog, value = "") {
  dialog.close(value);
  dialog.settle?.(value);
}

// Every dialog's Close/Cancel button closes it.
for (const button of document.querySelectorAll("dialog [data-close]")) {
  button.addEventListener("click", () => closeDialog(button.closest("dialog")));
}

// A modal that resolves with the value it closed with ("" when cancelled: Escape, Cancel). Escape is handled here,
// and only when `dismissable`.
function modal(dialog, dismissable = true) {
  return new Promise(resolve => {
    dialog.settle = value => {
      dialog.settle = null;
      dialog.onkeydown = null;
      resolve(value);
    };
    dialog.addEventListener("close", () => dialog.settle?.(dialog.returnValue), { once: true });  // a backup only
    dialog.oncancel = event => event.preventDefault();
    dialog.onkeydown = event => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      if (dismissable) closeDialog(dialog);
    };
    dialog.returnValue = "";
    // A phone's small dialog: a sheet from the edge nearest to what opened it, with a close button when it may be closed.
    if (dismissable && !dialog.classList.contains("big")) addSheetClose(dialog, () => closeDialog(dialog));
    placeSheet(dialog);
    dialog.showModal();
  });
}

// A question with buttons, [value, label, primary?] each; resolves with the value chosen ("" when cancelled).
export function ask(title, text, buttons) {
  $("ask-title").textContent = title;
  $("ask-text").textContent = text;
  $("ask-buttons").replaceChildren(...buttons.map(([value, label, primary]) => {
    const button = Object.assign(document.createElement("button"), { type: "button", textContent: label, className: primary ? "primary" : "" });
    button.onclick = () => closeDialog($("ask-dialog"), value);
    return button;
  }));
  const answer = modal($("ask-dialog"));
  $("ask-buttons").querySelector(".primary")?.focus();
  return answer;
}

export const warn = (title, text) => ask(title, text, [["ok", "OK", true]]);

// An item's children in a big list, in the next order: rank, id, type, status and title (whole, however long). Resolves
// with the id of the one clicked to open, or null.
export async function childrenList(item) {
  $("children-title").textContent = `Children of #${item.item_id} (${item.children.length})`;
  const body = $("children-table").tBodies[0];
  body.innerHTML = item.children.map(kid => `<tr data-id="${kid.item_id}"${CLOSED.includes(kid.status) ? ' class="closed"' : ""}>`
    + `<td class="num">${kid.rank ?? ""}</td><td class="num">${kid.item_id}</td>`
    + `<td class="type-${escape(kid.type)}">${escape(kid.type)}</td><td class="status-${escape(kid.status)}">${escape(kid.status)}</td>`
    + `<td>${escape(kid.title)}</td></tr>`).join("") || '<tr><td colspan="5" class="muted">No children.</td></tr>';
  body.onclick = event => {
    const id = event.target.closest("tr")?.dataset.id;
    if (id) closeDialog($("children-dialog"), id);
  };
  const picked = await modal($("children-dialog"));
  return picked ? Number(picked) : null;
}

// A type's sections, to copy into a body that keeps its own text after the type changed.
export async function showTemplate(type, text) {
  $("template-title").textContent = `The sections of a ${type}`;
  $("template-note").textContent = "The body keeps its text: put these headings in it, in this order, before saving.";
  $("template-text").value = text;
  $("template-copy").onclick = async () => {
    await navigator.clipboard?.writeText(text).catch(() => null);
    $("template-text").select();
    $("template-copy").textContent = "Copied";
  };
  $("template-copy").textContent = "Copy";
  const shown = modal($("template-dialog"));
  $("template-text").focus();
  $("template-text").select();
  await shown;
}

// A form dialog: shown, its submit closes it with "ok"; resolves with whether it was submitted.
async function formDialog(dialogId, formId, focus, valid) {
  const form = $(formId);
  form.onsubmit = event => {
    event.preventDefault();
    if (valid()) closeDialog($(dialogId), "ok");
  };
  const result = modal($(dialogId));
  $(focus).focus();
  return (await result) === "ok";
}

// Type (a row of buttons, the chosen one in its type's colour), title, subject, optional body and "put it first";
// Enter in the title creates it. An empty body shows the type's sections as its placeholder and takes them when it
// is focused; changing the type replaces the body only while it is still exactly the old type's sections (so no
// text written is ever lost), and otherwise says when the body does not follow the new type's. The values, or null.
export async function quickAdd(subjects, defaultType = "feature") {
  const sections = await loadTypeSections();
  const body = $("add-body");
  let type = defaultType;
  const templateOf = name => (sections?.[name] ? template(sections[name]) : null);
  const checkBody = () => {
    const problem = sections?.[type] && body.value.trim() ? sectionProblem(body.value, sections[type]) : "";
    $("add-warning").textContent = problem ? `The body does not follow the ${type} sections (${problem}).` : "";
    $("add-warning").hidden = !problem;
  };
  const choose = name => {
    if (body.value && body.value === templateOf(type)) body.value = templateOf(name) ?? "";
    type = name;
    for (const button of $("add-type").children) paintChosen(button, button.dataset.type, button.dataset.type === name);
    body.placeholder = templateOf(name) ?? "Body (markdown), optional: empty gives the type's sections, and any body must keep them";
    checkBody();
  };
  $("add-type").replaceChildren(...TYPES.map(name => {
    const button = Object.assign(document.createElement("button"), { type: "button", textContent: name });
    button.dataset.type = name;
    button.onclick = () => choose(name);
    return button;
  }));
  $("subjects").replaceChildren(...subjects.map(subject => new Option(subject)));
  for (const id of ["add-title", "add-subject", "add-body"]) $(id).value = "";
  $("add-draft").checked = $("add-first").checked = false;
  choose(defaultType);
  // Focused while empty: the type's sections written in, the cursor on the line under the first heading.
  body.onfocus = () => {
    const text = templateOf(type);
    if (body.value || !text) return;
    body.value = text;
    const at = text.indexOf("\n") + 1;
    body.setSelectionRange(at, at);
  };
  body.oninput = checkBody;
  $("add-title").onkeydown = event => {
    if (event.key === "Enter") { event.preventDefault(); $("add-form").requestSubmit(); }
  };
  if (!await formDialog("add-dialog", "add-form", "add-title", () => $("add-title").value.trim() !== "")) return null;
  return {
    type, title: $("add-title").value.trim(), subject: $("add-subject").value.trim(),
    status: $("add-draft").checked ? "draft" : "open", body: body.value, rank: $("add-first").checked ? 1 : null,
  };
}

// Title, level, where (at the end / at the end of one of the sections), optional content. The values, or null.
export async function addSection(existing) {
  $("section-title").value = $("section-body").value = "";
  $("section-level").value = SECTION_LEVEL + 1;
  $("section-where").replaceChildren(new Option("At the end", ""), ...existing.map(title => new Option(`In: ${title}`, title)));
  if (!await formDialog("section-dialog", "section-form", "section-title", () => $("section-title").value.trim() !== "")) return null;
  return {
    title: $("section-title").value.trim(), level: Number($("section-level").value), body: $("section-body").value,
    after: $("section-where").value || null,
  };
}

// The history window: every version of an item in a list, the selected one shown rendered. With Diff, a second list:
// the panel then compares the older and the newer of the two versions picked (whichever list each is in), Only
// changes keeping just the changes and a little text around them. Both choices are remembered in this browser.
const DIFF_KEY = "tracker.historyDiff", ONLY_KEY = "tracker.historyOnly", TRIM_KEY = "tracker.historyTrim";
const historyState = { itemId: null, picks: [null, null], cache: new Map(), request: 0 };

// The last choices made in this browser; never made: Diff off, Only changes and Trim long lines on.
$("history-diff").checked = localStorage.getItem(DIFF_KEY) === "true";
$("history-only").checked = localStorage.getItem(ONLY_KEY) !== "false";
$("history-trim").checked = localStorage.getItem(TRIM_KEY) !== "false";
$("history-diff").addEventListener("change", () => {
  localStorage.setItem(DIFF_KEY, String($("history-diff").checked));
  applyHistoryMode();
  showHistory();
});
$("history-only").addEventListener("change", () => {
  localStorage.setItem(ONLY_KEY, String($("history-only").checked));
  applyHistoryMode();
  showHistory();
});
$("history-trim").addEventListener("change", () => {
  localStorage.setItem(TRIM_KEY, String($("history-trim").checked));
  showHistory();
});

function applyHistoryMode() {
  const diff = $("history-diff").checked;
  $("history-versions-b").hidden = !diff;
  $("history-only-box").hidden = !diff;
  // Trim long lines applies only to the changes alone: greyed out otherwise (its choice kept).
  $("history-trim-box").hidden = !diff;
  $("history-trim").disabled = !(diff && $("history-only").checked);
  $("history-trim-box").classList.toggle("disabled", $("history-trim").disabled);
  $("history-lists").classList.toggle("two", diff);
}

// The versions of an item. `unsaved`: an edit not saved yet, as an item ({...fields, version} numbered after the
// latest), listed last as "unsaved" and comparable like any version; `compare`: the two versions to open in Diff on
// (Diff is then on for this window only, its saved choice left alone).
export async function history(itemId, { unsaved = null, compare = null } = {}) {
  $("history-title").textContent = `History of #${itemId}`;
  const view = $("history-view");
  Object.assign(historyState, { itemId, picks: [null, null], cache: new Map() });
  if (unsaved) historyState.cache.set(unsaved.version, Promise.resolve(unsaved));
  if (compare) $("history-diff").checked = true;
  for (const id of ["history-versions", "history-versions-b"]) $(id).replaceChildren();
  view.replaceChildren();
  applyHistoryMode();
  const shown = modal($("history-dialog"));
  try {
    const versions = [...await tracker.history(itemId), ...(unsaved ? [unsaved] : [])];
    // Who made each version, after its date; `?` when unknown (written before users existed).
    const users = versions.map(version => version.changed_by || "?");
    const width = Math.max(0, ...users.map(user => user.length));
    for (const [side, id] of [[0, "history-versions"], [1, "history-versions-b"]]) {
      for (const [i, version] of versions.entries()) {
        const li = document.createElement("li");
        const number = version === unsaved ? "—  " : String(version.version).padEnd(3);
        li.textContent = `v${number} ${version.changed}  ${users[i].padEnd(width)}  `
          + `${version.type.padEnd(8)} ${version.status.padEnd(7)} ${version.title}${version.deleted ? "  DELETED" : ""}`;
        li.classList.toggle("unsaved", version === unsaved);
        li.dataset.version = version.version;
        li.onclick = () => pick(side, version.version);
        $(id).append(li);
      }
    }
    // The latest version picked; the second list on the one before it, so Diff opens on the latest change.
    const last = versions[versions.length - 1]?.version ?? null;
    historyState.picks = compare ?? [last, versions.length > 1 ? versions[versions.length - 2].version : last];
    markPicks();
    await showHistory();
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    view.textContent = error.message;
  }
  await shown;
  $("history-diff").checked = localStorage.getItem(DIFF_KEY) === "true";
}

function pick(side, version) {
  historyState.picks[side] = version;
  markPicks();
  showHistory();
}

function markPicks() {
  for (const [side, id] of [[0, "history-versions"], [1, "history-versions-b"]]) {
    for (const li of $(id).children) li.classList.toggle("selected", Number(li.dataset.version) === historyState.picks[side]);
  }
  for (const id of ["history-versions", "history-versions-b"]) $(id).querySelector(".selected")?.scrollIntoView({ block: "nearest" });
}

// A version of the item, asked once per window.
function version(number) {
  const { cache, itemId } = historyState;
  if (!cache.has(number)) cache.set(number, tracker.show(itemId, { version: number, deleted: true }));
  return cache.get(number);
}

// The panel: the picked version rendered, or (with Diff) the comparison of the two picks; only the latest request
// fills it.
async function showHistory() {
  const view = $("history-view"), [a, b] = historyState.picks;
  if (a === null) return;
  const request = ++historyState.request;
  try {
    if ($("history-diff").checked) {
      const [older, newer] = await Promise.all([version(Math.min(a, b)), version(Math.max(a, b))]);
      if (request !== historyState.request) return;
      view.classList.add("diff-view");
      view.innerHTML = renderDiff(older, newer, $("history-only").checked, $("history-trim").checked);
      return;
    }
    const item = await version(a);
    if (request !== historyState.request) return;
    view.classList.remove("diff-view");
    const head = `**#${item.item_id} v${item.version}** — ${item.type} / ${item.status} / ${item.subject || "(no subject)"}  \n`
      + `*${item.changed}${item.changed_by ? " by " + item.changed_by : ""}*\n\n# ${item.title}\n\n`;
    show(view, head + item.expanded_body);
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    view.textContent = error.message;
  }
}

// The report shown, as a markdown file: a heading with the project and the time, then the text as it is shown.
$("report-download").addEventListener("click", () => {
  const text = $("report-text").textContent;
  const fence = "```";
  const markdown = `# Report: ${session.project}\n\n${new Date().toLocaleString()}\n\n${fence}text\n${text}\n${fence}\n`;
  saveFile(new Blob([markdown], { type: "text/markdown" }), `tracker_report_${session.project}_${fileStamp()}.md`);
});

// The statistics of `track report` as plain text, one section after another.
export async function report() {
  const text = $("report-text");
  text.textContent = "Loading...";
  $("report-download").disabled = true;
  const shown = modal($("report-dialog"));
  try {
    text.textContent = reportText(await tracker.report());
    $("report-download").disabled = false;
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    text.textContent = error.message;
  }
  await shown;
}

// The eye at the key field's end: the key shown as typed, or hidden (the default; hidden again at every login).
function showKey(shown) {
  $("login-key").type = shown ? "text" : "password";
  $("key-eye").classList.toggle("shown", shown);
  $("key-eye").title = $("key-eye").ariaLabel = shown ? "Hide the key" : "Show the key";
}
$("key-eye").addEventListener("click", () => showKey($("login-key").type === "password"));

// The login: user, key, an optional email (for the Gravatar picture only) and whether to remember them here;
// `check(user, key, email, remember)` resolves with an error message to show (the dialog stays) or null (it closes).
export function login(check, message = "") {
  const error = $("login-error");
  error.textContent = message;
  error.hidden = !message;
  $("login-key").value = "";
  showKey(false);
  $("login-form").onsubmit = async event => {
    event.preventDefault();
    const problem = await check($("login-user").value.trim(), $("login-key").value.trim(), $("login-email").value.trim(),
      $("login-remember").checked);
    error.textContent = problem ?? "";
    error.hidden = !problem;
    if (!problem) closeDialog($("login-dialog"), "ok");
  };
  // The login cannot be dismissed: there is nothing to show without one.
  const done = modal($("login-dialog"), false);
  ($("login-user").value ? $("login-key") : $("login-user")).focus();
  return done;
}

// --- the report as text (the desktop GUI's report_text) ---

const pad = (text, width, right = false) => (right ? String(text).padStart(width) : String(text).padEnd(width));

// A table: the header cells (and `tailHeader` over the tails) over rows of [label, cells, tail]; labels left-aligned
// as wide as the widest, cells right-aligned in columns of `width`, tails after them.
function table(header, rows, width = 9, tailHeader = "") {
  const labelWidth = Math.max(8, ...rows.map(([label]) => label.length));
  const line = (label, cells, tail) => (`  ${pad(label, labelWidth)}` + cells.map(cell => pad(cell, width, true)).join("")
    + (tail ? `   ${tail}` : "")).trimEnd();
  return [line("", header, tailHeader), ...rows.map(([label, cells, tail]) => line(label, cells, tail))];
}

// The units a duration is shown in, [symbol, minutes in one], largest first; below a minute, seconds.
const DURATION_UNITS = [["d", 24 * 60], ["h", 60], ["m", 1]];

// A duration given in minutes, in the largest unit it fills at least once, with up to one decimal: 25 m, 1.7 h, 3 d.
function durationText(minutes) {
  const [symbol, size] = DURATION_UNITS.find(([, size]) => minutes >= size) ?? (minutes > 0 ? ["s", 1 / 60] : ["m", 1]);
  return (minutes / size).toFixed(1).replace(/\.0$/, "") + " " + symbol;
}

// One row of a duration figure: count, imported, mean, median, min, max, then the mode.
function durationRow(label, stats) {
  if (!stats.count) return [label, [0], ""];
  let mode;
  // With no value occurring twice, every value is a mode: nothing to show.
  if (stats.mode_count === 1) mode = "no value repeats";
  else {
    const often = stats.mode.length === 1 ? `${stats.mode_count} of ${stats.count}` : `${stats.mode_count} each`;
    mode = stats.mode.map(durationText).join(", ") + ` (${often})`;
  }
  return [label, [stats.count, stats.imported, ...["mean", "median", "min", "max"].map(key => durationText(stats[key]))], mode];
}

// A duration figure's table: all, each type, then each subject.
function durationTable(figure) {
  let rows = [durationRow("all", figure.all), ...Object.entries(figure.by_type).map(([type, stats]) => durationRow(type, stats))];
  if (Object.keys(figure.by_subject).length) {
    rows = rows.concat([["by subject:", [], ""]],
      Object.entries(figure.by_subject).map(([subject, stats]) => durationRow(subject || "(none)", stats)));
  }
  return table(["count", "imported", "mean", "median", "min", "max"], rows, 9, "mode");
}

// A table of counts by status: the totals, then one row per key of `groups`.
function statusTable(totals, groups) {
  const statuses = Object.keys(totals.by_status);
  const rows = [["all", [totals.total, ...Object.values(totals.by_status)], ""],
    ...Object.entries(groups).map(([name, counts]) => [name || "(none)", [counts.total, ...Object.values(counts.by_status)], ""])];
  return table(["total", ...statuses], rows);
}

// An item of a list: its id, type and status, `detail`, then its title and subject.
function itemLine(entry, detail) {
  const subject = entry.subject ? `  [${entry.subject}]` : "";
  return `  #${pad(entry.item_id, 5)} ${pad(entry.type, 8)} ${pad(entry.status, 8)} ${detail}  ${entry.title}${subject}`;
}

const itemLines = (entries, detail) => (entries.length ? entries.map(entry => itemLine(entry, detail(entry))) : ["  none"]);

// A list overall and by type (`all`, `by_type`), each under its own heading.
function typedItemLines(lists, detail) {
  let lines = ["  All", ...itemLines(lists.all, detail)];
  for (const [type, entries] of Object.entries(lists.by_type)) {
    lines = lines.concat(["", `  ${type[0].toUpperCase()}${type.slice(1)}`], itemLines(entries, detail));
  }
  return lines;
}

const capitalize = text => text[0].toUpperCase() + text.slice(1);

// The report as text: a heading per section, tables in fixed columns, durations in readable units.
export function reportText(report) {
  const lines = [`Generated ${report.generated}`];
  const section = title => lines.push("", title, "-".repeat(title.length));

  section("IMPORT");
  const found = report.import;
  if (found.detected) {
    lines.push(`  Items brought in by the import that started the database, until ${found.ended}: ${found.items}`,
      `  Already closed: ${found.closed} (in the totals, not in the times)`,
      `  Open or draft: ${found.open} (their times run from the import)`,
      `  Busiest minute of closings: ${found.closings_peak} in the import, ${found.later_closings_peak} since`);
  } else lines.push("  None detected");

  section("ITEMS");
  const items = report.items;
  lines.push(...statusTable(items, items.by_type), "", "  By subject", ...statusTable(items, items.by_subject));
  lines.push("", `  Deleted: ${items.deleted}   Reopened after closing: ${items.reopened}`,
    `  Open or doing in the ranked list: ${items.ranked}, out of it: ${items.unranked}`);

  section("COMPLETION TIMES (from first open or doing to closed)");
  for (const [status, figure] of Object.entries(report.completion)) {
    lines.push("", `  ${capitalize(status)}`, ...durationTable(figure.time));
    lines.push(`  Not timed: ${figure.imported_closed} imported closed, ${figure.recorded_closed} recorded closed `
      + `(closed right after being added), ${figure.never_opened} never opened`);
  }

  section("STATUS TIMES");
  const steps = { draft_to_open: "Draft to open (or doing)", open_to_doing: "Open to doing", doing_to_done: "Doing to done" };
  for (const [name, step] of Object.entries(report.status_times)) {
    lines.push("", `  ${steps[name]}`, ...durationTable(step.time));
    lines.push(`  Finished inside the import, not timed: ${step.in_import}`);
  }

  section("QUESTIONS");
  const questions = report.questions;
  const keys = ["total", "open", "answered"];
  lines.push(...table(keys, [["all", keys.map(key => questions[key]), ""],
    ...Object.entries(questions.by_type).map(([type, counts]) => [type, keys.map(key => counts[key]), ""])]));
  lines.push(`  Answered inside the import, not timed: ${questions.answered_in_import}`);
  lines.push("", "  Time to answer", ...durationTable(questions.time_to_answer));
  lines.push("", "  Open questions by item, oldest first");
  lines.push(...itemLines(questions.open_by_item, entry => `${pad(entry.open_questions, 2, true)} open, oldest note `
    + `${entry.oldest_note_id} asked ${entry.oldest_asked} (${durationText(entry.minutes)} ago)`));

  section("OLDEST ITEMS NOT CLOSED (by creation; imported ones are older still)");
  lines.push(...typedItemLines(report.oldest_open, entry => `created ${entry.created} `
    + `${pad(durationText(entry.minutes) + " ago", 9, true)}${entry.imported ? " (imported)" : ""}`));

  section("STALE ITEMS (not closed, by their last change or note)");
  lines.push(...typedItemLines(report.stale, entry => `last change ${entry.last_change} ${pad(durationText(entry.minutes) + " ago", 9, true)}`));

  section("MOST VERSIONS");
  lines.push(...itemLines(report.most_versions, entry => `${pad(entry.versions, 4, true)} versions`));

  section("MOST NOTES");
  lines.push(...itemLines(report.most_notes, entry => `${pad(entry.notes, 4, true)} notes`));

  section("DOING");
  lines.push(...itemLines(report.doing, entry => `since ${entry.since} (${durationText(entry.minutes)})`));

  section("ACTIVITY BY DAY (not closed: drafts, open and doing at the end of the day)");
  const fields = ["created", "closed", "asked", "answered", "not_closed"];
  lines.push(...table(fields.map(field => field.replace("_", " ")),
    report.activity.map(day => [day.date, fields.map(field => day[field]), ""]), 11));
  return lines.join("\n");
}

export { escape };
