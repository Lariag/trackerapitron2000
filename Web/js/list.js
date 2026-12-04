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

// Two chains of next-order keys compared level by level; `reversed` reverses the order among siblings at every level,
// a parent still before its children (a shorter chain first).
function compareKeys(a, b, reversed = false) {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    for (let j = 0; j < a[i].length; j++) {
      if (a[i][j] !== b[i][j]) return (reversed ? -1 : 1) * (a[i][j] - b[i][j]);
    }
  }
  return a.length - b.length;
}

// The orders a column header sorts by, first click; a second click reverses it. Ties go by id, ascending.
const TYPE_ORDER = ["feature", "bug", "debt", "problem", "spec"];
const STATUS_ORDER = ["doing", "open", "postponed", "draft", "done", "dropped"];
const byText = field => (a, b) => (a[field] || "").localeCompare(b[field] || "", undefined, { sensitivity: "base" });
const byList = (field, order) => (a, b) => order.indexOf(a[field]) - order.indexOf(b[field]);
const SORTS = {
  id: (a, b) => b.item_id - a.item_id,  // the newest first
  type: byList("type", TYPE_ORDER),
  status: byList("status", STATUS_ORDER),
  subject: byText("subject"),
  title: byText("title"),
};
const SORT_KEY = "tracker.sort";
const TREE_KEY = "tracker.tree";

// `rows` sorted by a column, reversed or not. Rank keeps the ranked items first either way, as the next order's tree
// (children indented under their parent; reversed: each level's order backwards, a parent still above its children),
// and the unranked after them by id.
// With `tree`, children stay under their parent (indented), each level sorted by the column; without, all flat.
function sortRows(rows, column, reversed, byId, tree) {
  const flat = list => (tree ? list : list.map(row => ({ ...row, depth: 0 })));
  if (column === "rank") {
    const ranked = flat(nextTreeOrder(rows.filter(row => row.rank !== null), byId, reversed));
    const unranked = rows.filter(row => row.rank === null).sort((a, b) => a.item_id - b.item_id);
    return [...ranked, ...flat(unranked)];
  }
  const sorted = (reversed ? (a, b) => SORTS[column](b, a) : SORTS[column]);
  const compare = (a, b) => sorted(a, b) || a.item_id - b.item_id;
  if (!tree) return flat([...rows].sort(compare));
  // Each row with its chain of ancestors (from every loaded row, so a child keeps its place under a parent the filters
  // hide): compared level by level, a parent (a shorter chain) before its children.
  const chain = row => {
    const ancestors = [];
    for (let at = row; at; at = byId.get(at.parent)) ancestors.push(at);
    return ancestors.reverse();
  };
  return rows.map(row => [chain(row), row]).sort(([a], [b]) => {
    for (let i = 0; i < Math.min(a.length, b.length); i++) {
      const order = a[i] === b[i] ? 0 : compare(a[i], b[i]);
      if (order) return order;
    }
    return a.length - b.length;
  }).map(([ancestors, row]) => ({ ...row, depth: ancestors.length - 1 }));
}

// `rows` in the next order as a tree: each child right after its parent (ranked among its siblings), each row a copy
// with its `depth` (0 at the top level). The chain of parents comes from `byId`, every loaded row, so a child keeps
// its place even when its parent is filtered out.
function nextTreeOrder(rows, byId, reversed = false) {
  const chain = row => {
    const keys = [];
    for (let at = row; at; at = byId.get(at.parent)) keys.push(nextKey(at));
    return keys.reverse();
  };
  return rows.map(row => [chain(row), row]).sort((a, b) => compareKeys(a[0], b[0], reversed))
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
    // Ids named in the search box (`#12`): always listed.
    this.namedIds = new Set();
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
    // A column header sorts by it (again: reversed); the next order and a column sort take each other's place.
    this.sort = JSON.parse(localStorage.getItem(SORT_KEY) || "null");
    for (const th of document.querySelectorAll("#items th[data-sort]")) {
      th.addEventListener("click", () => {
        const column = th.dataset.sort;
        this.sort = { column, reversed: this.sort?.column === column ? !this.sort.reversed : false };
        localStorage.setItem(SORT_KEY, JSON.stringify(this.sort));
        $("order").classList.remove("checked");
        this.applyFilters();
      });
    }
    // Runs before the toggle below: still unchecked here means Next order is being switched on.
    $("order").addEventListener("click", () => {
      if ($("order").classList.contains("checked")) return;
      this.sort = null;
      localStorage.removeItem(SORT_KEY);
    });
    if (this.sort) $("order").classList.remove("checked");
    // The Tree checkbox: children under their parent in a column's order too (the Next order is always a tree).
    $("tree").checked = localStorage.getItem(TREE_KEY) !== "false";
    $("tree").addEventListener("change", () => {
      localStorage.setItem(TREE_KEY, String($("tree").checked));
      this.applyFilters();
    });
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
  get tree() { return $("tree").checked; }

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
  // An item named in the search box (`#12`) is always listed, whatever the other filters: searching the texts for its
  // id would only find what its references already show. The rest of the text is searched as usual.
  async runSearch() {
    const text = $("search").value;
    this.namedIds = new Set([...text.matchAll(/#(\d+)\b/g)].map(match => Number(match[1])));
    const query = text.replace(/#\d+\b/g, " ").trim();
    this.searchIds = query ? await tracker.searchIds(query, this.showDeleted)
      : this.namedIds.size ? new Set() : null;  // only ids: nothing else is listed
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
    let rows = this.allRows.filter(row => this.namedIds?.has(row.item_id) || (!types.size || types.has(row.type)) && (!statuses.size || statuses.has(row.status))
      && (!onlyQuestions || this.questionIds.has(row.item_id)) && !(hideClosed && ["done", "dropped"].includes(row.status))
      && (!subject || row.subject === subject) && (this.searchIds === null || this.searchIds.has(row.item_id)));
    const byId = new Map(this.allRows.map(row => [row.item_id, row]));
    if (this.sort && !this.nextOrder) rows = sortRows(rows, this.sort.column, this.sort.reversed, byId, this.tree);
    else if (this.nextOrder) rows = nextTreeOrder(rows, byId);
    for (const th of document.querySelectorAll("#items th[data-sort]")) {
      const sorted = !this.nextOrder && this.sort?.column === th.dataset.sort;
      th.classList.toggle("sorted", sorted);
      th.classList.toggle("reversed", sorted && this.sort.reversed);
    }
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
    this.namedIds = new Set();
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
