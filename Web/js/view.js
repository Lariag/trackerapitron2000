// The right pane: one item, in one of two modes (Ctrl+E switches). View mode, the default, only reads: the body and
// the notes rendered, every reference a link to its item, every field and writing action locked in place. Edit mode
// writes: header fields save as soon as they are committed, the body is a plain editor that saves on Ctrl+S (or
// when leaving the item or the mode, after asking), notes are added with Ctrl+Enter, and the actions (done, drop,
// delete...) are one click each. In both, the outline jumps to a heading and the references pane (toggled) lists
// what the item mentions and what mentions it. The desktop GUI's item_view.py.
import { CLOSED, CliError, STATUSES, TYPES, rankable, session, tracker } from "./api.js";
import { addSection, ask, history, warn } from "./dialogs.js";
import { escape, show } from "./markdown.js";

const $ = id => document.getElementById(id);

// The marks of the notes pane: a coloured emoji for each state, so a question and its answer stand out.
const OPEN_QUESTION = "❓", ANSWERED_QUESTION = "✅", ANSWER = "\u{1F4AC}";

// Who wrote something, after its date: `prefix + name + suffix` (` by NAME` by default); nothing when unknown.
const by = (name, prefix = " by ", suffix = "") => (name ? `${prefix}${name}${suffix}` : "");

// One note as the notes pane shows it: the date, the writer, the mark of a question or an answer, the text.
function noteMarkdown(note) {
  let mark = "";
  if (note.question && note.answered_by) mark = `${ANSWERED_QUESTION} *Question ${note.id}, answered in ${note.answered_by}* — `;
  else if (note.question) mark = `${OPEN_QUESTION} *Question ${note.id}, open* — `;
  else if (note.answers.length) mark = `${ANSWER} *Answer ${note.id} to ${note.answers.join(", ")}* — `;
  return `**${note.date}**${by(note.user, " · *", "*")} — ${mark}${note.expanded_text}`;
}

// The parent and children line of an item, as HTML with each one a link: the parent with its title, then the
// children in the next order, each with its rank and status. Empty when it has neither.
function familyHtml(item) {
  const link = (id, text) => `<a href="#${id}">${escape(text)}</a>`;
  const parts = [];
  if (item.parent !== null) parts.push("parent " + link(item.parent, item.expanded_parent || `#${item.parent}`));
  if (item.children?.length) {
    parts.push("children: " + item.children.map(kid => (kid.rank !== null ? `${kid.rank}. ` : "")
      + link(kid.item_id, `#${kid.item_id} ${kid.title}`) + ` (${escape(kid.status)})`).join(", "));
  }
  return parts.join("<br>");
}

const REFS_KEY = "tracker.refsVisible";

// Shows and edits one item. Calls `onChanged()` after any write so the list can refresh, and `onError(message)`
// for the status bar.
export class ItemView {
  constructor({ onChanged, onError }) {
    this.onChanged = onChanged;
    this.onError = onError;
    this.item = null;
    this.editing = false;
    this.dirty = false;
    this.sections = [];
    $("type").replaceChildren(...TYPES.map(type => new Option(type, type)));
    $("status").replaceChildren(...STATUSES.map(status => new Option(status, status)));
    $("refs-toggle").classList.toggle("checked", localStorage.getItem(REFS_KEY) === "true");

    $("title").addEventListener("change", () => this.setField("title", $("title").value.trim()));
    $("title").addEventListener("keydown", event => { if (event.key === "Enter") $("title").blur(); });
    $("type").addEventListener("change", () => this.setField("type", $("type").value));
    $("status").addEventListener("change", () => this.setField("status", $("status").value));
    $("subject").addEventListener("change", () => this.setField("subject", $("subject").value.trim()));
    $("rank").addEventListener("change", () => this.setRank());
    $("parent").addEventListener("change", () => this.setParent());
    $("edit-toggle").addEventListener("click", () => this.toggleMode());
    $("done").addEventListener("click", () => this.close("done"));
    $("drop").addEventListener("click", () => this.close("dropped"));
    $("delete").addEventListener("click", () => this.remove());
    $("restore").addEventListener("click", () => this.write(() => tracker.restore(this.item.item_id)));
    $("history").addEventListener("click", () => this.item && history(this.item.item_id));
    $("reload").addEventListener("click", () => this.reload());
    $("refs-toggle").addEventListener("click", () => this.toggleRefs());
    $("add-section").addEventListener("click", () => this.addSection());
    $("save").addEventListener("click", () => this.saveBody());
    $("add-note").addEventListener("click", () => this.addNote());
    $("editor").addEventListener("input", () => this.setDirty($("editor").value !== this.item?.body));
    $("note-input").addEventListener("keydown", event => {
      if (event.key === "Enter" && event.ctrlKey) { event.preventDefault(); this.addNote(); }
    });
    $("outline").addEventListener("click", event => {
      const li = event.target.closest("li");
      if (li) this.jumpToSection(this.sections[Number(li.dataset.index)]);
    });
    $("refs").addEventListener("click", event => {
      const id = event.target.closest("li")?.dataset.id;
      if (id) location.hash = id;
    });
    this.fill();
  }

