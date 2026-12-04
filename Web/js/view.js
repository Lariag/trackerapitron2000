// The right pane: one item. Viewing it only reads: the body and the notes rendered, every reference a link. Editing it
// (Edit, or a status picked) changes nothing until Save: the title, type, status, subject, rank, parent and body are
// one pending edit, written as one version and only if the item is still at the version the edit started from; when
// it is not, the newer versions are shown first, to overwrite or to compare. Leaving an item with changes asks first,
// and a pending edit is kept in this browser until saved or discarded, so a closed tab loses nothing. Notes are their
// own writes (add, edit, delete, restore), never part of Save. The desktop GUI's item_view.py, reworked.
import { CLOSED, CliError, STATUSES, TYPES, rankable, session, tracker } from "./api.js";
import { paintChosen } from "./colours.js";
import { addSection, ask, childrenList, history, showTemplate, warn } from "./dialogs.js";
import { fitActions, isNarrow, isPhone } from "./layout.js";
import { escape, linkedMarkdown, render, show } from "./markdown.js";
import { insertSection, loadTypeSections, parseSections, sectionProblem, template } from "./sections.js";

const $ = id => document.getElementById(id);

// The marks of the notes: a coloured emoji for each state, so a question and its answer stand out.
const OPEN_QUESTION = "❓", ANSWERED_QUESTION = "✅", ANSWER = "\u{1F4AC}";

// Who wrote something, after its date: ` by NAME`; nothing when unknown.
const by = name => (name ? ` by ${name}` : "");

// What each status means, in the status menu (the CLI's reference, tracker.md); a spec is never postponed.
const STATUS_HINTS = {
  draft: "wanted, still being defined",
  open: "defined, waiting",
  doing: "in progress",
  postponed: "decided, kept for later: never ranked",
  done: "finished: closes it, clears its rank",
  dropped: "not to be done: closes it, clears its rank",
};
const NOT_FOR_SPECS = ["postponed"];

// The fields an edit changes, all written together by one `set`.
const FIELDS = ["title", "type", "status", "subject", "rank", "parent", "body"];

const REFS_KEY = "tracker.refsVisible";
// Whether a phone's notes block is open (it is, until closed).
const NOTES_KEY = "tracker.notesOpen";
// The header's occasional actions, in their order: each one's button on the header and its entry in the item's menu.
const HEADER_ACTIONS = [["refs-inline", "refs-entry"], ["history-inline", "history"], ["reload-inline", "reload"]];
// Where a pending edit waits in this browser: one per project and item.
const draftKey = itemId => `tracker.draft.${session.project}.${itemId}`;

// A note's mark: a question (open or answered) or an answer, with the note numbers; nothing for a plain note.
function noteMark(note) {
  if (note.question && note.answered_by) return `${ANSWERED_QUESTION} question ${note.id}, answered in ${note.answered_by}`;
  if (note.question) return `${OPEN_QUESTION} question ${note.id}, open`;
  if (note.answers.length) return `${ANSWER} answer ${note.id} to ${note.answers.join(", ")}`;
  return `note ${note.id}`;
}

// The fields that differ between two versions, for a line about what a version changed: `status open → done; body`.
function changedFields(older, newer) {
  return FIELDS.filter(field => field !== "rank" && older[field] !== newer[field])
    .map(field => (field === "body" ? "body" : `${field} ${older[field] ?? "none"} → ${newer[field] ?? "none"}`)).join("; ");
}

// The versions of an item after `base`, one line each: number, date, who, and what it changed.
async function newerVersions(itemId, base) {
  const all = await tracker.history(itemId);
  return all.filter(version => version.version > base).map(version => {
    const before = all.find(other => other.version === version.version - 1);
    return `v${version.version}  ${version.changed}${by(version.changed_by)}: ${before ? changedFields(before, version) || "no field" : "created"}`;
  }).join("\n");
}

