// An error nothing caught (a script that failed to load or to run, even one that stops the page from starting) shown in
// the status bar, in red: on a phone, which has no console to look in, it is the only way to see it. Loaded first, as a
// plain script, so it works even when the page's modules do not. The page's own messages replace it as usual.
(function () {
  function showError(text) {
    const bar = document.getElementById("statusbar");
    if (!bar) return document.addEventListener("DOMContentLoaded", () => showError(text), { once: true });
    bar.textContent = `Error: ${text}`;
    bar.classList.add("error-line");
  }
  window.addEventListener("error", event => {
    const target = event.target;
    // A script or a style that did not load has no message: its address says which. An image that did not load (a
    // picture in an item, the Gravatar) is not the page failing.
    if (target instanceof HTMLScriptElement || target instanceof HTMLLinkElement) showError(`could not load ${target.src || target.href}`);
    else if (!(target instanceof Element)) showError(event.message || String(event.error));
  }, true);
})();
