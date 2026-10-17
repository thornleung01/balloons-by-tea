/* Behaviour for the shared "More" menu (details.a-more, css/admin-simplify.css):
   closes on an outside click, on Escape (before any drawer or dialog sees the
   key) and right after a menu item is chosen. The folds (details.a-fold) need
   no script. */
(function () {
  "use strict";

  function openMenus() {
    return Array.from(document.querySelectorAll("details.a-more[open]"));
  }

  document.addEventListener("click", (e) => {
    openMenus().forEach((menu) => {
      if (!menu.contains(e.target)) { menu.open = false; return; }
      // A chosen item closes the menu after its own handler has run.
      if (e.target.closest(".a-more-list > button, .a-more-list > a")) setTimeout(() => { menu.open = false; }, 0);
    });
  });

  // Capture phase: an open menu takes the first Escape so a drawer behind it stays open.
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    const menus = openMenus();
    if (!menus.length) return;
    e.stopImmediatePropagation();
    menus.forEach((menu) => {
      menu.open = false;
      const summary = menu.querySelector("summary");
      if (summary) summary.focus();
    });
  }, true);
})();