  // --- loading ---

  // Show an item (null clears the pane); the pending body is offered for saving first. False when the user cancels.
  async showItem(itemId, deleted = false) {
    if (!await this.confirmLeave()) return false;
    this.item = null;
    if (itemId !== null) {
      try {
        this.item = await tracker.show(itemId, { deleted });
      } catch (error) {
        if (!(error instanceof CliError)) throw error;
        this.onError(error.message);
      }
    }
    await this.fill();
    return true;
  }

  async reload() {
    if (this.item) await this.showItem(this.item.item_id, Boolean(this.item.deleted));
  }

  async fill() {
    const item = this.item;
    $("view-pane").classList.toggle("disabled", !item);
    if (!item) {
      for (const id of ["item-id", "dates", "parent-link"]) $(id).textContent = "";
      $("title").value = $("editor").value = "";
      for (const id of ["preview", "notes", "outline", "refs", "family"]) $(id).replaceChildren();
      $("family").hidden = true;
      this.setDirty(false);
      this.applyMode();
      return;
    }
    $("item-id").textContent = `#${item.item_id}`;
    $("title").value = item.title;
    $("type").value = item.type;
    $("status").value = item.status;
    $("subject").value = item.subject;
    $("rank").value = item.rank ?? 0;
    $("parent").value = item.parent ?? 0;
    $("parent-link").innerHTML = item.parent !== null ? `<a href="#${item.parent}">#${item.parent}</a>` : "none";
    $("family").innerHTML = familyHtml(item);
    $("family").hidden = !$("family").innerHTML;
    const closed = item.closed ? `   closed ${item.closed}` : "", deleted = item.deleted ? "   DELETED" : "";
    $("dates").textContent = `created ${item.created}${by(item.created_by)}${closed}   `
      + `v${item.version} ${item.changed}${by(item.changed_by)}${deleted}`;
    $("editor").value = item.body;
    show($("preview"), item.expanded_body);
    if (item.notes.length) show($("notes"), item.notes.map(noteMarkdown).join("\n\n"));
    else $("notes").innerHTML = "<p><em>No notes yet.</em></p>";
    $("notes").scrollTop = $("notes").scrollHeight;
    $("restore").hidden = !item.deleted;
    for (const id of ["done", "drop", "delete"]) $(id).hidden = Boolean(item.deleted);
    this.setDirty(false);
    this.applyMode();
    await Promise.all([this.refreshOutline(), this.refreshRefs()]);
  }

  // Show and enable what the mode allows: in view mode the rendered body and the notes, every field and writing
  // action locked; in edit mode the editor instead of the rendered body, the note input, and every field and action
  // the item's state allows.
  applyMode() {
    const item = this.item, editing = this.editing && item !== null;
    $("edit-toggle").classList.toggle("checked", this.editing);
    $("editor-box").hidden = !this.editing;
    $("preview").hidden = this.editing;
    $("note-row").hidden = !this.editing;
    $("parent").hidden = !this.editing;
    $("parent-link").hidden = this.editing;
    const refs = $("refs-toggle").classList.contains("checked");
    $("refs-box").hidden = !refs;
    document.querySelector('[data-split="refs"]').hidden = !refs;
    $("title").readOnly = !editing;
    for (const id of ["type", "status", "subject", "parent", "add-section", "delete", "restore"]) $(id).disabled = !editing;
    $("rank").disabled = !(editing && rankable(item));
    $("done").disabled = $("drop").disabled = !(editing && !CLOSED.includes(item.status));
  }

  // Switch modes; leaving edit mode with an unsaved body asks first, and cancelling stays.
  async toggleMode() {
    if (!this.editing && !session.canWrite) return;  // a read-only key never edits
    if (this.editing && !await this.confirmLeave()) return;
    this.editing = !this.editing;
    await this.fill();
  }

  async refreshOutline() {
    // Only the latest refresh fills the outline, as with the references.
    const token = this.outlineToken = (this.outlineToken ?? 0) + 1;
    let sections = [];
    if (this.item) {
      try {
        sections = await tracker.sections(this.item.item_id);
      } catch (error) {
        if (!(error instanceof CliError)) throw error;
        this.onError(error.message);
      }
    }
    if (token !== this.outlineToken) return;
    this.sections = sections;
    $("outline").replaceChildren(...this.sections.map((section, index) => {
      const li = Object.assign(document.createElement("li"), {
        textContent: "    ".repeat(section.level - 1) + section.title, title: section.title,
      });
      li.dataset.index = index;
      return li;
    }));
  }

