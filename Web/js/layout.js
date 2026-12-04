// The page's layouts, as style.css has them: a narrow window (a phone, or a desktop window made small), where the list
// and the item take turns; and a phone (a narrow touch screen), which also gets its own item screen and its menus and
// small dialogs as sheets from an edge of the screen. And the actions shown in a row while they fit, the rest in a menu.
export const NARROW = "(max-width: 800px)";
export const PHONE = "(max-width: 800px) and (hover: none) and (pointer: coarse)";
export const isNarrow = () => matchMedia(NARROW).matches;
export const isPhone = () => matchMedia(PHONE).matches;

// --- a phone's sheets: the menus and the small dialogs, which slide in from an edge of the screen ---

// The control last pressed: a sheet comes from the edge of the screen nearest to it.
let pressed = null;
document.addEventListener("pointerdown", event => { pressed = event.target; }, true);

// A sheet from the top when the control that opened it is in the screen's upper half, else from the bottom (where one
// opened by no control, as at the start, comes from).
export function placeSheet(sheet) {
  const box = pressed?.isConnected ? pressed.getBoundingClientRect() : null;
  sheet.classList.toggle("from-top", Boolean(box) && box.top + box.height / 2 < innerHeight / 2);
}

// A close button first in a sheet (style.css shows it only on a phone); `close` closes the sheet.
export function addSheetClose(sheet, close) {
  if (sheet.querySelector(":scope > .sheet-close")) return;
  const button = Object.assign(document.createElement("button"), { type: "button", className: "sheet-close", textContent: "✕", title: "Close" });
  button.setAttribute("aria-label", "Close");
  button.addEventListener("click", event => {
    event.stopPropagation();
    close();
  });
  sheet.prepend(button);
}

// Every menu, whenever it opens: placed, and given its close button (again, when it was filled anew).
for (const menu of document.querySelectorAll(".menu")) {
  new MutationObserver(() => {
    if (menu.hidden) return;
    placeSheet(menu);
    addSheetClose(menu, () => { menu.hidden = true; });
  }).observe(menu, { attributes: true, attributeFilter: ["hidden"] });
}

// Actions in a row while they fit, each [its button in the row, its entry in a menu], one of the two shown: all in the
// row when `inRow`, then the last ones moved into the menu first while the row overflows. `prepare` sets the row up for
// the measure (a title at its whole width) and returns what undoes it.
export function fitActions(row, actions, { inRow = true, prepare = null } = {}) {
  for (const [button, entry] of actions) {
    button.hidden = !inRow;
    entry.hidden = inRow;
  }
  if (!inRow) return;
  const undo = prepare?.();
  for (let i = actions.length - 1; i >= 0 && row.scrollWidth > row.clientWidth; i--) {
    actions[i][0].hidden = true;
    actions[i][1].hidden = false;
  }
  undo?.();
}