// Shows and edits one item. `onChanged()` after any write (the list refreshes), `onError(message)` for the status
// bar, `onClose()` when its close button is pressed, `lookup(id)` an item's list row (or null), `subjects()` the
// project's subjects.
export class ItemView {
  constructor({ onChanged, onError, onClose, lookup, subjects }) {
    Object.assign(this, { onChanged, onError, onClose, lookup, subjects });
    this.item = null;
    this.edit = null;          // the pending edit: every field's value, and the final note; null when not editing
    this.baseVersion = null;   // the version the edit started from
    this.noteEdit = null;      // a note being edited in place: {id, text}
    this.sections = [];
    $("refs-toggle").checked = localStorage.getItem(REFS_KEY) === "true";
    $("type-choice").replaceChildren(...TYPES.map(type => {
      const button = Object.assign(document.createElement("button"), { type: "button", textContent: type });
      button.dataset.type = type;
      button.onclick = () => this.chooseType(type);
      return button;
    }));

    // The header.
    $("edit").addEventListener("click", () => this.startEdit());
    $("cancel").addEventListener("click", () => this.cancelEdit());
    $("save").addEventListener("click", () => this.save());
    $("close-item").addEventListener("click", () => this.onClose());
    $("item-more").addEventListener("click", event => {
      event.stopPropagation();
      $("status-menu").hidden = true;
      $("item-menu").hidden = !$("item-menu").hidden;
    });
    $("status-button").addEventListener("click", event => {
      event.stopPropagation();
      $("item-menu").hidden = true;
      if ($("status-menu").hidden) this.fillStatusMenu();
      $("status-menu").hidden = !$("status-menu").hidden;
    });
    document.addEventListener("click", event => {
      if (!$("item-menu-anchor").contains(event.target)) $("item-menu").hidden = true;
      if (!$("status-anchor").contains(event.target)) $("status-menu").hidden = true;
      if (!$("dates-anchor").contains(event.target)) $("dates-popup").hidden = true;
    });
    // The occasional actions, each on the header and in the menu (one of the two shown: see `fitHeader`).
    const showHistory = () => this.item && history(this.item.item_id);
    $("history").addEventListener("click", () => { $("item-menu").hidden = true; showHistory(); });
    $("history-inline").addEventListener("click", showHistory);
    $("reload").addEventListener("click", () => { $("item-menu").hidden = true; this.reload(); });
    $("reload-inline").addEventListener("click", () => this.reload());
    $("delete").addEventListener("click", () => { $("item-menu").hidden = true; this.remove(); });
    $("refs-toggle").addEventListener("change", () => this.toggleRefs());
    $("refs-inline").addEventListener("click", () => {
      $("refs-toggle").checked = !$("refs-toggle").checked;
      this.toggleRefs();
    });
    new ResizeObserver(() => this.fitHeader()).observe($("item-head"));
    $("restore").addEventListener("click", () => this.write(() => tracker.restore(this.item.item_id)));
    $("dates").addEventListener("click", () => { $("dates-popup").hidden = !$("dates-popup").hidden; });
    $("children").addEventListener("click", async () => {
      const id = this.item && await childrenList(this.item);
      if (id) location.hash = String(id);
    });

    // The edit's inputs: each change kept in the edit (and in this browser), the marks redrawn.
    $("title").addEventListener("input", () => this.changed({ title: $("title").value }));
    $("title").addEventListener("keydown", event => { if (event.key === "Enter") $("title").blur(); });
    $("subject").addEventListener("input", () => this.changed({ subject: $("subject").value }));
    $("rank").addEventListener("input", () => this.changed({ rank: Number($("rank").value) || 0 }));
    $("parent").addEventListener("input", () => this.changed({ parent: Number($("parent").value) || 0 }));
    $("editor").addEventListener("input", () => this.changed({ body: $("editor").value }));
    $("final-note").addEventListener("input", () => this.changed({ finalNote: $("final-note").value }));

    // The body's outline, the references, the notes.
    $("add-section").addEventListener("click", () => this.addSection());
    $("outline").addEventListener("click", event => {
      const li = event.target.closest("li");
      if (!li) return;
      this.jumpToSection(this.sections[Number(li.dataset.index)]);
      if (isPhone()) this.fold("outline-box", false);  // a phone's jump list closes once used
    });
    // A phone's item: the sections a list to open, the references and the notes blocks that fold.
    $("outline-toggle").addEventListener("click", () => this.fold("outline-box"));
    $("refs-fold").addEventListener("click", () => {
      $("refs-toggle").checked = !$("refs-toggle").checked;
      this.toggleRefs();
    });
    $("notes-fold").addEventListener("click", () => {
      localStorage.setItem(NOTES_KEY, String(this.fold("notes-box")));
    });
    $("notes-box").classList.toggle("open", localStorage.getItem(NOTES_KEY) !== "false");
    $("refs").addEventListener("click", event => {
      const id = event.target.closest("li")?.dataset.id;
      if (id) location.hash = id;
    });
    $("add-note").addEventListener("click", () => this.addNote());
    $("note-input").addEventListener("keydown", event => {
      if (event.key === "Enter" && event.ctrlKey) { event.preventDefault(); this.addNote(); }
    });
    $("show-deleted-notes").addEventListener("change", () => this.refreshNotes());
    $("notes").addEventListener("click", event => this.noteAction(event));
    this.fill();
  }

  get editing() { return this.edit !== null; }

  // --- loading ---

  // Show an item (null: none); leaving one with changes asks first. False when the user stays.
  async showItem(itemId, deleted = false) {
    if (!await this.confirmLeave()) return false;
    this.endEdit();
    this.item = itemId === null ? null : await this.load(itemId, deleted);
    await this.fill();
    if (this.item) await this.offerDraft();
    return true;
  }

