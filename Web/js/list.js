// The left pane: the items as a table with filters in labelled groups (search, subject, type, status, open questions,
// closed, deleted) and two orders: the "next" order with rank moves, where each child follows its parent, indented, or
// a column's (a click on its header). The search is the CLI's (`list --search`), asked a moment after typing stops; the
// other filters are instant. The rank, #, type, status and subject columns stay put while the titles scroll sideways.
// The desktop GUI's item_list.py.
import { STATUSES, TYPES, tracker } from "./api.js";
import { paintChosen } from "./colours.js";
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
    this.typeChips = new Map(TYPES.map(name => [name, this.chip(name, "type-chips")]));
    this.statusChips = new Map(STATUSES.map(name => [name, this.chip(name, "status-chips")]));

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
    // The order: Next, or By column (a column header sorts by it, again: reversed). A saved column sort starts in it.
    this.sort = JSON.parse(localStorage.getItem(SORT_KEY) || "null");
    this.orderNext = !this.sort;
    for (const th of document.querySelectorAll("#items th[data-sort]")) {
      th.addEventListener("click", () => {
        const column = th.dataset.sort;
        this.sort = { column, reversed: this.sort?.column === column ? !this.sort.reversed : false };
        localStorage.setItem(SORT_KEY, JSON.stringify(this.sort));
        this.orderNext = false;
        this.applyFilters();
      });
    }
    $("order-next").addEventListener("click", () => {
      this.orderNext = true;
      this.sort = null;
      localStorage.removeItem(SORT_KEY);
      this.applyFilters();
    });
    // By column with no column picked yet: the items by id, until a header is clicked.
    $("order-column").addEventListener("click", () => { this.orderNext = false; this.applyFilters(); });
    // The Tree checkbox: children under their parent in a column's order too (the Next order is always a tree).
    $("tree").checked = localStorage.getItem(TREE_KEY) !== "false";
    $("tree").addEventListener("change", () => {
      localStorage.setItem(TREE_KEY, String($("tree").checked));
      this.applyFilters();
    });
    for (const id of ["only-questions", "show-closed"]) {
      $(id).addEventListener("click", () => { $(id).classList.toggle("checked"); this.applyFilters(); });
    }
    $("show-deleted").addEventListener("click", () => { $("show-deleted").classList.toggle("checked"); this.refresh(); });
    $("clear-filters").addEventListener("click", () => this.clearFilters());
    // A narrow window: the Filters button shows or hides the filters; the ones on show as chips that take them off.
    $("filters-toggle").addEventListener("click", () => {
      $("filters").classList.toggle("expanded");
      this.showActiveFilters();
    });
    $("active-filters").addEventListener("click", event => {
      const index = event.target.closest("button")?.dataset.index;
      if (index !== undefined) this.activeFilters()[Number(index)]?.off();
    });
    this.body.addEventListener("click", event => {
      const tr = event.target.closest("tr");
      if (tr) this.choose(Number(tr.dataset.id));
    });
    $("table-scroll").addEventListener("keydown", event => this.onKey(event));
    // The sideways scrollbar is not shown: the scroll area is made that much taller than its box, which clips it. Its
    // height is measured again whenever the box or the table changes size.
    new ResizeObserver(() => this.fitScroll()).observe($("table-box"));
  }

  chip(name, group) {
    const chip = Object.assign(document.createElement("button"), { textContent: name, className: "chip" });
    chip.addEventListener("click", () => {
      // A checked chip takes the colour of what it filters.
      paintChosen(chip, name, !chip.classList.contains("checked"));
      this.applyFilters();
    });
    $(group).append(chip);
    return chip;
  }

  // The filters on, each as {label, off()}: the search, the subject, each type and status, and the Show toggles.
  activeFilters() {
    const out = [];
    const search = $("search").value.trim();
    // (The search box is not focused, as its own cross does: on a phone that would open the keyboard.)
    if (search) out.push({ label: `“${search}”`, off: () => { $("search").value = ""; $("search-clear").hidden = true; this.runSearch(); } });
    const subject = $("subject-filter");
    if (subject.value) out.push({ label: subject.value, off: () => { subject.value = ""; this.applyFilters(); } });
    for (const chip of [...this.typeChips.values(), ...this.statusChips.values()]) {
      if (chip.classList.contains("checked")) out.push({ label: chip.textContent, name: chip.textContent, off: () => chip.click() });
    }
    for (const [id, label] of [["only-questions", "questions"], ["show-closed", "closed"], ["show-deleted", "deleted"]]) {
      if (this.checked(id)) out.push({ label, off: () => $(id).click() });
    }
    return out;
  }

  // The Filters button's count, and the chips of the filters on (shown while the filters are hidden, in a narrow window).
  showActiveFilters() {
    const active = this.activeFilters(), expanded = $("filters").classList.contains("expanded");
    $("filters-toggle").textContent = `Filters${active.length ? ` (${active.length})` : ""} ${expanded ? "▴" : "▾"}`;
    $("filters-toggle").classList.toggle("checked", expanded);
    $("active-filters").replaceChildren(...active.map((filter, index) => {
      const chip = Object.assign(document.createElement("button"), { className: "chip active-chip", textContent: `${filter.label} ✕`,
        title: "Take this filter off" });
      chip.dataset.index = index;
      if (filter.name) chip.style.borderColor = `var(--${filter.name})`;
      return chip;
    }));
  }

  checked = id => $(id).classList.contains("checked");
  get showDeleted() { return this.checked("show-deleted"); }
  get nextOrder() { return this.orderNext; }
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
    $("order-next").classList.toggle("checked", this.nextOrder);
    $("order-column").classList.toggle("checked", !this.nextOrder);
    // The count, and Clear filters while any filter is on.
    $("list-count").textContent = `${rows.length} item${rows.length === 1 ? "" : "s"}`;
    $("clear-filters").hidden = !($("search").value.trim() || types.size || statuses.size || subject || onlyQuestions
      || this.checked("show-closed") || this.showDeleted);
    this.showActiveFilters();
    for (const th of document.querySelectorAll("#items th[data-sort]")) {
      const sorted = !this.nextOrder && this.sort?.column === th.dataset.sort;
      th.classList.toggle("sorted", sorted);
      th.classList.toggle("reversed", sorted && this.sort.reversed);
    }
    this.rows = rows;
    this.render();
    // The item shown stays shown when the filters hide its row (after a change, or a filter picked): it is marked
    // again when its row comes back.
    if (this.currentId !== null) this.select(this.currentId);
  }

  render() {
    this.body.innerHTML = this.rows.map(row => {
      const title = (row.depth ? "    ".repeat(row.depth - 1) + "↳ " : "") + row.title;
      const closed = ["done", "dropped"].includes(row.status) ? " closed" : "";
      return `<tr data-id="${row.item_id}" class="${closed}"><td class="num lock">${row.rank ?? ""}</td><td class="num lock">${row.item_id}</td>`
        + `<td class="lock type-${escape(row.type)}">${escape(row.type)}</td><td class="lock status-${escape(row.status)}">${escape(row.status)}</td>`
        + `<td class="lock lock-last subject">${escape(row.subject)}</td><td class="title-col">${escape(title)}</td></tr>`;
    }).join("");
    this.fitScroll();
  }

  // The fixed columns' offsets (each one's left edge, from the widths of those before it, as the header has them; a
  // hidden column is 0 wide), and the sideways scrollbar's height, clipped below the box.
  fitScroll() {
    const table = $("items");
    // Exact widths (whole pixels would leave slivers of the titles between columns), in the page's own pixels: a
    // rectangle is measured on screen, after the text size's zoom.
    const zoom = parseFloat(getComputedStyle(document.body).zoom) || 1;
    let left = 0;
    [...table.tHead.rows[0].cells].slice(0, 5).forEach((th, i) => {
      table.style.setProperty(`--lock-${i + 1}`, `${left}px`);
      left += th.getBoundingClientRect().width / zoom;
    });
    // A pixel more than the bar, so a zoom's rounding never leaves a line of it showing.
    const scroll = $("table-scroll"), bar = scroll.offsetHeight - scroll.clientHeight;
    $("table-box").style.setProperty("--hbar", `${bar ? bar + 1 : 0}px`);
  }

  // Show an item as selected (null: none), scrolled into view; false when it is not in the shown rows (it is marked
  // when it comes back).
  select(itemId) {
    this.currentId = itemId;
    const tr = this.body.querySelector(`tr[data-id="${itemId}"]`);
    for (const other of this.body.querySelectorAll("tr.selected")) other.classList.remove("selected");
    if (!tr) return false;
    tr.classList.add("selected");
    tr.scrollIntoView({ block: "nearest" });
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

  // Every filter off: the search, the chips, the subject, Questions, Closed and Deleted (which reloads the live items).
  clearFilters() {
    $("search").value = "";
    $("search-clear").hidden = true;
    this.searchIds = null;
    this.namedIds = new Set();
    for (const chip of [...this.typeChips.values(), ...this.statusChips.values()]) paintChosen(chip, chip.textContent, false);
    $("subject-filter").value = "";
    $("only-questions").classList.remove("checked");
    $("show-closed").classList.remove("checked");
    if (this.showDeleted) {
      $("show-deleted").classList.remove("checked");
      this.refresh();
      return;
    }
    this.applyFilters();
  }

  focusSearch() {
    $("search").focus();
    $("search").select();
  }
}