  // Show or hide the references pane, remembered in this browser; read only while it shows.
  async toggleRefs() {
    const visible = $("refs-toggle").classList.toggle("checked");
    localStorage.setItem(REFS_KEY, String(visible));
    this.applyMode();
    await this.refreshRefs();
  }

  // The references pane's lines: a heading for each direction, then one line per item (a missing or deleted one
  // greyed, not openable), each saying when it is only in the notes.
  async refreshRefs() {
    // Only the latest refresh fills the pane, all at once: two at the same time (a toggle and a reload) never mix.
    const token = this.refsToken = (this.refsToken ?? 0) + 1;
    const lines = [];
    let refs = null;
    if (this.item && $("refs-toggle").classList.contains("checked")) {
      try {
        refs = await tracker.refs(this.item.item_id);
      } catch (error) {
        if (!(error instanceof CliError)) throw error;
        this.onError(error.message);
      }
    }
    if (token !== this.refsToken) return;
    if (!refs) return $("refs").replaceChildren();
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

  // --- body ---

  setDirty(dirty) {
    this.dirty = dirty;
    $("dirty").hidden = !dirty;
    $("save").disabled = !dirty;
  }

  async saveBody() {
    if (!this.item || !this.dirty) return true;
    return this.write(() => tracker.set(this.item.item_id, { body: $("editor").value }));
  }

  // Ask about an unsaved body before leaving the item; false when the user cancels.
  async confirmLeave() {
    if (!this.item || !this.dirty) return true;
    const answer = await ask("Unsaved body", `Save the body of #${this.item.item_id}?`,
      [["save", "Save", true], ["discard", "Discard"], ["", "Cancel"]]);
    if (answer === "save") return this.saveBody();
    if (answer === "discard") { this.setDirty(false); return true; }
    return false;
  }

  // The outline jumps to a heading: in the editor (the cursor put there), or in the rendered body (scrolled to it).
  jumpToSection(section) {
    if (!section) return;
    if (!this.editing) {
      const tag = `H${section.level}`;
      const heading = [...$("preview").querySelectorAll(tag)].find(h => h.textContent.trim() === section.title);
      heading?.scrollIntoView({ block: "start" });
      return;
    }
    const editor = $("editor"), needle = "#".repeat(section.level) + " " + section.title;
    const position = editor.value.indexOf(needle);
    if (position < 0) return;
    editor.focus();
    editor.setSelectionRange(position, position);
    // Scroll the line to the middle: the share of the text before it, of the editor's height.
    const line = editor.value.slice(0, position).split("\n").length;
    const lineHeight = editor.scrollHeight / editor.value.split("\n").length;
    editor.scrollTop = Math.max(0, line * lineHeight - editor.clientHeight / 2);
  }

  async addSection() {
    if (!this.item || !await this.confirmLeave()) return;
    const values = await addSection(this.sections.map(section => section.title));
    if (values) await this.write(() => tracker.addSection(this.item.item_id, values));
  }

  // --- fields, notes, actions ---

  async setField(field, value) {
    if (!this.item || this.item[field] === value) return;
    await this.write(() => tracker.set(this.item.item_id, { [field]: value }));
  }

  async setParent() {
    const value = Number($("parent").value) || 0;
    if (!this.item || (this.item.parent ?? 0) === value) return;
    await this.write(() => tracker.set(this.item.item_id, { parent: value }));
  }

  async setRank() {
    const value = Number($("rank").value) || 0;
    if (!this.item || (this.item.rank ?? 0) === value) return;
    await this.write(() => tracker.rank(this.item.item_id, value));
  }

  async addNote() {
    const text = $("note-input").value.trim();
    if (!this.item || !text) return;
    if (await this.write(() => tracker.note(this.item.item_id, text))) $("note-input").value = "";
  }

  // Close as done or dropped, with the note being written as its final note.
  async close(status) {
    if (!this.editing || !this.item || CLOSED.includes(this.item.status)) return;
    const note = $("note-input").value.trim() || null;
    const action = status === "done" ? tracker.close : tracker.drop;
    if (await this.write(() => action(this.item.item_id, note))) $("note-input").value = "";
  }

  async remove() {
    if (!this.item) return;
    const answer = await ask("Delete", `Delete #${this.item.item_id}? It can be restored.`, [["yes", "Yes", true], ["", "No"]]);
    if (answer === "yes") await this.write(() => tracker.delete(this.item.item_id));
  }

  // Run one write, reload the item and tell the window; false (and a message) when the tracker refused.
  async write(action) {
    try {
      await action();
    } catch (error) {
      if (!(error instanceof CliError)) throw error;
      this.onError(error.message);
      await warn("Tracker", error.message);
      await this.fill();
      return false;
    }
    this.setDirty(false);
    this.item = await tracker.show(this.item.item_id, { deleted: true });
    await this.fill();
    this.onChanged();
    return true;
  }
}
