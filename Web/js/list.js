// The left pane: the items as a table with filters (search, type and status chips, subject, open questions,
// closed/deleted) and two orders: by id, or the "next" order with rank moves, where each child follows its parent,
// indented. The search is the CLI's (`list --search`), asked a moment after typing stops; the other filters are
// instant. The desktop GUI's item_list.py.
import { STATUSES, TYPES, tracker } from "./api.js";
import { escape } from "./markdown.js";

const $ = id => document.getElementById(id);

// The next order of one list's items: doing first, then by rank, the unranked last, by id.
function nextKey(row) {
  return [row.status !== "doing" ? 1 : 0, row.rank === null ? 1 : 0, row.rank ?? 0, row.item_id];
}

function compareKeys(a, b) {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    for (let j = 0; j < a[i].length; j++) if (a[i][j] !== b[i][j]) return a[i][j] - b[i][j];
  }
  return a.length - b.length;
}

// `rows` in the next order as a tree: each child right after its parent (ranked among its siblings), each row a copy
// with its `depth` (0 at the top level). The chain of parents comes from `byId`, every loaded row, so a child keeps
// its place even when its parent is filtered out.
function nextTreeOrder(rows, byId) {
  const chain = row => {
    const keys = [];
    for (let at = row; at; at = byId.get(at.parent)) keys.push(nextKey(at));
    return keys.reverse();
  };
  return rows.map(row => [chain(row), row]).sort((a, b) => compareKeys(a[0], b[0]))
    .map(([keys, row]) => ({ ...row, depth: keys.length - 1 }));
}

// Filters + table. Calls `onSelected(itemId)` (null when nothing) and `onMove(itemId, delta)` for Alt+Up/Down in the
// next order. Call `refresh()` after any write.
export class ItemList {
  constructor({ onSelected, onMove }) {
    this.onSelected = onSelected;
    this.onMove = onMove;
    this.allRows = [];
    this.questionIds = new Set();
    // Ids matching the search text, from the CLI; null while the search box is empty.
    this.searchIds = null;
    this.rows = [];
    this.currentId = null;
    this.body = $("items").tBodies[0];
    this.typeChips = new Map(TYPES.map(name => [name, this.chip(name)]));
    $("chips").append(Object.assign(document.createElement("span"), { className: "chip-gap" }));
    this.statusChips = new Map(STATUSES.map(name => [name, this.chip(name)]));

    let timer = null;
    $("search").addEventListener("input", () => {
      $("search-clear").hidden = !$("search").value;
      clearTimeout(timer);
      timer = setTimeout(() => this.runSearch(), 250);
    });
    // The red cross at the search box's end: clears it, and the list shows everything the other filters let through.
    $("search-clear").addEventListener("click", () => {
      clearTimeout(timer);
      $("search").value = "";
      $("search-clear").hidden = true;
      $("search").focus();
      this.runSearch();
    });
    $("subject-filter").addEventListener("change", () => this.applyFilters());
    for (const id of ["order", "only-questions", "show-closed"]) {
      $(id).addEventListener("click", () => { $(id).classList.toggle("checked"); this.applyFilters(); });
    }
    $("show-deleted").addEventListener("click", () => { $("show-deleted").classList.toggle("checked"); this.refresh(); });
    this.body.addEventListener("click", event => {
      const tr = event.target.closest("tr");
      if (tr) this.choose(Number(tr.dataset.id));
    });
    $("table-box").addEventListener("keydown", event => this.onKey(event));
  }

  chip(name) {
    const chip = Object.assign(document.createElement("button"), { textContent: name, className: "chip" });
    chip.addEventListener("click", () => {
      chip.classList.toggle("checked");
      // A checked chip takes the colour of what it filters.
      chip.style.background = chip.style.borderColor = chip.classList.contains("checked") ? `var(--${name})` : "";
      this.applyFilters();
    });
    $("chips").append(chip);
    return chip;
  }

  checked = id => $(id).classList.contains("checked");
  get showDeleted() { return this.checked("show-deleted"); }
  get nextOrder() { return this.checked("order"); }

