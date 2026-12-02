"use strict";

/*
  ACCESS GATE
  Files whose name starts with "p_" (or that sit in a folder whose name
  starts with "p_") are protected. They only appear in the library, as
  icons and on the timeline after the password has been entered.

  - When the page opens and protected files exist, a dialog asks for
    the password. "Skip" shows only the unprotected files.
  - The key button (below "Read Me", next to "Timeline") opens the
    dialog again, or locks
    the protected files again.
  - An unlock is remembered in this browser until "Lock" is pressed.

  Settings in location-config.js:
    accessPasswordHash: "…",   SHA-256 of the password (see below)
    protectedPrefix: "p_",     optional, "p_" by default

  New password: open the page, press F12, and in the Console type
    AccessGate.hash("new password")
  then copy the result into accessPasswordHash.

  Note: this hides files in the viewer. The files themselves are still
  reachable for anyone who knows their address.

  Include before app.js:
    <script src="./access-gate.js"></script>
*/

(function () {
  var config = window.LOCATION_CONFIG || {};

  var PASSWORD_HASH =
    String(config.accessPasswordHash || "").trim().toLowerCase();

  var PREFIX =
    String(config.protectedPrefix || "p_").toLowerCase();

  var SITE =
    window.location.pathname.replace(/\/[^/]*$/, "/");

  var UNLOCK_KEY = "accessGate:unlocked:" + SITE;
  var SKIP_KEY = "accessGate:skipped:" + SITE;

  var enabled = Boolean(PASSWORD_HASH);
  var unlocked = enabled && readStorage(window.localStorage, UNLOCK_KEY) === PASSWORD_HASH;
  var hiddenCount = 0;
  var promptScheduled = false;

  var dialog = null;
  var keyButton = null;

  var ICON_LOCKED =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="8" cy="12" r="4"/>' +
    '<path d="M12 12h9M18 12v3M21 12v2"/></svg>';

  var ICON_UNLOCKED =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="8" cy="12" r="4"/>' +
    '<path d="M12 12h9M18 12v3M21 12v2"/><circle class="fill" cx="8" cy="12" r="1.4"/></svg>';

  var CSS = [
    ".access-key-button { display: inline-flex; align-items: center; justify-content: center;",
    "  gap: 6px; }",
    ".access-key-button svg { width: 15px; height: 15px; fill: none; stroke: currentColor;",
    "  stroke-width: 1.8; stroke-linecap: round; }",
    ".access-key-button svg .fill { fill: currentColor; stroke: none; }",
    ".access-key-button[aria-pressed='true'] { color: #ffffff; border-color: #aaaaaa; }",
    ".access-dialog { width: min(420px, calc(100vw - 2rem)); }",
    ".access-dialog form { margin: 0; }",
    ".access-dialog .description-dialog-body p { margin: 0 0 1rem; line-height: 1.5; }",
    ".access-input { display: block; width: 100%; box-sizing: border-box; margin: 0 0 0.6rem;",
    "  padding: 0.65rem 0.75rem; border: 1px solid rgba(0, 0, 0, 0.35); border-radius: 0;",
    "  background: rgba(255, 255, 255, 0.85); color: #1d1d1b; font: inherit; font-size: 14px; }",
    ".access-input:focus { outline: 2px solid #1d1d1b; outline-offset: 0; }",
    ".access-error { min-height: 1.3em; margin: 0 0 0.8rem; color: #9b1c1c; font-size: 12px; }",
    ".access-actions { display: flex; gap: 0.6rem; justify-content: flex-end; flex-wrap: wrap; }",
    ".access-actions button { min-height: 34px; padding: 0 14px; border: 1px solid #1d1d1b;",
    "  border-radius: 0; font: inherit; font-size: 11px; font-weight: 700; letter-spacing: 0.08em;",
    "  text-transform: uppercase; cursor: pointer; }",
    ".access-primary { color: #ffffff; background: #1d1d1b; }",
    ".access-primary:hover { background: #000000; }",
    ".access-secondary { color: #1d1d1b; background: transparent; }",
    ".access-secondary:hover { background: rgba(0, 0, 0, 0.08); }"
  ].join("\n");


  /* ------------------------------------------------------------------------ */
  /* RULES                                                                    */
  /* ------------------------------------------------------------------------ */

  function readStorage(storage, key) {
    try {
      return storage.getItem(key);
    } catch (error) {
      return null;
    }
  }

  function writeStorage(storage, key, value) {
    try {
      if (value === null) {
        storage.removeItem(key);
      } else {
        storage.setItem(key, value);
      }
    } catch (error) {
      /* storage unavailable: the choice lasts until reload */
    }
  }

  function startsWithPrefix(name) {
    var part = String(name || "").trim();

    try {
      part = decodeURIComponent(part);
    } catch (error) {
      /* keep the raw name */
    }

    return part.toLowerCase().indexOf(PREFIX) === 0;
  }

  /* p_ at the start of the file name or of any folder on its path */
  function isProtected(scan) {
    if (!scan) {
      return false;
    }

    var path =
      String(scan.path || scan.url || "")
        .split(/[?#]/)[0]
        .replace(/^https?:\/\/[^/]+/i, "");

    var parts =
      path.split("/").filter(Boolean);

    if (scan.folderPath) {
      parts = parts.concat(String(scan.folderPath).split("/"));
    }

    if (scan.filename) {
      parts.push(scan.filename);
    }

    return parts.some(startsWithPrefix);
  }

  /* Used by app.js while the catalog is read */
  function allows(scan) {
    if (!enabled || unlocked || !isProtected(scan)) {
      return true;
    }

    hiddenCount++;
    scheduleFirstPrompt();

    return false;
  }

  /* "p_Plan" and the catalog's "P Plan" both become "Plan" */
  function stripMarker(name) {
    var prefix =
      PREFIX.replace(/[_\-.\s]+$/, "");

    var pattern =
      new RegExp(
        "^" + prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "[\\s_\\-.]+",
        "i"
      );

    return String(name || "").replace(pattern, "");
  }


  /* ------------------------------------------------------------------------ */
  /* PASSWORD                                                                 */
  /* ------------------------------------------------------------------------ */

  function hash(text) {
    var bytes = new TextEncoder().encode(String(text));

    return window.crypto.subtle.digest("SHA-256", bytes).then(function (buffer) {
      return Array.from(new Uint8Array(buffer), function (b) {
        return b.toString(16).padStart(2, "0");
      }).join("");
    });
  }

  function unlock(password) {
    return hash(password).then(function (value) {
      if (value !== PASSWORD_HASH) {
        return false;
      }

      unlocked = true;
      writeStorage(window.localStorage, UNLOCK_KEY, PASSWORD_HASH);
      writeStorage(window.sessionStorage, SKIP_KEY, null);
      updateButton();
      reloadCatalog();

      /* Other parts of the viewer (e.g. Parcel Analysis) can react */
      window.dispatchEvent(new Event("accessgate:change"));

      return true;
    });
  }

  function lock() {
    unlocked = false;
    writeStorage(window.localStorage, UNLOCK_KEY, null);

    /* A fresh start removes protected scans and windows that are open */
    window.location.reload();
  }

  function reloadCatalog() {
    if (typeof window.loadCatalog !== "function") {
      window.location.reload();
      return;
    }

    window.loadCatalog().then(function () {
      if (typeof window.renderLibrary === "function") {
        window.renderLibrary();
      }

      if (typeof window.setStatus === "function") {
        window.setStatus("Protected files unlocked", "idle");
      }
    });
  }


  /* ------------------------------------------------------------------------ */
  /* DIALOG                                                                   */
  /* ------------------------------------------------------------------------ */

  function buildDialog() {
    dialog = document.createElement("dialog");
    dialog.className = "description-dialog access-dialog";
    dialog.setAttribute("aria-labelledby", "accessDialogTitle");

    dialog.innerHTML =
      '<div class="description-dialog-inner">' +
        '<div class="description-dialog-header">' +
          '<h2 id="accessDialogTitle"></h2>' +
          '<button type="button" class="description-close" aria-label="Close">&times;</button>' +
        "</div>" +
        '<div class="description-dialog-body">' +
          '<form class="access-form-unlock">' +
            "<p>Some files in this library are protected. Enter the password " +
            "to see everything, or skip to see the open files only.</p>" +
            '<input class="access-input" type="password" autocomplete="current-password" ' +
              'aria-label="Password" placeholder="Password">' +
            '<p class="access-error" role="alert"></p>' +
            '<div class="access-actions">' +
              '<button type="button" class="access-secondary access-skip">Skip</button>' +
              '<button type="submit" class="access-primary">Unlock</button>' +
            "</div>" +
          "</form>" +
          '<form class="access-form-lock">' +
            "<p>Protected files are visible in this browser. Lock them to see " +
            "only the open files again.</p>" +
            '<div class="access-actions">' +
              '<button type="button" class="access-secondary access-cancel">Cancel</button>' +
              '<button type="submit" class="access-primary">Lock</button>' +
            "</div>" +
          "</form>" +
        "</div>" +
      "</div>";

    var unlockForm = dialog.querySelector(".access-form-unlock");
    var lockForm = dialog.querySelector(".access-form-lock");
    var input = dialog.querySelector(".access-input");
    var error = dialog.querySelector(".access-error");

    unlockForm.addEventListener("submit", function (event) {
      event.preventDefault();
      error.textContent = "";

      unlock(input.value).then(function (ok) {
        if (ok) {
          input.value = "";
          dialog.close();
        } else {
          error.textContent = "Wrong password. Try again or skip.";
          input.select();
        }
      });
    });

    lockForm.addEventListener("submit", function (event) {
      event.preventDefault();
      lock();
    });

    function skip() {
      writeStorage(window.sessionStorage, SKIP_KEY, "1");
      dialog.close();
    }

    dialog.querySelector(".access-skip").addEventListener("click", skip);
    dialog.querySelector(".access-cancel").addEventListener("click", function () {
      dialog.close();
    });
    dialog.querySelector(".description-close").addEventListener("click", function () {
      if (unlocked) {
        dialog.close();
      } else {
        skip();
      }
    });

    /* Esc counts as skip */
    dialog.addEventListener("cancel", function () {
      if (!unlocked) {
        writeStorage(window.sessionStorage, SKIP_KEY, "1");
      }
    });

    /* Typing in the dialog must not move the 3D camera */
    dialog.addEventListener("keydown", function (event) {
      event.stopPropagation();
    });

    document.body.appendChild(dialog);
  }

  function openDialog() {
    if (!enabled) {
      return;
    }

    if (!dialog) {
      buildDialog();
    }

    dialog.querySelector("#accessDialogTitle").textContent =
      unlocked ? "Protected files unlocked" : "Password";

    dialog.querySelector(".access-form-unlock").hidden = unlocked;
    dialog.querySelector(".access-form-lock").hidden = !unlocked;
    dialog.querySelector(".access-error").textContent = "";

    if (!dialog.open) {
      if (typeof dialog.showModal === "function") {
        dialog.showModal();
      } else {
        dialog.setAttribute("open", "");
      }
    }

    if (!unlocked) {
      dialog.querySelector(".access-input").focus();
    }
  }

  /* Ask once per visit, and only if something is actually hidden */
  function scheduleFirstPrompt() {
    if (promptScheduled || readStorage(window.sessionStorage, SKIP_KEY)) {
      return;
    }

    promptScheduled = true;

    window.setTimeout(function () {
      if (!unlocked && hiddenCount > 0) {
        openDialog();
      }
    }, 300);
  }


  /* ------------------------------------------------------------------------ */
  /* KEY BUTTON                                                               */
  /* ------------------------------------------------------------------------ */

  function updateButton() {
    if (!keyButton) {
      return;
    }

    keyButton.innerHTML = unlocked ? ICON_UNLOCKED : ICON_LOCKED;
    keyButton.setAttribute("aria-pressed", String(unlocked));
    keyButton.title = unlocked
      ? "Protected files are visible. Click to lock them."
      : "Enter the password for protected files";
    keyButton.setAttribute("aria-label", keyButton.title);
  }

  function addButton() {
    var readMe = document.getElementById("OpenDescription");

    if (!readMe || document.getElementById("accessKeyButton")) {
      return;
    }

    keyButton = document.createElement("button");
    keyButton.id = "accessKeyButton";
    keyButton.type = "button";
    keyButton.className = "toolbar-button access-key-button";
    keyButton.addEventListener("click", openDialog);

    /*
      The Read Me row is full, so the key sits in the row below,
      after the icon and timeline buttons. Without that row it goes
      next to Read Me.
    */
    var readMeRow = readMe.closest(".topbar-row");
    var nextRow = readMeRow && readMeRow.nextElementSibling;

    if (nextRow && nextRow.classList.contains("topbar-row")) {
      nextRow.appendChild(keyButton);
    } else {
      readMe.insertAdjacentElement("afterend", keyButton);
    }
    updateButton();
  }

  function start() {
    if (!enabled) {
      return;
    }

    var style = document.createElement("style");
    style.id = "access-gate-style";
    style.textContent = CSS;
    document.head.appendChild(style);

    addButton();
  }

  window.AccessGate = {
    allows: allows,
    isProtected: isProtected,
    hasMarker: startsWithPrefix,
    stripMarker: stripMarker,
    open: openDialog,
    lock: lock,
    hash: function (text) {
      return hash(text).then(function (value) {
        console.log("accessPasswordHash: \"" + value + "\",");
        return value;
      });
    },
    isUnlocked: function () {
      return unlocked;
    },
    isEnabled: function () {
      return enabled;
    }
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start, { once: true });
  } else {
    start();
  }
})();