  // The item as the tracker has it now (with its deleted notes when they are shown); null, and a message, when it
  // cannot be read.
  async load(itemId, deleted = true) {
    try {
      return await tracker.show(itemId, { deleted, deletedNotes: $("show-deleted-notes").checked });
    } catch (error) {
      if (!(error instanceof CliError)) throw error;
      this.onError(error.message);
      return null;
    }
  }

  // Reload the item shown (Reload, Ctrl+R): asks first when there are changes.
  async reload() {
    if (this.item) await this.showItem(this.item.item_id, true);
  }

  // The item read again after a write elsewhere (its rank moved in the list), unless it is being edited: the edit
  // stays as it is.
  async refresh() {
    if (!this.item || this.editing) return;
    this.item = await this.load(this.item.item_id) ?? this.item;
    await this.fill();
  }

  // Draw everything from the item and the edit.
  async fill() {
    const item = this.item, editing = this.editing;
    if (!item) {
      for (const id of ["preview", "notes", "outline", "refs"]) $(id).replaceChildren();
      return;
    }
    const value = editing ? this.edit : item;
    const writable = session.canWrite && !item.deleted;
    $("item-id").textContent = `#${item.item_id}`;
    $("type-pill").textContent = item.type;
    $("type-pill").className = `pill type-${item.type}`;
    $("type-pill").hidden = editing;
    $("view-pane").classList.toggle("editing", editing);
    $("type-choice").hidden = !editing;
    for (const button of $("type-choice").children) paintChosen(button, button.dataset.type, button.dataset.type === value.type);
    $("title").value = value.title;
    $("title").readOnly = !editing;
    $("edit").hidden = editing || !writable;
    $("cancel").hidden = $("save").hidden = !editing;
    $("delete").hidden = !writable;
    // A deleted item says so (with Restore), a closed one when it closed.
    const banner = item.deleted ? "This item is deleted." : CLOSED.includes(item.status) ? `Closed as ${item.status} on ${item.closed}.` : "";
    $("banner").hidden = !banner;
    $("banner").classList.toggle("deleted", Boolean(item.deleted));
    $("banner-text").textContent = banner;
    $("restore").hidden = !(item.deleted && session.canWrite);
    // The fields: text while viewing, inputs while editing.
    $("status-name").textContent = value.status;
    $("status-button").querySelector(".dot").style.background = `var(--${value.status})`;
    $("status-button").disabled = !writable;
    $("subject-text").textContent = item.subject || "—";
    $("subject").value = value.subject;
    $("subject-list").replaceChildren(...this.subjects().map(subject => new Option(subject)));
    $("rank-text").textContent = item.rank ?? (rankable(item) ? "backlog" : "—");
    $("rank").value = value.rank;
    $("rank").disabled = !rankable(value);
    $("parent-text").innerHTML = item.parent !== null ? linkedText(item.expanded_parent || `#${item.parent}`) : "none";
    $("parent").value = value.parent;
    for (const id of ["subject", "rank", "parent", "parent-preview"]) $(id).hidden = !editing;
    for (const id of ["subject-text", "rank-text", "parent-text"]) $(id).hidden = editing;
    this.showParentPreview();
    const kids = item.children?.length ?? 0;
    // Always shown, 0 too: an item expected to have children says plainly that it has none.
    $("children").textContent = `${kids} ${kids === 1 ? "child" : "children"}`;
    // The last change on the line; the creation with it in the tooltip and the popup, aligned to compare.
    $("dates").textContent = `v${item.version} ${item.changed}${by(item.changed_by)}`;
    $("dates").title = $("dates-text").textContent = datesText(item);
    // Closing it in this edit: room for a final note.
    $("final-note-row").hidden = !(editing && CLOSED.includes(value.status) && !CLOSED.includes(item.status));
    $("final-note").value = editing ? this.edit.finalNote : "";
    // The body: rendered, or the editor with its section check.
    $("editor-box").hidden = !editing;
    $("preview").hidden = editing;
    $("add-section").hidden = !writable;
    if (editing) {
      $("editor").value = this.edit.body;
    } else {
      show($("preview"), item.expanded_body);
    }
    this.showOutline();
    await this.checkBody();
    this.showUnsaved();
    this.renderNotes();
    $("note-row").hidden = !writable;
    this.applyRefs();
    this.fitHeader();
    await this.refreshRefs();
  }