  // Reload everything, keep the selection when the item is still shown.
  async refresh() {
    [this.allRows, this.questionIds] = await Promise.all([tracker.list(this.showDeleted), tracker.openQuestionIds()]);
    const select = $("subject-filter"), current = select.value;
    const subjects = [...new Set(this.allRows.map(row => row.subject).filter(Boolean))]
      .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
    select.replaceChildren(new Option("All subjects", ""), ...subjects.map(subject => new Option(subject, subject)));
    if (subjects.includes(current)) select.value = current;
    await this.runSearch();
  }

  get subjects() { return [...$("subject-filter").options].slice(1).map(option => option.value); }

  // Ask the CLI which items match the search text, then filter.
  async runSearch() {
    const query = $("search").value.trim();
    this.searchIds = query ? await tracker.searchIds(query, this.showDeleted) : null;
    this.applyFilters();
  }

  // Filter and order the loaded rows; the search part uses the ids the CLI last returned.
  applyFilters() {
    const types = new Set([...this.typeChips].filter(([, chip]) => chip.classList.contains("checked")).map(([name]) => name));
    const statuses = new Set([...this.statusChips].filter(([, chip]) => chip.classList.contains("checked")).map(([name]) => name));
    const subject = $("subject-filter").value || null;
    const onlyQuestions = this.checked("only-questions");
    // An open question is worth seeing even on a closed item.
    const hideClosed = !statuses.size && !this.checked("show-closed") && !onlyQuestions;
    let rows = this.allRows.filter(row =>
      (!types.size || types.has(row.type)) && (!statuses.size || statuses.has(row.status))
      && (!onlyQuestions || this.questionIds.has(row.item_id)) && !(hideClosed && ["done", "dropped"].includes(row.status))
      && (!subject || row.subject === subject) && (this.searchIds === null || this.searchIds.has(row.item_id)));
    if (this.nextOrder) rows = nextTreeOrder(rows, new Map(this.allRows.map(row => [row.item_id, row])));
    this.rows = rows;
    this.render();
    if (this.currentId !== null && !this.select(this.currentId)) {
      this.currentId = null;
      this.onSelected(null);
    }
  }

  render() {
    this.body.innerHTML = this.rows.map(row => {
      const title = (row.depth ? "    ".repeat(row.depth - 1) + "↳ " : "") + row.title;
      const closed = ["done", "dropped"].includes(row.status) ? " closed" : "";
      return `<tr data-id="${row.item_id}" class="${closed}"><td class="num">${row.rank ?? ""}</td><td class="num">${row.item_id}</td>`
        + `<td class="type-${escape(row.type)}">${escape(row.type)}</td><td class="status-${escape(row.status)}">${escape(row.status)}</td>`
        + `<td class="subject">${escape(row.subject)}</td><td class="title-col">${escape(title)}</td></tr>`;
    }).join("");
  }

  // Show an item as selected, scrolled into view; false when it is not in the shown rows.
  select(itemId) {
    const tr = this.body.querySelector(`tr[data-id="${itemId}"]`);
    for (const other of this.body.querySelectorAll("tr.selected")) other.classList.remove("selected");
    if (!tr) return false;
    tr.classList.add("selected");
    tr.scrollIntoView({ block: "nearest" });
    this.currentId = itemId;
    return true;
  }

  // The user picked a row: selected, and the window told (a row picked again opens it again, on a phone).
  choose(itemId) {
    this.select(itemId);
    this.onSelected(itemId);
  }

  // Up/Down move the selection; Alt+Up/Down move the item's rank in the next order.
  onKey(event) {
    if (!["ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    const delta = event.key === "ArrowUp" ? -1 : 1;
    if (event.altKey) {
      if (this.currentId !== null && this.nextOrder) this.onMove(this.currentId, delta);
      return;
    }
    const index = this.rows.findIndex(row => row.item_id === this.currentId);
    const next = this.rows[Math.max(0, Math.min(this.rows.length - 1, index + delta))];
    if (next) this.choose(next.item_id);
  }

  clearFilters() {
    $("search").value = "";
    $("search-clear").hidden = true;
    this.searchIds = null;
    for (const chip of [...this.typeChips.values(), ...this.statusChips.values()]) {
      chip.classList.remove("checked");
      chip.style.background = chip.style.borderColor = "";
    }
    this.applyFilters();
  }

  focusSearch() {
    $("search").focus();
    $("search").select();
  }
}
