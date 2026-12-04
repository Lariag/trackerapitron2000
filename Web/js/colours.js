// The colour of a type or a status on a button chosen for it (a filter chip, the New item's type): its colour as the
// background and border, and the text colour that reads on it (`--on-NAME` in style.css, dark by default).
export function paintChosen(button, name, chosen) {
  button.classList.toggle("checked", chosen);
  button.style.background = button.style.borderColor = chosen ? `var(--${name})` : "";
  button.style.color = chosen ? `var(--on-${name}, var(--on-colour))` : "";
}
