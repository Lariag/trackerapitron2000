// This browser's display preferences, applied before the page is drawn (loaded in the head, not as a module) so it never
// shows in the wrong theme or size first: the theme (the browser's own until the user picks one) and the text size.
// The menu that changes them (app.js) calls these again.
window.trackerPrefs = {
  THEME_KEY: "tracker.theme", SIZE_KEY: "tracker.textSize",
  // The text sizes offered, as zoom factors of the whole page.
  SIZES: { small: 0.9, normal: 1, large: 1.15, larger: 1.3 },

  // The theme in use: the one picked here, else the browser's.
  theme() {
    return localStorage.getItem(this.THEME_KEY)
      || (matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark");
  },
  applyTheme() {
    document.documentElement.dataset.theme = this.theme();
  },
  setTheme(theme) {
    localStorage.setItem(this.THEME_KEY, theme);
    this.applyTheme();
  },

  size() {
    const size = localStorage.getItem(this.SIZE_KEY);
    return size in this.SIZES ? size : "normal";
  },
  applySize() {
    document.documentElement.style.setProperty("--zoom", String(this.SIZES[this.size()]));
  },
  setSize(size) {
    localStorage.setItem(this.SIZE_KEY, size);
    this.applySize();
  },
};
window.trackerPrefs.applyTheme();
window.trackerPrefs.applySize();
// While no theme is picked, a change of the browser's follows it.
matchMedia("(prefers-color-scheme: light)").addEventListener("change", () => window.trackerPrefs.applyTheme());
