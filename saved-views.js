"use strict";

/*
  SAVED VIEWS
  The camera icon in the navigation bar below the 3D view opens a small list of views:
  "Save view" keeps the current perspective (position, direction and
  navigation mode, e.g. a street view in walk mode) with a small
  picture. Clicking a view glides back to it; keys 1-9 jump to the
  first nine views. Views can be renamed (double-click the name) and
  deleted.

  Views last for this browser session (this tab, also after a reload)
  and are not shared with others.

  Needs from app.js: viewer, placeCamera, getCurrentTarget, navigation,
  setNavigationMode.

  Include after app.js:
    <script src="./saved-views.js"></script>
*/

(function () {
  var STORE = "savedViews:" + window.location.pathname;
  var views = load();
  var panel = null;
  var button = null;
  var animation = 0;

  var ICON =
    '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"' +
    ' stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M3 8h3.5l1.8-2.5h7.4L17.5 8H21v11H3z"/><circle cx="12" cy="13" r="3.5"/></svg>';

  var CSS = [
    ".views-button { display: inline-flex; align-items: center; justify-content: center; padding: 1px 2px;",
    "  border: 0; background: none; color: inherit; cursor: pointer; }",
    ".views-button[aria-pressed='true'] { color: #ffffff; background: #2a2a2a; }",
    ".views-panel { position: absolute; right: 12px; bottom: 72px; z-index: 7; width: 270px;",
    "  max-width: calc(100% - 24px); max-height: calc(100% - 150px); overflow: auto; box-sizing: border-box;",
    "  padding: 9px 10px 10px; border: 1px solid #3a3a3a; background: rgba(0, 0, 0, 0.86);",
    "  color: #dddddd; font-size: 11px; line-height: 1.4; }",
    ".views-panel[hidden] { display: none; }",
    ".views-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 7px; }",
    ".views-head span { color: #ffffff; font-size: 10px; letter-spacing: 0.08em; text-transform: uppercase; }",
    ".views-panel button { min-height: 0; padding: 4px 9px; border: 1px solid #555555; border-radius: 0;",
    "  color: #dddddd; background: #111111; font: inherit; font-size: 10px; letter-spacing: 0.06em;",
    "  text-transform: uppercase; cursor: pointer; }",
    ".views-panel button:hover { color: #ffffff; border-color: #aaaaaa; }",
    ".views-panel .views-close { border: 0; padding: 0 4px; background: none; font-size: 16px; line-height: 1;",
    "  text-transform: none; }",
    ".views-save { width: 100%; margin-bottom: 8px; }",
    ".views-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; }",
    ".views-item { display: grid; grid-template-columns: 64px 1fr auto; gap: 8px; align-items: center;",
    "  padding: 4px; border: 1px solid transparent; cursor: pointer; }",
    ".views-item:hover, .views-item:focus-visible { border-color: #555555; outline: none; }",
    ".views-item img, .views-item .views-noimg { width: 64px; height: 40px; object-fit: cover; display: block;",
    "  background: #1b1b1b; }",
    ".views-name { color: #ffffff; overflow-wrap: anywhere; outline: none; }",
    ".views-name[contenteditable='true'] { border-bottom: 1px solid #aaaaaa; }",
    ".views-meta { color: #8d8d8d; font-size: 10px; }",
    ".views-item .views-delete { border: 0; padding: 0 4px; background: none; font-size: 14px;",
    "  text-transform: none; color: #8d8d8d; }",
    ".views-empty { color: #8d8d8d; margin: 2px 0 0; }"
  ].join("\n");


  /* ------------------------------------------------------------------------ */
  /* STORAGE                                                                  */
  /* ------------------------------------------------------------------------ */

  function load() {
    try {
      return JSON.parse(window.sessionStorage.getItem(STORE) || "[]") || [];
    } catch (error) {
      return [];
    }
  }

  function save() {
    try {
      window.sessionStorage.setItem(STORE, JSON.stringify(views));
    } catch (error) {
      /* Full: keep the views but drop the pictures */
      try {
        window.sessionStorage.setItem(STORE, JSON.stringify(views.map(function (view) {
          return Object.assign({}, view, { thumb: null });
        })));
      } catch (inner) {
        /* storage unavailable: views last until reload */
      }
    }
  }

  function status(text, kind) {
    if (typeof window.setStatus === "function") {
      window.setStatus(text, kind || "idle");
    }
  }


  /* ------------------------------------------------------------------------ */
  /* CAMERA                                                                   */
  /* ------------------------------------------------------------------------ */

  function currentMode() {
    return window.navigation && navigation.mode ? navigation.mode : null;
  }

  function thumbnail() {
    try {
      var canvas = viewer.renderer.domElement;
      var small = document.createElement("canvas");
      small.width = 160;
      small.height = 100;

      var ratio = canvas.width / canvas.height;
      var sw = canvas.width, sh = canvas.height;
      if (ratio > 1.6) {
        sw = canvas.height * 1.6;
      } else {
        sh = canvas.width / 1.6;
      }

      small.getContext("2d").drawImage(
        canvas, (canvas.width - sw) / 2, (canvas.height - sh) / 2, sw, sh, 0, 0, 160, 100
      );

      return small.toDataURL("image/jpeg", 0.7);
    } catch (error) {
      return null;
    }
  }

  function saveCurrentView() {
    if (!window.viewer || typeof window.getCurrentTarget !== "function") {
      return;
    }

    var view = viewer.scene.view;
    var target = window.getCurrentTarget();
    var mode = currentMode();

    var scan = window.state && state.activeScan;
    var scanName = scan
      ? (typeof window.displayScanName === "function" ? window.displayScanName(scan) : scan.name)
      : "";

    views.push({
      name: "View " + (views.length + 1),
      position: view.position.toArray(),
      target: [target.x, target.y, target.z],
      mode: mode,
      scan: scanName,
      thumb: thumbnail()
    });

    save();
    render();
    status("View " + views.length + " saved" + (views.length <= 9 ? " · key " + views.length : ""));
  }

  function easeInOut(t) {
    return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
  }

  /* Glides from the current view to the saved one */
  function goTo(index) {
    var saved = views[index];

    if (!saved || !window.viewer || typeof window.placeCamera !== "function") {
      return;
    }

    window.cancelAnimationFrame(animation);

    if (saved.mode && saved.mode !== currentMode() && typeof window.setNavigationMode === "function") {
      window.setNavigationMode(saved.mode, true);
    }

    var view = viewer.scene.view;
    var startPosition = view.position.clone();
    var startTarget = window.getCurrentTarget().clone();
    var endPosition = view.position.clone().fromArray(saved.position);
    var endTarget = view.position.clone().fromArray(saved.target);

    var distance = startPosition.distanceTo(endPosition);
    var duration = Math.min(1600, 500 + distance * 4);
    var start = performance.now();

    var reduceMotion =
      window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    function step(now) {
      var t = reduceMotion ? 1 : Math.min(1, (now - start) / duration);
      var k = easeInOut(t);

      window.placeCamera(
        startPosition.clone().lerp(endPosition, k),
        startTarget.clone().lerp(endTarget, k)
      );

      if (t < 1) {
        animation = window.requestAnimationFrame(step);
      } else {
        animation = 0;
        status(saved.name + (saved.scan ? " · saved with " + saved.scan : ""));
      }
    }

    animation = window.requestAnimationFrame(step);
  }

  function remove(index) {
    views.splice(index, 1);
    save();
    render();
  }

  function rename(index, name) {
    var clean = String(name || "").replace(/\s+/g, " ").trim();

    if (views[index] && clean) {
      views[index].name = clean.slice(0, 60);
      save();
    }

    render();
  }


  /* ------------------------------------------------------------------------ */
  /* PANEL                                                                    */
  /* ------------------------------------------------------------------------ */

  function render() {
    if (!panel) {
      return;
    }

    var list = panel.querySelector(".views-list");
    list.innerHTML = "";

    panel.querySelector(".views-empty").hidden = views.length > 0;

    views.forEach(function (saved, index) {
      var item = document.createElement("li");
      item.className = "views-item";
      item.tabIndex = 0;
      item.title = "Go to this view" + (index < 9 ? " (key " + (index + 1) + ")" : "");

      var picture;
      if (saved.thumb) {
        picture = document.createElement("img");
        picture.src = saved.thumb;
        picture.alt = "";
      } else {
        picture = document.createElement("div");
        picture.className = "views-noimg";
      }

      var text = document.createElement("div");

      var name = document.createElement("div");
      name.className = "views-name";
      name.textContent = saved.name;
      name.title = "Double-click to rename";

      var meta = document.createElement("div");
      meta.className = "views-meta";
      meta.textContent = [
        index < 9 ? "Key " + (index + 1) : "",
        saved.mode ? saved.mode.charAt(0).toUpperCase() + saved.mode.slice(1) : "",
        saved.scan || ""
      ].filter(Boolean).join(" · ");

      text.append(name, meta);

      var del = document.createElement("button");
      del.type = "button";
      del.className = "views-delete";
      del.innerHTML = "&times;";
      del.title = "Delete view";
      del.setAttribute("aria-label", "Delete " + saved.name);

      item.append(picture, text, del);

      item.addEventListener("click", function (event) {
        if (event.target === del || name.isContentEditable) {
          return;
        }
        goTo(index);
      });

      item.addEventListener("keydown", function (event) {
        if (event.key === "Enter" && !name.isContentEditable) {
          goTo(index);
        }
      });

      del.addEventListener("click", function (event) {
        event.stopPropagation();
        remove(index);
      });

      name.addEventListener("dblclick", function (event) {
        event.stopPropagation();
        name.contentEditable = "true";
        name.focus();
        document.getSelection().selectAllChildren(name);
      });

      name.addEventListener("keydown", function (event) {
        if (event.key === "Enter") {
          event.preventDefault();
          name.blur();
        } else if (event.key === "Escape") {
          name.textContent = saved.name;
          name.blur();
        }
      });

      name.addEventListener("blur", function () {
        if (name.isContentEditable) {
          name.contentEditable = "false";
          rename(index, name.textContent);
        }
      });

      list.appendChild(item);
    });
  }

  function setOpen(open) {
    if (!panel) {
      return;
    }

    panel.hidden = !open;

    if (button) {
      button.setAttribute("aria-pressed", String(open));
    }

    if (open) {
      render();
    }
  }

  function createPanel() {
    var canvas = window.viewer && viewer.renderer && viewer.renderer.domElement;
    var host = canvas && canvas.parentElement;

    if (!host) {
      return;
    }

    panel = document.createElement("div");
    panel.className = "views-panel";
    panel.hidden = true;
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "Saved views");

    panel.innerHTML =
      '<div class="views-head"><span>Saved views</span>' +
        '<button type="button" class="views-close" aria-label="Close">&times;</button></div>' +
      '<button type="button" class="views-save">Save current view</button>' +
      '<p class="views-empty">No views yet. Move to a perspective, e.g. a street view in walk mode, and save it.</p>' +
      '<ul class="views-list"></ul>';

    panel.querySelector(".views-save").addEventListener("click", saveCurrentView);
    panel.querySelector(".views-close").addEventListener("click", function () {
      setOpen(false);
    });

    /* Typing and scrolling in the panel must not move the 3D camera */
    ["pointerdown", "wheel", "keydown"].forEach(function (type) {
      panel.addEventListener(type, function (event) {
        event.stopPropagation();
      });
    });

    host.appendChild(panel);
  }

  function addButton() {
    var bar = document.querySelector(".viewer-toolbar");

    if (!bar || document.getElementById("savedViewsButton")) {
      return;
    }

    button = document.createElement("button");
    button.id = "savedViewsButton";
    button.type = "button";
    button.className = "views-button";
    button.innerHTML = ICON;
    button.title = "Saved views (keys 1-9 jump to them)";
    button.setAttribute("aria-label", "Saved views");
    button.setAttribute("aria-pressed", "false");

    button.addEventListener("click", function () {
      if (!panel) {
        createPanel();
      }
      setOpen(panel ? panel.hidden : false);
    });

    /* Last icon of the navigation bar below the 3D view */
    bar.appendChild(button);
  }

  /* Keys 1-9 jump to the saved views */
  function onKey(event) {
    if (event.metaKey || event.ctrlKey || event.altKey || !/^[1-9]$/.test(event.key)) {
      return;
    }

    var target = event.target;
    if (target && (/^(input|textarea|select)$/i.test(target.tagName) || target.isContentEditable)) {
      return;
    }

    var index = Number(event.key) - 1;

    if (views[index]) {
      event.preventDefault();
      goTo(index);
    }
  }

  function start() {
    var style = document.createElement("style");
    style.id = "saved-views-style";
    style.textContent = CSS;
    document.head.appendChild(style);

    /* Wait a moment so the other toolbar buttons exist */
    window.setTimeout(addButton, 0);
    window.addEventListener("keydown", onKey);
  }

  window.SavedViews = {
    save: saveCurrentView,
    goTo: goTo,
    list: function () {
      return views.slice();
    }
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start, { once: true });
  } else {
    start();
  }
})();
