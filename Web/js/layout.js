// The page's layouts, as style.css has them: a narrow window (a phone, or a desktop window made small), where the list
// and the item take turns; and a phone (a narrow touch screen), which also gets its own item screen and menus. And the
// actions shown in a row while they fit, the rest in a menu.
export const NARROW = "(max-width: 800px)";
export const PHONE = "(max-width: 800px) and (hover: none) and (pointer: coarse)";
export const isNarrow = () => matchMedia(NARROW).matches;
export const isPhone = () => matchMedia(PHONE).matches;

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
