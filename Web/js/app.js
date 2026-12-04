// The window: the list on the left, the item on the right, as the desktop GUI's main.py. The item shown is the
// page's address (`#341`), so the browser's back and forward (buttons, Alt+Left/Right, the mouse's side buttons)
// walk the items visited, and an item has a link. The login comes first: user and key, checked by the server.
import { CliError, LoginNeeded, rankable, session, tracker, whoAmI } from "./api.js";
import { gravatarUrl } from "./gravatar.js";
import { login, quickAdd, report, warn } from "./dialogs.js";
import { ItemList } from "./list.js";
import { ItemView } from "./view.js";

const $ = id => document.getElementById(id);

const SHORTCUTS = "Ctrl+F search   Ctrl+S save body   Ctrl+Enter note   Ctrl+Shift+D done   Ctrl+E edit   "
  + "Alt+Up/Down move rank   Alt+Left/Right back/forward   F5 refresh   Ctrl+R reload item";

let statusTimer = null;

// The status bar's resting text: the shortcuts, where there is a keyboard and a mouse; nothing on a touch screen.
const restingStatus = () => (matchMedia("(pointer: fine)").matches ? SHORTCUTS : "");

// A message in the status bar for a while, then its resting text again.
function status(message, ms = 6000) {
  $("statusbar").textContent = message;
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => { $("statusbar").textContent = restingStatus(); }, ms);
}

// On a phone the list and the item take turns on the screen: the item while one is open (`item-open`).
const showItemScreen = open => document.body.classList.toggle("item-open", open);

const list = new ItemList({
  onSelected: itemId => {
    if (itemId === null) return clearItem();
    if (itemId !== shownId()) location.hash = String(itemId);
    else showItemScreen(true);
  },
  onMove: (itemId, delta) => moveRank(itemId, delta),
});
const view = new ItemView({ onChanged: () => list.refresh(), onError: message => status(message) });