  // The header's occasional actions (References, History, Reload): on the header while viewing, as many as fit beside
  // the whole title, the last ones going into the item's menu first; all in the menu while editing, and on a phone.
  // The menu's button shows only when the menu has something (Delete, for a writer, always).
  fitHeader() {
    const title = $("title");
    fitActions($("item-head"), HEADER_ACTIONS.map(([inline, entry]) => [$(inline), $(entry)]), {
      inRow: Boolean(this.item) && !this.editing && !isNarrow(),
      // The title at its whole width for the measure: whatever then overflows the header goes into the menu.
      prepare: () => {
        title.style.flex = "none";
        title.style.width = `${this.titleWidth()}px`;
        return () => { title.style.flex = title.style.width = ""; };
      },
    });
    $("item-more").hidden = ![...$("item-menu").children].some(entry => !entry.classList.contains("sheet-close") && !entry.hidden
      && getComputedStyle(entry).display !== "none");
  }

  // The width the title needs to show whole, as its box draws it (its font, padding and border), at least its minimum.
  titleWidth() {
    const title = $("title"), style = getComputedStyle(title);
    this.measure ??= document.createElement("canvas").getContext("2d");
    this.measure.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const extra = ["paddingLeft", "paddingRight", "borderLeftWidth", "borderRightWidth"].reduce((sum, side) => sum + parseFloat(style[side]), 0);
    return Math.max(parseFloat(style.minWidth) || 0, Math.ceil(this.measure.measureText(title.value).width + extra + 2));
  }

  // The parent while editing: the title of the item its id names, as it is typed.
  showParentPreview() {
    if (!this.editing) return;
    const id = this.edit.parent, row = id ? this.lookup(id) : null;
    $("parent-preview").textContent = !id ? "none" : id === this.item.item_id ? "itself" : row ? row.title : "no such item";
  }

  // The outline: the headings of the body as it is (the editor's text while editing).
  showOutline() {
    this.sections = parseSections(this.editing ? this.edit.body : this.item.body).sections;
    $("outline").replaceChildren(...this.sections.map((section, index) => {
      const li = Object.assign(document.createElement("li"), {
        textContent: "    ".repeat(section.level - 1) + section.title, title: section.title,
      });
      li.dataset.index = index;
      return li;
    }));
    this.showFolds();
  }

  // Open or close a folding block of a phone's item (`open`: the state wanted, else the other one); its new state.
  fold(id, open = !$(id).classList.contains("open")) {
    $(id).classList.toggle("open", open);
    this.showFolds();
    return open;
  }

  // The folding headings of a phone's item: each with its count and whether it is open.
  showFolds() {
    const arrow = id => ($(id).classList.contains("open") ? "▴" : "▾");
    $("outline-toggle").textContent = `Sections (${this.sections.length}) ${arrow("outline-box")}`;
    $("refs-fold").textContent = `References${this.refsCount === null || this.refsCount === undefined ? "" : ` (${this.refsCount})`} ${arrow("refs-box")}`;
    $("notes-fold").textContent = `Notes (${this.item?.notes.filter(note => !note.deleted).length ?? 0}) ${arrow("notes-box")}`;
  }

  // While editing, whether the body follows its type's sections (the CLI refuses it otherwise).
  async checkBody() {
    const sections = this.editing ? await loadTypeSections() : null;
    const titles = sections?.[this.edit?.type];
    const problem = titles ? sectionProblem(this.edit.body, titles) : "";
    $("editor-warning").textContent = problem ? `The body does not follow the ${this.edit.type} sections (${problem}).` : "";
    $("editor-warning").hidden = !problem;
  }

  // --- the pending edit ---

  // Start editing (Edit, Ctrl+E, a status picked, the + of the outline): from the item as it is now, read again so the
  // edit starts on the latest version. `values`: fields set at once (a status picked); `base`: the version the edit
  // started from, when it is an older one (a kept draft restored).
  async startEdit(values = {}, base = null) {
    if (!this.item || this.editing || !session.canWrite || this.item.deleted) return;
    const latest = await this.load(this.item.item_id);
    if (!latest) return;
    this.item = latest;
    const item = this.item;
    this.edit = { title: item.title, type: item.type, status: item.status, subject: item.subject, rank: item.rank ?? 0,
      parent: item.parent ?? 0, body: item.body, finalNote: "", ...values };
    this.baseVersion = base ?? item.version;
    await this.fill();
    this.keepDraft();
  }

  // The fields the edit changes, as `set` takes them: only those that differ from the item.
  changes() {
    if (!this.editing) return {};
    const item = this.item, edit = this.edit, out = {};
    const now = { ...edit, title: edit.title.trim(), subject: edit.subject.trim() };
    const was = { ...item, rank: item.rank ?? 0, parent: item.parent ?? 0 };
    for (const field of FIELDS) if (now[field] !== was[field]) out[field] = now[field];
    if ("rank" in out && !rankable(now)) delete out.rank;  // closing clears it anyway
    return out;
  }

  // Whether anything would be lost by leaving: the edit's changes, a note being written or edited.
  hasUnsaved() {
    return Object.keys(this.changes()).length > 0 || Boolean(this.edit?.finalNote.trim())
      || Boolean($("note-input").value.trim()) || (this.noteEdit !== null && this.noteEdit.text !== this.noteText(this.noteEdit.id));
  }

