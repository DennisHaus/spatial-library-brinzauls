"use strict";

/*
  PARCEL ANALYSIS
  The "Parcel Analysis" button shows the parcels of an Excel sheet as
  outlines in the 3D view. Hovering over a house shows that parcel's
  criteria in a small window next to the cursor; a click pins the window
  so it can be read and scrolled. On phones and tablets a tap shows it.

  - Parcel outlines come live from the official cadastral survey
    (api3.geo.admin.ch, layer ch.kantone.cadastralwebmap-farbe).
  - The outlines are draped on the terrain model (swissALTI3D).
  - The Excel sheet is read in the browser; every column with a heading
    is shown, grouped by the section headings above it.

  Settings in location-config.js:
    parcelAnalysis: {
      data: "p_Parzellen/Parameter.xlsx",  // in the bucket (rawBaseUrl) or a full URL
      offset: [2765000, 1171000],          // LV95 = local coordinates + offset
      cadastre: "GR0000003542",            // optional: only this survey area
      sheet: "Parzellenerfassung"          // optional: sheet name
    }

  If the data path contains a folder or file starting with "p_", the
  button only appears after the password has been entered
  (access-gate.js).

  Include after app.js and measure.js:
    <script src="./parcel-analysis.js"></script>
*/

(function () {
  var SHEETJS_URL =
    "https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js";

  var GEO_API = "https://api3.geo.admin.ch/rest/services";
  var CADASTRAL_LAYER = "ch.kantone.cadastralwebmap-farbe";

  var settings = null;

  var active = false;
  var loading = null;

  var parcels = [];          /* { numbers, label, egrid, polygons, outline, record, bbox } */
  var records = [];

  var button = null;
  var overlay = null;
  var pathAll = null;
  var pathHover = null;
  var tooltip = null;

  var hoverParcel = null;
  var pinned = false;
  var lastMove = null;
  var pickScheduled = false;
  var lastPickTime = 0;
  var downInfo = null;
  var frame = 0;

  var CSS = [
    "#parcelAnalysisButton[aria-pressed='true'] { color: #ffffff; border-color: #aaaaaa; background: #1b1b1b; }",
    ".parcel-overlay { position: absolute; inset: 0; width: 100%; height: 100%;",
    "  pointer-events: none; z-index: 5; overflow: visible; }",
    ".parcel-overlay path { fill: none; stroke-linejoin: round; stroke-linecap: round; }",
    ".parcel-overlay .parcel-all { stroke: rgba(255, 214, 102, 0.75); stroke-width: 1.4; }",
    ".parcel-overlay .parcel-hover { stroke: #ffd666; stroke-width: 3;",
    "  filter: drop-shadow(0 0 2px rgba(0, 0, 0, 0.9)); }",
    ".parcel-tooltip { position: fixed; z-index: 9500; width: max-content; max-width: min(360px, calc(100vw - 24px));",
    "  max-height: 58vh; overflow: hidden; padding: 10px 12px 12px; box-sizing: border-box;",
    "  border: 1px solid #3a3a3a; background: rgba(0, 0, 0, 0.9); color: #dddddd;",
    "  font-size: 11px; line-height: 1.4; pointer-events: none;",
    "  box-shadow: 0 10px 30px rgba(0, 0, 0, 0.5); }",
    ".parcel-tooltip[hidden] { display: none; }",
    ".parcel-tooltip.is-pinned { pointer-events: auto; overflow-y: auto; }",
    ".parcel-tooltip h3 { margin: 0 22px 2px 0; color: #ffd666; font-size: 13px; letter-spacing: 0.02em; }",
    ".parcel-tooltip .pt-sub { margin: 0 0 8px; color: #ffffff; }",
    ".parcel-tooltip .pt-group { margin: 9px 0 3px; color: #8d8d8d; font-size: 9px;",
    "  letter-spacing: 0.08em; text-transform: uppercase; }",
    ".parcel-tooltip dl { margin: 0; display: grid; grid-template-columns: minmax(80px, 44%) 1fr; gap: 2px 10px; }",
    ".parcel-tooltip dt { color: #8d8d8d; }",
    ".parcel-tooltip dd { margin: 0; color: #ffffff; white-space: pre-line; overflow-wrap: anywhere; }",
    /* While hovering: one line per label, long texts cut after two lines */
    ".parcel-tooltip:not(.is-pinned) dt, .parcel-tooltip:not(.is-pinned) dd { display: -webkit-box;",
    "  -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; white-space: normal; }",
    ".parcel-tooltip:not(.is-pinned) { -webkit-mask-image: linear-gradient(to bottom, #000 88%, transparent);",
    "  mask-image: linear-gradient(to bottom, #000 88%, transparent); }",
    ".parcel-tooltip .pt-hint { margin: -4px 0 6px; color: #666666; font-size: 10px; }",
    ".parcel-tooltip .pt-close { position: absolute; top: 4px; right: 6px; display: none;",
    "  width: 22px; height: 22px; min-height: 0; padding: 0; border: 0; color: #dddddd;",
    "  background: none; font-size: 16px; line-height: 1; cursor: pointer; }",
    ".parcel-tooltip.is-pinned .pt-close { display: block; }",
    ".parcel-tooltip.is-pinned .pt-hint { display: none; }"
  ].join("\n");


  /* ------------------------------------------------------------------------ */
  /* SETTINGS AND ACCESS                                                      */
  /* ------------------------------------------------------------------------ */

  function readSettings() {
    var config = (window.LOCATION_CONFIG || {}).parcelAnalysis;

    if (!config || !config.data || !Array.isArray(config.offset)) {
      return null;
    }

    return {
      data: String(config.data),
      offsetE: Number(config.offset[0]) || 0,
      offsetN: Number(config.offset[1]) || 0,
      cadastre: config.cadastre ? String(config.cadastre) : null,
      sheet: config.sheet ? String(config.sheet) : null
    };
  }

  /* A data path with "p_" needs the password, like protected files */
  function needsPassword() {
    var gate = window.AccessGate;

    if (!gate || !gate.isEnabled || !gate.isEnabled()) {
      return false;
    }

    return settings.data
      .split(/[?#]/)[0]
      .split("/")
      .some(function (part) {
        return gate.hasMarker(part);
      });
  }

  function isAllowed() {
    return !needsPassword() || window.AccessGate.isUnlocked();
  }

  function dataUrl() {
    if (/^(https?:|data:|blob:)/i.test(settings.data)) {
      return settings.data;
    }

    var base =
      (window.CONFIG && CONFIG.rawBaseUrl) ||
      (window.LOCATION_CONFIG && LOCATION_CONFIG.rawBaseUrl) ||
      "";

    var path =
      settings.data.replace(/^\.?\/+/, "").split("/").map(encodeURIComponent).join("/");

    return base ? base.replace(/\/+$/, "") + "/" + path : "./" + path;
  }

  function status(text, kind) {
    if (typeof window.setStatus === "function") {
      window.setStatus(text, kind || "idle");
    }
  }


  /* ------------------------------------------------------------------------ */
  /* EXCEL                                                                    */
  /* ------------------------------------------------------------------------ */

  function loadSheetJs() {
    if (window.XLSX) {
      return Promise.resolve(window.XLSX);
    }

    return new Promise(function (resolve, reject) {
      var script = document.createElement("script");
      script.src = SHEETJS_URL;
      script.onload = function () {
        resolve(window.XLSX);
      };
      script.onerror = function () {
        reject(new Error("Could not load the Excel reader"));
      };
      document.head.appendChild(script);
    });
  }

  function cleanLabel(text) {
    return String(text || "")
      .split("\n")[0]
      .replace(/ /g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function cleanValue(value) {
    if (value === null || value === undefined) {
      return "";
    }

    return String(value).replace(/ /g, " ").trim();
  }

  function parseWorkbook(XLSX, buffer) {
    var book = XLSX.read(buffer, { type: "array" });

    var sheetName =
      settings.sheet && book.Sheets[settings.sheet]
        ? settings.sheet
        : book.SheetNames[0];

    var sheet = book.Sheets[sheetName];

    var rows = XLSX.utils.sheet_to_json(sheet, {
      header: 1,
      defval: null,
      raw: false,
      /* Keep empty rows, so row numbers match the merged heading cells */
      blankrows: true
    });

    var firstRow =
      sheet["!ref"] ? XLSX.utils.decode_range(sheet["!ref"]).s.r : 0;

    /* The heading row is the one with the parcel number column */
    var headerIndex = rows.findIndex(function (row) {
      return row.some(function (cell) {
        return /parzellen?[\s-]*n(r|ummer)/i.test(String(cell || ""));
      });
    });

    if (headerIndex < 0) {
      throw new Error("No column 'Parzellen-Nr.' found in the sheet");
    }

    var headers = rows[headerIndex].map(cleanLabel);

    var parcelColumn = headers.findIndex(function (label) {
      return /parzellen?[\s-]*n(r|ummer)/i.test(label);
    });

    /*
      Section headings from the row above. With merged heading cells,
      a heading covers exactly its merged columns; otherwise it covers
      the columns up to the next heading.
    */
    var groups = [];
    var groupRow = headerIndex > 0 ? rows[headerIndex - 1] : [];
    var merges = (sheet["!merges"] || []).filter(function (range) {
      return range.s.r === firstRow + headerIndex - 1;
    });
    var current = "";

    for (var col = 0; col < headers.length; col++) {
      if (groupRow[col]) {
        current = cleanLabel(groupRow[col]);
      }
      groups[col] = merges.length ? (groupRow[col] ? current : "") : current;
    }

    merges.forEach(function (range) {
      var name = cleanLabel(groupRow[range.s.c]);
      for (var c = range.s.c; c <= range.e.c; c++) {
        groups[c] = name;
      }
    });

    groups = groups.map(function (name) {
      return name || "Weitere Angaben";
    });

    var result = [];

    rows.slice(headerIndex + 1).forEach(function (row) {
      var parcelText = cleanValue(row[parcelColumn]);
      var numbers = parcelText.match(/\d{3,6}/g);

      if (!numbers) {
        return;
      }

      var fields = [];

      headers.forEach(function (label, index) {
        if (!label || index === parcelColumn || /^nr\.?$/i.test(label)) {
          return;
        }

        var value = cleanValue(row[index]);

        if (value) {
          fields.push({ group: groups[index] || "", label: label, value: value });
        }
      });

      result.push({
        title: parcelText.replace(/\s+/g, " "),
        numbers: numbers,
        fields: fields
      });
    });

    return result;
  }

  function loadRecords() {
    return Promise.all([
      loadSheetJs(),
      fetch(dataUrl(), { cache: "no-store" }).then(function (response) {
        if (!response.ok) {
          throw new Error("Parcel sheet not found (" + response.status + ")");
        }
        return response.arrayBuffer();
      })
    ]).then(function (parts) {
      return parseWorkbook(parts[0], parts[1]);
    });
  }


  /* ------------------------------------------------------------------------ */
  /* PARCEL OUTLINES                                                          */
  /* ------------------------------------------------------------------------ */

  function cacheGet(key) {
    try {
      var text = window.sessionStorage.getItem(key);
      return text ? JSON.parse(text) : null;
    } catch (error) {
      return null;
    }
  }

  function cacheSet(key, value) {
    try {
      window.sessionStorage.setItem(key, JSON.stringify(value));
    } catch (error) {
      /* storage full or unavailable: fetch again next time */
    }
  }

  /* Area to search: the loaded point clouds, in Swiss coordinates */
  function searchExtent() {
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;

    if (window.state && state.loadedClouds) {
      state.loadedClouds.forEach(function (cloud) {
        var box = cloud.boundingBox || (cloud.pcoGeometry && cloud.pcoGeometry.boundingBox);
        var shift = cloud.position || { x: 0, y: 0 };

        if (box && box.min && box.max) {
          minX = Math.min(minX, box.min.x + shift.x);
          minY = Math.min(minY, box.min.y + shift.y);
          maxX = Math.max(maxX, box.max.x + shift.x);
          maxY = Math.max(maxY, box.max.y + shift.y);
        }
      });
    }

    if (!isFinite(minX)) {
      minX = -400; minY = -400; maxX = 400; maxY = 400;
    }

    return [
      Math.floor(minX + settings.offsetE),
      Math.floor(minY + settings.offsetN),
      Math.ceil(maxX + settings.offsetE),
      Math.ceil(maxY + settings.offsetN)
    ];
  }

  function identify(extent) {
    var box = extent.join(",");

    var url =
      GEO_API + "/ech/MapServer/identify" +
      "?geometryType=esriGeometryEnvelope&geometry=" + box +
      "&mapExtent=" + box + "&imageDisplay=1000,1000,96&tolerance=0" +
      "&layers=all:" + CADASTRAL_LAYER +
      "&sr=2056&returnGeometry=true&geometryFormat=geojson&limit=200&lang=de";

    return fetch(url).then(function (response) {
      return response.json();
    }).then(function (data) {
      var results = data.results || [];

      /* The service stops at 200 results: split the area and ask again */
      if (results.length >= 200 && extent[2] - extent[0] > 40) {
        var midX = Math.round((extent[0] + extent[2]) / 2);
        var midY = Math.round((extent[1] + extent[3]) / 2);

        return Promise.all([
          identify([extent[0], extent[1], midX, midY]),
          identify([midX, extent[1], extent[2], midY]),
          identify([extent[0], midY, midX, extent[3]]),
          identify([midX, midY, extent[2], extent[3]])
        ]).then(function (parts) {
          return [].concat.apply([], parts);
        });
      }

      return results;
    });
  }

  function loadOutlines(wanted) {
    var extent = searchExtent();
    var key = "parcelOutlines:" + extent.join(",") + ":" + (settings.cadastre || "");
    var cached = cacheGet(key);

    var request = cached
      ? Promise.resolve(cached)
      : identify(extent).then(function (results) {
          var byEgrid = {};

          results.forEach(function (feature) {
            var props = feature.properties || {};
            var id = props.egris_egrid || feature.featureId || feature.id;

            if (!feature.geometry || byEgrid[id]) {
              return;
            }

            byEgrid[id] = {
              number: String(props.number || "").trim(),
              egrid: props.egris_egrid || null,
              area: props.identnd || null,
              geometry: feature.geometry
            };
          });

          var list = Object.keys(byEgrid).map(function (id) {
            return byEgrid[id];
          });

          cacheSet(key, list);
          return list;
        });

    return request.then(function (list) {
      return list.filter(function (item) {
        return wanted[item.number] &&
          (!settings.cadastre || item.area === settings.cadastre);
      });
    });
  }

  /* Polygons as [ring, ring...] lists in local coordinates */
  function toLocalPolygons(geometry) {
    var polygons =
      geometry.type === "MultiPolygon" ? geometry.coordinates :
      geometry.type === "Polygon" ? [geometry.coordinates] : [];

    return polygons.map(function (rings) {
      return rings.map(function (ring) {
        return ring.map(function (point) {
          return [point[0] - settings.offsetE, point[1] - settings.offsetN];
        });
      });
    });
  }

  /* Outline points with terrain height, from the swisstopo profile service */
  function drapeRing(ring, egrid, index) {
    var key = "parcelDrape:" + egrid + ":" + index;
    var cached = cacheGet(key);

    if (cached) {
      return Promise.resolve(cached);
    }

    var line = {
      type: "LineString",
      coordinates: ring.map(function (point) {
        return [
          Math.round((point[0] + settings.offsetE) * 100) / 100,
          Math.round((point[1] + settings.offsetN) * 100) / 100
        ];
      })
    };

    var length = 0;
    for (var i = 1; i < ring.length; i++) {
      length += Math.hypot(ring[i][0] - ring[i - 1][0], ring[i][1] - ring[i - 1][1]);
    }

    var count = Math.max(ring.length, Math.min(400, Math.ceil(length / 1.5)));

    var url =
      GEO_API + "/profile.json?sr=2056&distinct_points=true&nb_points=" + count +
      "&geom=" + encodeURIComponent(JSON.stringify(line));

    return fetch(url)
      .then(function (response) {
        return response.ok ? response.json() : [];
      })
      .then(function (points) {
        var draped = (points || []).map(function (point) {
          var alts = point.alts || {};
          var z = alts.COMB !== undefined ? alts.COMB : alts.DTM2 !== undefined ? alts.DTM2 : alts.DTM25;

          return [
            point.easting - settings.offsetE,
            point.northing - settings.offsetN,
            Number(z)
          ];
        }).filter(function (point) {
          return isFinite(point[2]);
        });

        if (draped.length) {
          cacheSet(key, draped);
        }

        return draped;
      })
      .catch(function () {
        return [];
      });
  }

  /* A few requests at a time, so the service is not flooded */
  function runLimited(tasks, limit) {
    var index = 0;
    var results = new Array(tasks.length);

    function next() {
      if (index >= tasks.length) {
        return Promise.resolve();
      }

      var current = index++;

      return tasks[current]().then(function (value) {
        results[current] = value;
        return next();
      });
    }

    var workers = [];
    for (var i = 0; i < Math.min(limit, tasks.length); i++) {
      workers.push(next());
    }

    return Promise.all(workers).then(function () {
      return results;
    });
  }

  function bboxOf(polygons) {
    var box = [Infinity, Infinity, -Infinity, -Infinity];

    polygons.forEach(function (rings) {
      rings[0].forEach(function (point) {
        box[0] = Math.min(box[0], point[0]);
        box[1] = Math.min(box[1], point[1]);
        box[2] = Math.max(box[2], point[0]);
        box[3] = Math.max(box[3], point[1]);
      });
    });

    return box;
  }

  function loadAll() {
    if (loading) {
      return loading;
    }

    status("Parcel Analysis: loading sheet and parcel outlines…");

    loading = loadRecords().then(function (list) {
      records = list;

      var wanted = {};
      list.forEach(function (record) {
        record.numbers.forEach(function (number) {
          wanted[number] = record;
        });
      });

      return loadOutlines(wanted).then(function (outlines) {
        parcels = outlines.map(function (item) {
          var polygons = toLocalPolygons(item.geometry);

          return {
            number: item.number,
            egrid: item.egrid,
            record: wanted[item.number],
            polygons: polygons,
            bbox: bboxOf(polygons),
            outline: []
          };
        });

        var tasks = [];

        parcels.forEach(function (parcel) {
          parcel.polygons.forEach(function (rings, index) {
            tasks.push(function () {
              return drapeRing(rings[0], parcel.egrid || parcel.number, index).then(function (points) {
                if (points.length) {
                  parcel.outline.push(points);
                }
              });
            });
          });
        });

        return runLimited(tasks, 6);
      });
    }).then(function () {
      var found = {};
      parcels.forEach(function (parcel) {
        found[parcel.number] = true;
      });

      var missing = [];
      records.forEach(function (record) {
        record.numbers.forEach(function (number) {
          if (!found[number]) {
            missing.push(number);
          }
        });
      });

      if (missing.length) {
        console.warn("Parcel Analysis: no outline found for", missing.join(", "));
      }

      status(
        "Parcel Analysis: " + parcels.length + " parcels" +
        (missing.length ? " · " + missing.length + " not found in the survey area" : "") +
        " · hover over a house, click to pin"
      );
    }).catch(function (error) {
      loading = null;
      console.error("Parcel Analysis:", error);
      status("Parcel Analysis: " + error.message, "error");
      throw error;
    });

    return loading;
  }


  /* ------------------------------------------------------------------------ */
  /* HOVER                                                                    */
  /* ------------------------------------------------------------------------ */

  function inRing(x, y, ring) {
    var inside = false;

    for (var i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      var xi = ring[i][0], yi = ring[i][1];
      var xj = ring[j][0], yj = ring[j][1];

      if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) {
        inside = !inside;
      }
    }

    return inside;
  }

  function parcelAt(x, y) {
    for (var p = 0; p < parcels.length; p++) {
      var parcel = parcels[p];
      var box = parcel.bbox;

      if (x < box[0] || x > box[2] || y < box[1] || y > box[3]) {
        continue;
      }

      var hit = parcel.polygons.some(function (rings) {
        /* Inside the outer ring and in no hole */
        return inRing(x, y, rings[0]) &&
          !rings.slice(1).some(function (hole) {
            return inRing(x, y, hole);
          });
      });

      if (hit) {
        return parcel;
      }
    }

    return null;
  }

  function getCanvas() {
    return window.viewer && viewer.renderer ? viewer.renderer.domElement : null;
  }

  function pickParcel(clientX, clientY) {
    var canvas = getCanvas();

    if (!canvas || typeof window.pickPointAt !== "function") {
      return null;
    }

    var rect = canvas.getBoundingClientRect();
    var point = window.pickPointAt(clientX - rect.left, clientY - rect.top);

    return point ? parcelAt(point.x, point.y) : null;
  }

  function escapeText(text) {
    return String(text)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  function renderTooltip(parcel) {
    var record = parcel.record;

    var subtitle = "";
    record.fields.some(function (field) {
      if (/name des geb|nutzung/i.test(field.label)) {
        subtitle = field.value;
        return true;
      }
      return false;
    });

    var html =
      '<button type="button" class="pt-close" aria-label="Close">&times;</button>' +
      "<h3>" + escapeText(record.title) + "</h3>" +
      (subtitle ? '<p class="pt-sub">' + escapeText(subtitle) + "</p>" : "") +
      '<div class="pt-hint">Click to pin and see all details</div>';

    var group = null;
    var open = false;

    record.fields.forEach(function (field) {
      if (field.group !== group) {
        if (open) {
          html += "</dl>";
        }
        group = field.group;
        if (group) {
          html += '<div class="pt-group">' + escapeText(group) + "</div>";
        }
        html += "<dl>";
        open = true;
      }

      html +=
        "<dt>" + escapeText(field.label) + "</dt>" +
        "<dd>" + escapeText(field.value) + "</dd>";
    });

    if (open) {
      html += "</dl>";
    }

    tooltip.innerHTML = html;

    tooltip.querySelector(".pt-close").addEventListener("click", function (event) {
      event.stopPropagation();
      unpin();
    });
  }

  function placeTooltip(clientX, clientY) {
    var margin = 12;
    var width = tooltip.offsetWidth;
    var height = tooltip.offsetHeight;

    var left = clientX + 16;
    var top = clientY + 16;

    if (left + width > window.innerWidth - margin) {
      left = clientX - width - 16;
    }
    if (top + height > window.innerHeight - margin) {
      top = window.innerHeight - height - margin;
    }

    tooltip.style.left = Math.max(margin, left) + "px";
    tooltip.style.top = Math.max(margin, top) + "px";
  }

  function showParcel(parcel, clientX, clientY) {
    if (parcel !== hoverParcel) {
      hoverParcel = parcel;

      if (parcel) {
        renderTooltip(parcel);
      }
    }

    if (!parcel) {
      tooltip.hidden = true;
      return;
    }

    tooltip.hidden = false;
    placeTooltip(clientX, clientY);
  }

  function pin(parcel, clientX, clientY) {
    pinned = true;
    hoverParcel = null;
    showParcel(parcel, clientX, clientY);
    tooltip.classList.add("is-pinned");
  }

  function unpin() {
    pinned = false;
    tooltip.classList.remove("is-pinned");
    tooltip.hidden = true;
    hoverParcel = null;
  }

  function runPick() {
    pickScheduled = false;

    if (!active || pinned || !lastMove || !parcels.length) {
      return;
    }

    /* Picking is costly: at most about 15 times per second */
    var now = performance.now();
    if (now - lastPickTime < 60) {
      pickScheduled = true;
      window.requestAnimationFrame(runPick);
      return;
    }

    lastPickTime = now;
    showParcel(pickParcel(lastMove.x, lastMove.y), lastMove.x, lastMove.y);
  }

  function onPointerMove(event) {
    if (!active || event.pointerType === "touch" || event.buttons) {
      return;
    }

    lastMove = { x: event.clientX, y: event.clientY };

    if (!pickScheduled) {
      pickScheduled = true;
      window.requestAnimationFrame(runPick);
    }
  }

  function onPointerDown(event) {
    downInfo = active && event.button === 0 &&
      !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey
      ? { x: event.clientX, y: event.clientY, time: performance.now() }
      : null;
  }

  /* A click (not a drag) pins the window, or closes a pinned one */
  function onPointerUp(event) {
    if (!active || !downInfo) {
      return;
    }

    var moved = Math.hypot(event.clientX - downInfo.x, event.clientY - downInfo.y);
    var quick = performance.now() - downInfo.time < 500;
    downInfo = null;

    if (moved > 6 || !quick) {
      return;
    }

    var parcel = pickParcel(event.clientX, event.clientY);

    if (parcel) {
      pin(parcel, event.clientX, event.clientY);
    } else if (pinned) {
      unpin();
    }
  }

  function onPointerLeave(event) {
    /* The viewer captures the pointer while dragging; that is no leave */
    if (event && (event.buttons || downInfo)) {
      return;
    }

    if (!pinned && tooltip) {
      tooltip.hidden = true;
      hoverParcel = null;
    }
  }


  /* ------------------------------------------------------------------------ */
  /* OUTLINES ON SCREEN                                                       */
  /* ------------------------------------------------------------------------ */

  function project(point) {
    return window.MeasureTool && typeof window.MeasureTool.project === "function"
      ? window.MeasureTool.project({ x: point[0], y: point[1], z: point[2] })
      : null;
  }

  function outlinePath(parcel) {
    var d = "";

    parcel.outline.forEach(function (points) {
      var drawing = false;

      points.forEach(function (point) {
        var screen = project(point);

        if (!screen) {
          drawing = false;
          return;
        }

        d += (drawing ? "L" : "M") + screen.x.toFixed(1) + " " + screen.y.toFixed(1);
        drawing = true;
      });
    });

    return d;
  }

  function drawOverlay() {
    frame = 0;

    if (!active || !overlay) {
      return;
    }

    var all = "";
    parcels.forEach(function (parcel) {
      all += outlinePath(parcel);
    });

    pathAll.setAttribute("d", all);
    pathHover.setAttribute("d", hoverParcel ? outlinePath(hoverParcel) : "");

    frame = window.requestAnimationFrame(drawOverlay);
  }

  function createOverlay() {
    var canvas = getCanvas();
    var host = canvas && canvas.parentElement;

    if (!host) {
      return;
    }

    var ns = "http://www.w3.org/2000/svg";

    overlay = document.createElementNS(ns, "svg");
    overlay.setAttribute("class", "parcel-overlay");
    overlay.setAttribute("aria-hidden", "true");

    pathAll = document.createElementNS(ns, "path");
    pathAll.setAttribute("class", "parcel-all");

    pathHover = document.createElementNS(ns, "path");
    pathHover.setAttribute("class", "parcel-hover");

    overlay.append(pathAll, pathHover);
    host.appendChild(overlay);

    tooltip = document.createElement("div");
    tooltip.className = "parcel-tooltip";
    tooltip.hidden = true;
    tooltip.setAttribute("role", "status");
    document.body.appendChild(tooltip);

    /* Scrolling inside a pinned window must not zoom the 3D view */
    tooltip.addEventListener("wheel", function (event) {
      event.stopPropagation();
    }, { passive: true });

    canvas.addEventListener("pointermove", onPointerMove);
    canvas.addEventListener("pointerdown", onPointerDown);
    canvas.addEventListener("pointerleave", onPointerLeave);

    /*
      The viewer captures the pointer on its container while orbiting,
      so the release does not reach the canvas: listen on the window.
    */
    window.addEventListener("pointerup", onPointerUp, true);

    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && pinned) {
        unpin();
      }
    });
  }


  /* ------------------------------------------------------------------------ */
  /* BUTTON                                                                   */
  /* ------------------------------------------------------------------------ */

  function setActive(value) {
    active = Boolean(value) && isAllowed();

    if (button) {
      button.setAttribute("aria-pressed", String(active));
    }

    if (!overlay) {
      createOverlay();
    }

    if (!overlay) {
      return;
    }

    overlay.style.display = active ? "" : "none";

    if (!active) {
      unpin();
      window.cancelAnimationFrame(frame);
      frame = 0;
      status("Parcel Analysis off");
      return;
    }

    loadAll().then(function () {
      if (active && !frame) {
        frame = window.requestAnimationFrame(drawOverlay);
      }
    }).catch(function () {
      setActive(false);
    });

    if (!frame) {
      frame = window.requestAnimationFrame(drawOverlay);
    }
  }

  function updateButton() {
    if (!button) {
      return;
    }

    var allowed = isAllowed();
    button.hidden = !allowed;

    if (!allowed && active) {
      setActive(false);
    }
  }

  function addButton() {
    var anchor =
      document.getElementById("toggleTimeline") ||
      document.getElementById("OpenDescription");

    if (!anchor || document.getElementById("parcelAnalysisButton")) {
      return;
    }

    button = document.createElement("button");
    button.id = "parcelAnalysisButton";
    button.type = "button";
    button.className = "toolbar-button";
    button.textContent = "Parcel Analysis";
    button.title = "Show parcels and their criteria when hovering over houses";
    button.setAttribute("aria-pressed", "false");

    button.addEventListener("click", function () {
      setActive(!active);
    });

    anchor.insertAdjacentElement("afterend", button);
    updateButton();
  }

  function start() {
    settings = readSettings();

    if (!settings) {
      return;
    }

    var style = document.createElement("style");
    style.id = "parcel-analysis-style";
    style.textContent = CSS;
    document.head.appendChild(style);

    addButton();

    /* The button appears once the password has been entered */
    window.addEventListener("accessgate:change", updateButton);
  }

  window.ParcelAnalysis = {
    setActive: setActive,
    isActive: function () {
      return active;
    },
    parcels: function () {
      return parcels;
    },
    records: function () {
      return records;
    }
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start, { once: true });
  } else {
    start();
  }
})();