// The item the address names; null when none.
const addressId = () => (/^#\d+$/.test(location.hash) ? Number(location.hash.slice(1)) : null);
const shownId = () => view.item?.item_id ?? null;

// The address changed (a row picked, a link, back or forward): show its item. Leaving an unsaved body asks first;
// cancelling puts the address back on the item still shown.
async function followAddress() {
  const itemId = addressId();
  if (itemId === null || itemId === shownId()) return;
  if (!await view.showItem(itemId, list.showDeleted)) {
    history.replaceState(null, "", `#${shownId()}`);
    list.select(shownId());
    return;
  }
  list.select(itemId);
  showItemScreen(true);
  updateNavigation();
}

// The filters hid the item shown: the pane is cleared, as in the desktop GUI.
async function clearItem() {
  if (await view.showItem(null)) {
    history.replaceState(null, "", location.pathname);
    showItemScreen(false);
  }
}

// Back and forward enabled as far as the browser says (where it can tell).
function updateNavigation() {
  const navigation = window.navigation;
  $("back").disabled = navigation ? !navigation.canGoBack : false;
  $("forward").disabled = navigation ? !navigation.canGoForward : false;
}

// Alt+Up/Down: one step in the item's ranked list (an unranked item enters it at the end).
async function moveRank(itemId, delta) {
  if (!session.canWrite) return;
  const row = list.rows.find(r => r.item_id === itemId);
  if (!row || !rankable(row)) return;
  // Its list: the children of its parent, or the top level.
  const ranked = list.allRows.filter(r => r.rank !== null && r.parent === row.parent);
  const position = row.rank ?? ranked.length + 1;
  try {
    await tracker.rank(itemId, Math.max(1, position + delta));
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    return status(error.message);
  }
  await list.refresh();
  list.select(itemId);
  await view.reload();
}

async function newItem() {
  if (!session.canWrite) return;
  const values = await quickAdd(list.subjects, view.item?.type ?? "feature");
  if (!values) return;
  let itemId;
  try {
    itemId = await tracker.add(values);
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    return warn("Tracker", error.message);
  }
  await list.refresh();
  if (!list.select(itemId)) list.clearFilters();
  location.hash = String(itemId);
}

async function exportAll() {
  status("Exporting...", 60000);
  try {
    await tracker.export();
    status("Exported: the zip is in your downloads", 8000);
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    status(error.message);
    await warn("Export", error.message);
  }
}

// --- the panes' sizes: each handle drags the size of one box, remembered in this browser ---

const SPLITS = {
  main: { box: "list-pane", axis: "x", sign: 1 },
  outline: { box: "outline-box", axis: "x", sign: 1 },
  refs: { box: "refs-box", axis: "x", sign: -1 },
  notes: { box: "notes-box", axis: "y", sign: -1 },
};

function setSize(name, size) {
  $(SPLITS[name].box).style.flex = `0 0 ${Math.max(60, size)}px`;
}

for (const handle of document.querySelectorAll(".handle")) {
  const name = handle.dataset.split, split = SPLITS[name];
  const saved = localStorage.getItem(`tracker.split.${name}`);
  if (saved) setSize(name, Number(saved));
  handle.addEventListener("pointerdown", down => {
    const box = $(split.box), start = split.axis === "x" ? down.clientX : down.clientY;
    const from = split.axis === "x" ? box.getBoundingClientRect().width : box.getBoundingClientRect().height;
    handle.setPointerCapture(down.pointerId);
    const move = event => {
      const size = from + split.sign * ((split.axis === "x" ? event.clientX : event.clientY) - start);
      setSize(name, size);
      localStorage.setItem(`tracker.split.${name}`, String(Math.round(Math.max(60, size))));
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", () => handle.removeEventListener("pointermove", move), { once: true });
  });
}

// --- shortcuts (none while a dialog is open; the browser's own Ctrl+N and the like are left alone) ---

document.addEventListener("keydown", event => {
  if (document.querySelector("dialog[open]")) return;
  const key = event.key.toLowerCase(), ctrl = event.ctrlKey || event.metaKey;
  const actions = {
    // In the search box already, Ctrl+F is the browser's own find (to look inside the item shown).
    "ctrl+f": () => list.focusSearch(),
    "ctrl+s": () => session.canWrite && view.saveBody(),
    "ctrl+e": () => view.item && view.toggleMode(),
    "ctrl+shift+d": () => session.canWrite && view.close("done"),
    "ctrl+r": () => view.reload(),
    "f5": () => list.refresh(),
  };
  const name = `${ctrl ? "ctrl+" : ""}${event.shiftKey ? "shift+" : ""}${key}`;
  if (name === "ctrl+f" && document.activeElement === $("search")) return;
  if (actions[name]) {
    event.preventDefault();
    actions[name]();
  }
});

// --- the window's buttons, the user menu ---

$("back").addEventListener("click", () => history.back());
$("to-list").addEventListener("click", () => showItemScreen(false));
$("forward").addEventListener("click", () => history.forward());
$("new").addEventListener("click", newItem);
$("export").addEventListener("click", exportAll);
$("download-db").addEventListener("click", async () => {
  status("Downloading the database...", 60000);
  try {
    await tracker.download();
    status("Downloaded: the database is in your downloads", 8000);
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    status(error.message);
    await warn("Download", error.message);
  }
});
// No form is ever sent by the browser itself: each is handled by its own code, and one without a handler yet
// (a dialog not opened) must not reload the page.
document.addEventListener("submit", event => event.preventDefault());
$("report").addEventListener("click", report);
// The toolbar's two menus (the user's, and More: export, download, report): a button opens its menu and closes the
// other; a click anywhere else, or on one of More's actions, closes them.
const MENUS = [["user-button", "user-popup"], ["more-button", "more-popup"]];
for (const [button, popup] of MENUS) {
  $(button).addEventListener("click", event => {
    event.stopPropagation();
    const open = $(popup).hidden;
    for (const [, other] of MENUS) $(other).hidden = true;
    $(popup).hidden = !open;
  });
}
document.addEventListener("click", event => {
  for (const [button, popup] of MENUS) {
    if (!$(button).parentElement.contains(event.target)) $(popup).hidden = true;
  }
});
for (const action of $("more-popup").querySelectorAll("button")) {
  action.addEventListener("click", () => { $("more-popup").hidden = true; });
}

// Back and Forward show on a desktop only in the browser's fullscreen (F11), which hides the browser's own; on a phone
// they always show, as arrows. `fullscreen` on the body, kept in step as the window changes.
function showFullscreen() {
  const full = matchMedia("(display-mode: fullscreen)").matches || Boolean(document.fullscreenElement)
    || (Math.abs(innerWidth - screen.width) <= 2 && Math.abs(innerHeight - screen.height) <= 2);
  document.body.classList.toggle("fullscreen", full);
}
addEventListener("resize", showFullscreen);
document.addEventListener("fullscreenchange", showFullscreen);
showFullscreen();
// --- the user menu's preferences: theme, text size, read only (all kept in this browser) ---

// The theme button names the theme it switches to.
function showThemeButton() {
  $("theme-toggle").textContent = window.trackerPrefs.theme() === "light" ? "☾  Dark mode" : "☀  Light mode";
}
$("theme-toggle").addEventListener("click", () => {
  window.trackerPrefs.setTheme(window.trackerPrefs.theme() === "light" ? "dark" : "light");
  showThemeButton();
});
showThemeButton();
$("text-size").value = window.trackerPrefs.size();
$("text-size").addEventListener("change", () => window.trackerPrefs.setSize($("text-size").value));

// Whether this page may write: the key's permission and this browser's read-only switch. Read only, every writing
// control is hidden (the server refuses a write anyway, for a read-only key), and an item being edited is left.
async function applyAccess() {
  const toggle = $("read-only-toggle");
  toggle.checked = !session.canWrite;
  toggle.disabled = !session.keyCanWrite;  // a read-only key: read only whatever the switch says
  toggle.parentElement.title = session.keyCanWrite
    ? "Nothing can be changed from this browser until switched off (the server is not told)"
    : "This key can only read";
  $("user-who").textContent = `${session.user} · ${session.project}${session.canWrite ? "" : " · read only"}`
    + (session.email ? `\n${session.email}` : "");
  document.body.classList.toggle("read-only", !session.canWrite);
  $("read-only-badge").hidden = session.canWrite;
  if (!session.canWrite && view.editing) {
    view.editing = false;
    await view.fill();
  }
}
$("read-only-toggle").addEventListener("change", async () => {
  // Switching it on while an item's body is unsaved asks first; cancelling leaves it off.
  if ($("read-only-toggle").checked && !await view.confirmLeave()) {
    $("read-only-toggle").checked = false;
    return;
  }
  session.readOnlyHere = $("read-only-toggle").checked;
  await applyAccess();
});

// The project's own icon, in the browser's tab and next to the name in the header, once logged in (before, the
// default one). Asked with the key; shown from memory (a data address), so the key never goes into an address.
async function showProjectIcon() {
  let svg;
  try {
    svg = await tracker.favicon();
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    return;  // the default icon stays
  }
  const url = `data:image/svg+xml,${encodeURIComponent(svg)}`;
  $("brand-icon").src = url;
  for (const link of document.querySelectorAll('link[rel="icon"]')) link.remove();
  document.head.append(Object.assign(document.createElement("link"), { rel: "icon", type: "image/svg+xml", href: url }));
}

// Log out: this browser forgets the user and the key (an unsaved body is offered first).
$("logout").addEventListener("click", async () => {
  if (!await view.confirmLeave()) return;
  session.forget();
  location.replace(location.pathname);
});
window.addEventListener("hashchange", followAddress);
window.addEventListener("beforeunload", event => {
  if (view.dirty) event.preventDefault();
});
// A key that stopped working (changed on the server): log in again. Anything else unexpected goes to the status bar.
window.addEventListener("unhandledrejection", event => {
  event.preventDefault();
  if (event.reason instanceof LoginNeeded) {
    session.forget();
    start("Your key is no longer accepted: log in again.");
  } else status(String(event.reason?.message ?? event.reason));
});

// --- the login, then the window ---

const APP_NAME = "Trackertron2000";

// The user's picture: their Gravatar when they gave an email and it has one, else their initial.
function showAvatar() {
  const picture = $("avatar-picture"), letter = $("avatar-letter");
  letter.textContent = session.user[0].toUpperCase();
  picture.hidden = true;
  letter.hidden = false;
  if (!session.email) return;
  picture.onload = () => { picture.hidden = false; letter.hidden = true; };
  picture.onerror = () => { picture.hidden = true; letter.hidden = false; };
  picture.src = gravatarUrl(session.email, 64);
}

// The user and key checked by the server (the email is not sent: it is for the picture); kept in this browser
// (remember) or this tab. An error message, or null.
async function check(user, key, email, remember) {
  if (!user || !key) return "A user and a key, please.";
  session.user = user;
  session.key = key;
  try {
    await whoAmI();
  } catch (error) {
    session.forget();
    if (error instanceof LoginNeeded) return "Not allowed: that user and key do not match.";
    return error.message;
  }
  session.save(session.user, key, email, remember);
  return null;
}

async function start(message = "") {
  let ready = false;
  if (!message && session.load()) {
    try {
      await whoAmI();
      ready = true;
    } catch (error) {
      if (!(error instanceof CliError)) throw error;
      if (error instanceof LoginNeeded) session.forget();
      message = error instanceof LoginNeeded ? "Your key is no longer accepted: log in again." : error.message;
    }
  }
  if (!ready) await login(check, message);
  $("user-label").textContent = session.user;
  showAvatar();
  await applyAccess();
  showProjectIcon();
  document.title = `${APP_NAME} — ${session.user} · ${session.project}`;
  $("statusbar").textContent = restingStatus();
  await list.refresh();
  await followAddress();
  updateNavigation();
}

start();