  // One input changed the edit: kept, and the marks that depend on it redrawn.
  changed(values) {
    if (!this.editing) return;
    Object.assign(this.edit, values);
    if ("body" in values) { this.showOutline(); this.checkBody(); }
    if ("parent" in values) this.showParentPreview();
    this.showUnsaved();
    this.keepDraft();
  }

  showUnsaved() {
    const unsaved = this.editing && (Object.keys(this.changes()).length > 0 || Boolean(this.edit.finalNote.trim()));
    $("unsaved").hidden = !unsaved;
  }

  // A type picked while editing: a body that is still the old type's sections takes the new type's; any other keeps
  // its text, and the new type's sections are shown to copy when it does not follow them.
  async chooseType(type) {
    if (!this.editing || type === this.edit.type) return;
    const sections = await loadTypeSections(), old = this.edit.type;
    this.edit.type = type;
    if (sections?.[type]) {
      if (this.edit.body === template(sections[old] ?? [])) this.edit.body = template(sections[type]);
      else if (sectionProblem(this.edit.body, sections[type])) await showTemplate(type, template(sections[type]));
    }
    if (!rankable(this.edit)) this.edit.rank = this.item.rank ?? 0;
    await this.fill();
    this.keepDraft();
  }

  // The status menu: every status with what it means, the current one marked; one a spec cannot take, greyed.
  fillStatusMenu() {
    const current = this.editing ? this.edit.status : this.item.status;
    const type = this.editing ? this.edit.type : this.item.type;
    $("status-menu").replaceChildren(...STATUSES.map(status => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = status === current ? "current" : "";
      button.disabled = type === "spec" && NOT_FOR_SPECS.includes(status);
      // Built element by element: the page's policy refuses a style written in HTML, not one set from the script.
      const dot = Object.assign(document.createElement("span"), { className: "dot" });
      dot.style.background = `var(--${status})`;
      button.append(dot, Object.assign(document.createElement("span"), { className: `status-${status}`, textContent: status }),
        Object.assign(document.createElement("span"), { className: "hint", textContent: STATUS_HINTS[status] }));
      button.onclick = () => this.chooseStatus(status);
      return button;
    }));
  }

  // A status picked: part of the edit (which starts if it was not on); saved with Save like any change.
  async chooseStatus(status) {
    $("status-menu").hidden = true;
    if (!this.editing) {
      if (status === this.item.status) return;
      return this.startEdit({ status });
    }
    this.edit.status = status;
    if (!rankable(this.edit)) this.edit.rank = this.item.rank ?? 0;
    await this.fill();
    this.keepDraft();
  }

  // Cancel: stop editing; with changes, only once the user agrees to lose them.
  async cancelEdit() {
    if (!this.editing) return;
    if (this.hasEditChanges()) {
      const answer = await ask("Discard changes", `Discard your changes to #${this.item.item_id}?`,
        [["discard", "Discard changes"], ["", "Keep editing", true]]);
      if (answer !== "discard") return;
    }
    this.endEdit();
    await this.fill();
  }

  hasEditChanges() {
    return this.editing && (Object.keys(this.changes()).length > 0 || Boolean(this.edit.finalNote.trim()));
  }

  // The edit is over (saved, discarded, or the item left): nothing pending, no draft kept.
  endEdit() {
    if (this.item) localStorage.removeItem(draftKey(this.item.item_id));
    this.edit = null;
    this.baseVersion = null;
  }

  // Before leaving the item (another one, its close button, a reload, logging out): what would be lost, if anything,
  // is lost only once the user agrees. False when the user stays.
  async confirmLeave() {
    if (!this.item || !this.hasUnsaved()) return true;
    const answer = await ask("Unsaved changes", `#${this.item.item_id} has changes that are not saved. Leave them?`,
      [["leave", "Discard changes"], ["", "Stay", true]]);
    if (answer !== "leave") return false;
    $("note-input").value = "";
    this.noteEdit = null;
    return true;
  }

  // Save: every change in one version, only if the item is still at the version the edit started from; the final
  // note after it. A newer version is shown first (see `resolveConflict`).
  async save() {
    if (!this.editing) return false;
    const fields = this.changes(), finalNote = this.edit.finalNote.trim();
    if (!Object.keys(fields).length && !finalNote) {
      this.endEdit();
      await this.fill();
      return true;
    }
    if (Object.keys(fields).length) {
      try {
        await tracker.set(this.item.item_id, fields, this.baseVersion);
      } catch (error) {
        if (!(error instanceof CliError)) throw error;
        const latest = await this.load(this.item.item_id);
        if (latest && latest.version !== this.baseVersion) return this.resolveConflict(fields, finalNote, latest);
        this.onError(error.message);
        await warn("Tracker", error.message);
        return false;
      }
    }
    return this.finishSave(finalNote);
  }

  // The item changed since the edit started: what each newer version changed, by whom; then overwrite (only the
  // fields this edit changes, over the latest version), compare (the history in Diff, this edit as its last entry),
  // or keep editing. The edit is never lost here.
  async resolveConflict(fields, finalNote, latest) {
    const newer = await newerVersions(latest.item_id, this.baseVersion);
    const answer = await ask("A newer version", `#${latest.item_id} changed after you started editing it (v${this.baseVersion}):\n`
      + `${newer}\n\nOverwrite writes only the fields you changed (${Object.keys(fields).join(", ")}).`,
      [["overwrite", "Overwrite"], ["compare", "Compare", true], ["", "Keep editing"]]);
    if (answer === "compare") {
      await history(latest.item_id, { unsaved: unsavedVersion(latest, fields), compare: [latest.version, latest.version + 1] });
      return false;
    }
    if (answer !== "overwrite") return false;
    try {
      await tracker.set(latest.item_id, fields, latest.version);
    } catch (error) {
      if (!(error instanceof CliError)) throw error;
      const again = await this.load(latest.item_id);
      if (again && again.version !== latest.version) return this.resolveConflict(fields, finalNote, again);
      this.onError(error.message);
      await warn("Tracker", error.message);
      return false;
    }
    return this.finishSave(finalNote);
  }

  async finishSave(finalNote) {
    if (finalNote) {
      try {
        await tracker.note(this.item.item_id, finalNote);
      } catch (error) {
        if (!(error instanceof CliError)) throw error;
        await warn("Tracker", `The changes are saved, the final note is not: ${error.message}`);
      }
    }
    this.endEdit();
    this.item = await this.load(this.item.item_id) ?? this.item;
    await this.fill();
    this.onChanged();
    return true;
  }

  // --- the edit kept in this browser ---

  // The edit's changes kept in this browser, a moment after typing stops (removed when there are none).
  keepDraft() {
    clearTimeout(this.draftTimer);
    const itemId = this.item?.item_id;
    this.draftTimer = setTimeout(() => {
      if (!this.editing || this.item?.item_id !== itemId) return;
      const changes = this.changes(), finalNote = this.edit.finalNote;
      if (!Object.keys(changes).length && !finalNote.trim()) return localStorage.removeItem(draftKey(itemId));
      localStorage.setItem(draftKey(itemId), JSON.stringify({ base: this.baseVersion, at: new Date().toISOString(), changes, finalNote }));
    }, 400);
  }

  // An item opened with an edit kept in this browser (a closed tab, a crash): offered back. When the item changed
  // since, the newer versions are said first and the kept edit can be compared with the latest; restored, it keeps
  // the version it started from, so Save shows the newer versions again before writing.
  async offerDraft() {
    const key = draftKey(this.item.item_id);
    let draft = null;
    try {
      draft = JSON.parse(localStorage.getItem(key));
    } catch {
      localStorage.removeItem(key);  // not one this page wrote
    }
    if (!draft?.changes || !session.canWrite || this.item.deleted) return;
    const item = this.item;
    const when = new Date(draft.at).toLocaleString();
    const fieldsText = Object.keys(draft.changes).join(", ") + (draft.finalNote.trim() ? (Object.keys(draft.changes).length ? ", " : "") + "a final note" : "");
    let text = `You have changes to #${item.item_id} that were never saved (${fieldsText}), from ${when}.`;
    const changed = item.version !== draft.base;
    if (changed) text += `\n\nThe item changed since (v${draft.base}):\n${await newerVersions(item.item_id, draft.base)}`;
    for (;;) {
      const answer = await ask("Unsaved changes", text, [["restore", "Restore", true], ...(changed ? [["compare", "Compare"]] : []),
        ["discard", "Discard"], ["", "Later"]]);
      if (answer === "compare") {
        await history(item.item_id, { unsaved: unsavedVersion(item, draft.changes), compare: [item.version, item.version + 1] });
        continue;
      }
      if (answer === "restore") {
        await this.startEdit({ ...draft.changes, finalNote: draft.finalNote }, draft.base);
      } else if (answer === "discard") {
        localStorage.removeItem(key);
      }
      return;
    }
  }

  // --- the body's outline and subsections ---

  // The outline jumps to a heading: in the editor (the cursor put there), or in the rendered body (scrolled to it).
  jumpToSection(section) {
    if (!section) return;
    if (!this.editing) {
      const heading = [...$("preview").querySelectorAll(`H${section.level}`)].find(h => h.textContent.trim() === section.title);
      heading?.scrollIntoView({ block: "start" });
      return;
    }
    const editor = $("editor"), lines = editor.value.split("\n");
    const position = lines.slice(0, section.line).reduce((sum, line) => sum + line.length + 1, 0);
    editor.focus();
    editor.setSelectionRange(position, position);
    // Scroll the line to the middle: its share of the editor's height.
    editor.scrollTop = Math.max(0, (section.line / lines.length) * editor.scrollHeight - editor.clientHeight / 2);
  }

  // + of the outline: a subsection added to the body being edited (the edit starts if it was not on), where the CLI
  // would add it; saved with Save.
  async addSection() {
    if (!this.editing) await this.startEdit();
    if (!this.editing) return;
    const values = await addSection(this.sections.map(section => section.title));
    if (!values) return;
    const result = insertSection(this.edit.body, { title: values.title, level: values.level, text: values.body, after: values.after });
    if (result.error) return warn("Add subsection", result.error);
    this.changed({ body: result.body });
    $("editor").value = result.body;
    this.jumpToSection(parseSections(result.body).sections.find(section => section.line === result.line));
  }

  // --- references ---

  // The references: a pane beside the body while shown; on a phone, a block that is always there (below the sections)
  // and folds, the same switch saying whether it is open.
  applyRefs() {
    const visible = $("refs-toggle").checked;
    $("refs-inline").classList.toggle("checked", visible);
    $("refs-box").hidden = !visible && !isPhone();
    $("refs-box").classList.toggle("open", visible);
    document.querySelector('[data-split="refs"]').hidden = !visible;
    this.showFolds();
  }

  // Show or hide the references pane, remembered in this browser; read only while it shows.
  async toggleRefs() {
    localStorage.setItem(REFS_KEY, String($("refs-toggle").checked));
    this.applyRefs();
    await this.refreshRefs();
  }

  // The references pane's lines: a heading for each direction, then one line per item (a missing or deleted one
  // greyed, not openable), each saying when it is only in the notes.
  async refreshRefs() {
    // Only the latest refresh fills the pane, all at once: two at the same time (a toggle and a reload) never mix.
    const token = this.refsToken = (this.refsToken ?? 0) + 1;
    let refs = null;
    // A phone reads them even folded, for the count on its heading.
    if (this.item && ($("refs-toggle").checked || isPhone())) {
      try {
        refs = await tracker.refs(this.item.item_id);
      } catch (error) {
        if (!(error instanceof CliError)) throw error;
        this.onError(error.message);
      }
    }
    if (token !== this.refsToken) return;
    this.refsCount = refs ? refs.mentions.length + refs.missing.length + refs.mentioned_by.length : null;
    this.showFolds();
    if (!refs) return $("refs").replaceChildren();
    const lines = [];
    const add = (text, id = null, className = id === null ? "label" : "") => {
      const li = Object.assign(document.createElement("li"), { textContent: text, className, title: text });
      if (id !== null) li.dataset.id = id;
      lines.push(li);
    };
    const where = row => (row.in.includes("body") ? "" : "  (in notes)");
    const line = row => `#${row.item_id}  ${row.status}  ${row.title}${where(row)}`;
    add(`MENTIONS (${refs.mentions.length + refs.missing.length})`);
    for (const row of refs.mentions) add(line(row), row.item_id);
    for (const row of refs.missing) add(`#${row.item_id}  (${row.state})${where(row)}`, null, "off");
    add("");
    add(`MENTIONED BY (${refs.mentioned_by.length})`);
    for (const row of refs.mentioned_by) add(line(row), row.item_id);
    $("refs").replaceChildren(...lines);
  }

  // --- notes: each one its own write, never part of Save ---

  // The notes, oldest first, each with its date, writer, mark and last edit; a writer's notes have Edit and Delete
  // (a deleted one, shown greyed when asked, Restore). The note being edited shows its text in a box.
  renderNotes() {
    const notes = this.item?.notes ?? [];
    this.showFolds();
    if (!notes.length) {
      $("notes").innerHTML = "<p><em>No notes yet.</em></p>";
      return;
    }
    const writable = session.canWrite && !this.item.deleted;
    $("notes").innerHTML = notes.map(note => {
      const edited = note.edited ? ` · edited ${escape(note.edited)}${escape(by(note.edited_by))}` : "";
      const actions = !writable ? "" : note.deleted ? `<button class="small" data-act="restore">Restore</button>`
        : `<button class="small" data-act="edit" title="Edit this note">Edit</button><button class="small danger" data-act="delete" title="Delete this note (it can be restored)">Delete</button>`;
      const head = `<div class="note-head"><b>${escape(note.date)}</b>${note.user ? ` · <i>${escape(note.user)}</i>` : ""}`
        + ` · ${escape(noteMark(note))}${edited}${note.deleted ? " · deleted" : ""}<span class="grow"></span><span class="note-actions">${actions}</span></div>`;
      const body = this.noteEdit?.id === note.id
        ? `<textarea class="note-editor mono">${escape(this.noteEdit.text)}</textarea><div class="buttons">`
          + `<button class="small" data-act="cancel-note">Cancel</button><button class="small primary" data-act="save-note">Save note</button></div>`
        : `<div class="note-text">${render(linkedMarkdown(note.expanded_text))}</div>`;
      return `<div class="note${note.deleted ? " deleted" : ""}" data-id="${note.id}">${head}${body}</div>`;
    }).join("");
    const box = $("notes").querySelector(".note-editor");
    if (box) box.oninput = () => { this.noteEdit.text = box.value; };
    else $("notes").scrollTop = $("notes").scrollHeight;
  }

  // A note's raw text as the tracker has it.
  noteText(noteId) {
    return this.item?.notes.find(note => note.id === noteId)?.text ?? "";
  }

  // A click on a note's button: edit it in place, save or cancel that, delete it (asked), restore it.
  async noteAction(event) {
    const act = event.target.closest("button")?.dataset.act;
    const noteId = Number(event.target.closest(".note")?.dataset.id);
    if (!act || !noteId) return;
    if (act === "edit") {
      this.noteEdit = { id: noteId, text: this.noteText(noteId) };
      this.renderNotes();
      $("notes").querySelector(".note-editor")?.focus();
    } else if (act === "cancel-note") {
      this.noteEdit = null;
      this.renderNotes();
    } else if (act === "save-note") {
      const text = this.noteEdit.text.trim();
      if (!text) return warn("Edit note", "A note cannot be empty: delete it instead.");
      if (await this.writeNote(() => tracker.editNote(noteId, text))) this.noteEdit = null;
      this.renderNotes();
    } else if (act === "delete") {
      const answer = await ask("Delete note", `Delete note ${noteId}? It is kept: tick "deleted" above the notes to see it and restore it.`,
        [["delete", "Delete"], ["", "Cancel", true]]);
      if (answer === "delete") await this.writeNote(() => tracker.deleteNote(noteId));
    } else if (act === "restore") {
      await this.writeNote(() => tracker.restoreNote(noteId));
    }
  }

  async addNote() {
    const text = $("note-input").value.trim();
    if (!this.item || !text) return;
    if (await this.writeNote(() => tracker.note(this.item.item_id, text))) $("note-input").value = "";
  }

  // One note write, then the notes read again (the item itself and any edit of it left as they are).
  async writeNote(action) {
    try {
      await action();
    } catch (error) {
      if (!(error instanceof CliError)) throw error;
      this.onError(error.message);
      await warn("Tracker", error.message);
      return false;
    }
    await this.refreshNotes();
    this.onChanged();
    return true;
  }

  async refreshNotes() {
    if (!this.item) return;
    const fresh = await this.load(this.item.item_id);
    if (fresh) this.item.notes = fresh.notes;
    this.renderNotes();
  }

  // --- the item's own writes: delete, restore ---

  async remove() {
    if (!this.item || !await this.confirmLeave()) return;
    const answer = await ask("Delete", `Delete #${this.item.item_id}? It can be restored.`, [["yes", "Delete"], ["", "Cancel", true]]);
    if (answer !== "yes") return;
    this.endEdit();
    await this.write(() => tracker.delete(this.item.item_id));
  }

  // Run one write of the item, read it again and tell the window; false (and a message) when the tracker refused.
  async write(action) {
    try {
      await action();
    } catch (error) {
      if (!(error instanceof CliError)) throw error;
      this.onError(error.message);
      await warn("Tracker", error.message);
      return false;
    }
    this.item = await this.load(this.item.item_id) ?? this.item;
    await this.fill();
    this.onChanged();
    return true;
  }
}

// When an item was created and last changed, and by whom: one line each, the dates and the names in columns.
function datesText(item) {
  const lines = [["created", item.created, item.created_by], [`last change (v${item.version})`, item.changed, item.changed_by]];
  const label = Math.max(...lines.map(line => line[0].length)), date = Math.max(...lines.map(line => line[1].length));
  return lines.map(([name, when, who]) => `${name.padEnd(label)}  ${when.padEnd(date)}  ${who ? `by ${who}` : ""}`.trimEnd()).join("\n");
}

// An edit not saved yet as a version, for the history to compare: the latest version with the edit's changes (what
// Overwrite would write), numbered after it and labelled "unsaved".
function unsavedVersion(latest, changes) {
  const parent = "parent" in changes ? changes.parent || null : latest.parent;
  return { ...latest, ...changes, parent, version: latest.version + 1, label: "unsaved", changed: "unsaved",
    changed_by: session.user, deleted: 0, expanded_body: changes.body ?? latest.expanded_body };
}

// A short text with its references made links (the parent: `#12 «Title»`), as HTML.
function linkedText(text) {
  return render(linkedMarkdown(text)).replace(/^<p>|<\/p>\s*$/g, "");
}
