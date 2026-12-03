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
  - "Align" in the parcel panel moves the outlines onto the model: click
    a corner of an outline, then the same corner in the model. The
    village slides, so every scan has its own shift.
  - In a pinned window, "Hide parcel" hides all points inside the parcel;
    "Remove buildings" hides only the buildings and fills the gap with a
    pasture-green surface on the terrain, vegetation stays.

  Settings in location-config.js:
    parcelAnalysis: {
      data: "p_Parzellen/Parameter.xlsx",  // in the bucket (rawBaseUrl) or a full URL
      offset: [2765000, 1171000],          // LV95 = local coordinates + offset
      cadastre: "GR0000003542",            // optional: only this survey area
      sheet: "Parzellenerfassung",         // optional: sheet name
      shifts: {                            // optional: per scan, from "Copy settings"
        "2025 Brinzauls.copc.laz": [1.20, -3.40]
      }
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

  /* Panel options, remembered per site in this browser */
  var OPTIONS_KEY = "parcelOptions:" + window.location.pathname;
  var options = (function () {
    var stored = {};
    try {
      stored = JSON.parse(window.localStorage.getItem(OPTIONS_KEY) || "{}") || {};
    } catch (error) {
      stored = {};
    }
    return { outlines: stored.outlines !== false, keep: stored.keep === true };
  })();

  function saveOptions() {
    try {
      window.localStorage.setItem(OPTIONS_KEY, JSON.stringify(options));
    } catch (error) {
      /* not stored: the option lasts until reload */
    }
  }
  var loading = null;

  var parcels = [];          /* { numbers, label, egrid, polygons, outline, record, bbox } */
  var records = [];

  var button = null;
  var overlay = null;
  var pathAll = null;
  var pathHover = null;
  var pathHidden = null;
  var markCorner = null;
  var panel = null;
  var tooltip = null;
  var tooltipRecord = null;

  var aligning = false;
  var alignCorner = null;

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
    ".parcel-tooltip.is-pinned .pt-hint { display: none; }",
    ".parcel-tooltip .pt-actions { display: none; margin: 0 0 6px; gap: 5px; flex-wrap: wrap; }",
    ".parcel-tooltip.is-pinned .pt-actions { display: flex; }",
    ".parcel-tooltip .pt-hide, .parcel-panel button { min-height: 0; padding: 4px 9px; border: 1px solid #555555;",
    "  border-radius: 0; color: #dddddd; background: #111111; font: inherit; font-size: 10px;",
    "  letter-spacing: 0.06em; text-transform: uppercase; cursor: pointer; }",
    ".parcel-tooltip .pt-hide:hover, .parcel-panel button:hover { color: #ffffff; border-color: #aaaaaa; }",
    ".parcel-tooltip .pt-hide[aria-pressed='true'], .parcel-panel .pp-align[aria-pressed='true'],",
    ".parcel-panel .pp-keep[aria-pressed='true'] {",
    "  color: #000000; background: #ffd666; border-color: #ffd666; }",
    ".parcel-overlay .parcel-hidden { stroke: rgba(255, 214, 102, 0.9); stroke-width: 1.6; stroke-dasharray: 5 4; }",
    ".parcel-overlay .parcel-corner { fill: none; stroke: #ffffff; stroke-width: 2;",
    "  filter: drop-shadow(0 0 2px rgba(0, 0, 0, 0.9)); }",
    ".parcel-panel { position: absolute; left: 12px; bottom: 72px; z-index: 6; width: 250px; max-width: calc(100% - 24px);",
    "  padding: 9px 10px 10px; box-sizing: border-box; border: 1px solid #3a3a3a;",
    "  background: rgba(0, 0, 0, 0.82); color: #dddddd; font-size: 11px; line-height: 1.4; }",
    ".parcel-panel[hidden] { display: none; }",
    ".parcel-panel .pp-title { color: #ffd666; font-size: 10px; letter-spacing: 0.08em; text-transform: uppercase;",
    "  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }",
    ".parcel-panel .pp-shift { margin: 3px 0 7px; color: #ffffff; font-variant-numeric: tabular-nums; }",
    ".parcel-panel .pp-row { display: flex; gap: 5px; flex-wrap: wrap; }",
    ".parcel-panel .pp-hint { margin: 7px 0 0; color: #bbbbbb; }",
    ".parcel-panel .pp-options { margin-top: 7px; }",
    ".parcel-panel .pp-outlines[aria-pressed='false'] { color: #8d8d8d; }",
    ".parcel-panel .pp-hint[hidden], .parcel-panel .pp-hidden[hidden] { display: none; }",
    ".parcel-panel .pp-hidden { margin-top: 7px; color: #bbbbbb; }"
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
      sheet: config.sheet ? String(config.sheet) : null,
      shifts: config.shifts && typeof config.shifts === "object" ? config.shifts : {}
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

  /* Parcel corners with terrain height, for aligning */
  function computeCorners(parcel) {
    var samples = [].concat.apply([], parcel.outline);
    parcel.corners = [];

    parcel.polygons.forEach(function (rings) {
      rings[0].forEach(function (point) {
        var z = null;
        var best = Infinity;

        samples.forEach(function (sample) {
          var distance = Math.hypot(sample[0] - point[0], sample[1] - point[1]);
          if (distance < best) {
            best = distance;
            z = sample[2];
          }
        });

        if (z !== null) {
          parcel.corners.push([point[0], point[1], z]);
        }
      });
    });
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

        return runLimited(tasks, 6).then(function () {
          parcels.forEach(computeCorners);
        });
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
  /* ALIGNMENT PER SCAN                                                       */
  /* ------------------------------------------------------------------------ */

  /*
    The village slides, so each scan sits a little differently on the
    official parcel boundaries. Every scan therefore has its own shift
    (in metres): model = parcel outline + shift.
  */
  var SHIFT_STORE = "parcelShifts:" + window.location.pathname;

  function scanKey(scan) {
    return scan ? String(scan.filename || scan.name || scan.id || "") : "";
  }

  /*
    The scan the outlines belong to: the active scan if it is visible,
    otherwise the first visible scan (e.g. after switching the timeline).
  */
  function activeScan() {
    if (!window.state) {
      return null;
    }

    var current = state.activeScan || null;
    var clouds = state.loadedClouds;

    if (!clouds || !clouds.size) {
      return current;
    }

    var currentCloud = current && clouds.get(current.id);

    if (currentCloud && currentCloud.visible !== false) {
      return current;
    }

    var visibleId = null;
    clouds.forEach(function (cloud, id) {
      if (visibleId === null && cloud.visible !== false) {
        visibleId = id;
      }
    });

    if (visibleId === null) {
      return current;
    }

    return (state.catalog || []).find(function (scan) {
      return scan.id === visibleId;
    }) || current;
  }

  function readLocalShifts() {
    try {
      return JSON.parse(window.localStorage.getItem(SHIFT_STORE) || "{}") || {};
    } catch (error) {
      return {};
    }
  }

  function writeLocalShifts(shifts) {
    try {
      window.localStorage.setItem(SHIFT_STORE, JSON.stringify(shifts));
    } catch (error) {
      /* storage unavailable: the shift lasts until reload */
    }
  }

  var localShifts = readLocalShifts();

  function getShift() {
    var key = scanKey(activeScan());
    var value = localShifts[key] || settings.shifts[key] || [0, 0];

    return [Number(value[0]) || 0, Number(value[1]) || 0];
  }

  function setShift(dx, dy) {
    var key = scanKey(activeScan());

    if (!key) {
      status("Parcel Analysis: open a scan first, then align", "error");
      return;
    }

    localShifts[key] = [Math.round(dx * 100) / 100, Math.round(dy * 100) / 100];
    writeLocalShifts(localShifts);
    updatePanel();
  }

  function resetShift() {
    var key = scanKey(activeScan());
    delete localShifts[key];
    writeLocalShifts(localShifts);
    updatePanel();
  }

  /* Settings line for location-config.js, with every scan's shift */
  function shiftsSnippet() {
    var merged = {};

    Object.keys(settings.shifts).forEach(function (key) {
      merged[key] = settings.shifts[key];
    });
    Object.keys(localShifts).forEach(function (key) {
      merged[key] = localShifts[key];
    });

    var lines = Object.keys(merged).sort().map(function (key) {
      var v = merged[key];
      return "      " + JSON.stringify(key) + ": [" +
        Number(v[0]).toFixed(2) + ", " + Number(v[1]).toFixed(2) + "]";
    });

    return "    shifts: {\n" + lines.join(",\n") + "\n    },";
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text);
    }

    var area = document.createElement("textarea");
    area.value = text;
    document.body.appendChild(area);
    area.select();

    try {
      document.execCommand("copy");
    } finally {
      area.remove();
    }

    return Promise.resolve();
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

  /* x, y in model coordinates; the shift is taken off first */
  function parcelAt(x, y) {
    var shift = getShift();
    x -= shift[0];
    y -= shift[1];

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

  function pickModelPoint(clientX, clientY) {
    var canvas = getCanvas();

    if (!canvas || typeof window.pickPointAt !== "function") {
      return null;
    }

    var rect = canvas.getBoundingClientRect();
    return window.pickPointAt(clientX - rect.left, clientY - rect.top);
  }

  function pickParcel(clientX, clientY) {
    var point = pickModelPoint(clientX, clientY);
    return point ? parcelAt(point.x, point.y) : null;
  }

  function escapeText(text) {
    return String(text)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  /* All parcels of the same sheet row ("Parz. 2166/2170") */
  function parcelsOfRecord(record) {
    return parcels.filter(function (parcel) {
      return parcel.record === record;
    });
  }

  function parcelId(parcel) {
    return parcel.egrid || parcel.number;
  }

  /* "parcel", "buildings", "trees" or null for one sheet row */
  function recordMode(record) {
    var list = parcelsOfRecord(record);

    if (!list.length) {
      return null;
    }

    if (list.every(function (parcel) { return hiddenParcels.has(parcelId(parcel)); })) {
      return "parcel";
    }

    if (list.every(function (parcel) { return buildingParcels.has(parcelId(parcel)); })) {
      return list.every(function (parcel) { return greenParcels.has(parcelId(parcel)); })
        ? "trees"
        : "buildings";
    }

    return null;
  }

  function renderTooltip(parcel) {
    var record = parcel.record;
    tooltipRecord = record;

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
      '<div class="pt-hint">Click to pin and see all details</div>' +
      '<div class="pt-actions">' +
        '<button type="button" class="pt-hide" data-mode="parcel">Hide parcel</button>' +
        '<button type="button" class="pt-hide" data-mode="buildings">Remove buildings</button>' +
        '<button type="button" class="pt-hide" data-mode="trees">Forest</button>' +
      "</div>";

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

    Array.prototype.forEach.call(tooltip.querySelectorAll(".pt-hide"), function (control) {
      control.addEventListener("click", function (event) {
        event.stopPropagation();
        var mode = control.dataset.mode;
        setRecordMode(record, recordMode(record) === mode ? null : mode);
      });
    });

    updateHideButton();
  }

  function updateHideButton() {
    if (!tooltip || !tooltipRecord) {
      return;
    }

    var mode = recordMode(tooltipRecord);

    Array.prototype.forEach.call(tooltip.querySelectorAll(".pt-hide"), function (control) {
      var on = control.dataset.mode === mode;
      control.setAttribute("aria-pressed", String(on));
      var labels = {
        parcel: ["Hide parcel", "Show parcel"],
        buildings: ["Remove buildings", "Show buildings"],
        trees: ["Forest", "Remove forest"]
      }[control.dataset.mode];
      control.textContent = labels[on ? 1 : 0];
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
    if (tooltip) {
      tooltip.classList.remove("is-pinned");
      tooltip.hidden = true;
    }
    hoverParcel = null;
  }

  function runPick() {
    pickScheduled = false;

    if (!active || pinned || aligning || !lastMove || !parcels.length) {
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

  /* A click (not a drag) pins the window, closes it, or aligns */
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

    if (aligning) {
      alignClick(event.clientX, event.clientY);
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
  /* ALIGN MODE                                                               */
  /* ------------------------------------------------------------------------ */

  /*
    1. Click a corner of a yellow outline.
    2. Click the same corner in the model (wall corner, fence post…).
    The outlines move by the difference. Arrow keys fine-tune: 10 cm,
    with Shift 1 m.
  */
  function cornerNear(clientX, clientY) {
    var canvas = getCanvas();
    var rect = canvas.getBoundingClientRect();
    var shift = getShift();
    var best = null;
    var bestDistance = 18;

    parcels.forEach(function (parcel) {
      parcel.corners.forEach(function (corner) {
        var screen = project([corner[0] + shift[0], corner[1] + shift[1], corner[2]]);

        if (!screen) {
          return;
        }

        var distance = Math.hypot(screen.x + rect.left - clientX, screen.y + rect.top - clientY);

        if (distance < bestDistance) {
          bestDistance = distance;
          best = corner;
        }
      });
    });

    return best;
  }

  function alignClick(clientX, clientY) {
    if (!alignCorner) {
      var corner = cornerNear(clientX, clientY);

      if (!corner) {
        status("Align: click closer to a corner of a yellow outline", "error");
        return;
      }

      alignCorner = corner;
      updatePanel();
      status("Align: now click the same corner in the model");
      return;
    }

    var point = pickModelPoint(clientX, clientY);

    if (!point) {
      status("Align: no point found there, click directly on the model", "error");
      return;
    }

    /* New shift: the corner (without shift) lands on the clicked point */
    setShift(point.x - alignCorner[0], point.y - alignCorner[1]);
    alignCorner = null;
    updatePanel();

    var shift = getShift();
    status(
      "Align: outlines moved (x " + shift[0].toFixed(2) + " m, y " + shift[1].toFixed(2) +
      " m). Click another pair to refine, or arrow keys for 10 cm steps"
    );
  }

  function onAlignKey(event) {
    if (!active || !aligning) {
      return;
    }

    var target = event.target;
    if (target && /^(input|textarea|select)$/i.test(target.tagName)) {
      return;
    }

    var step = event.shiftKey ? 1 : 0.1;
    var dx = 0, dy = 0;

    if (event.key === "ArrowLeft") dx = -step;
    else if (event.key === "ArrowRight") dx = step;
    else if (event.key === "ArrowUp") dy = step;
    else if (event.key === "ArrowDown") dy = -step;
    else if (event.key === "Escape") {
      setAligning(false);
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    } else {
      return;
    }

    /* Arrow keys move the camera otherwise */
    event.preventDefault();
    event.stopImmediatePropagation();

    var shift = getShift();
    setShift(shift[0] + dx, shift[1] + dy);
  }

  function setAligning(value) {
    aligning = Boolean(value) && active;
    alignCorner = null;

    if (aligning) {
      unpin();
      status("Align: click a corner of a yellow outline, then the same corner in the model");
    }

    updatePanel();
  }


  /* ------------------------------------------------------------------------ */
  /* HIDING POINTS INSIDE PARCELS                                             */
  /* ------------------------------------------------------------------------ */

  /*
    Potree clips points with polygons in the GPU. With identity view and
    projection matrices, a polygon is tested in plain x/y, so it becomes
    a vertical prism: every point above or below the parcel is hidden.
    Potree allows at most 8 corners per polygon, so larger parcels are
    split into pieces.
  */
  var hiddenParcels = new Set();
  var clipPieces = [];
  var clipKey = "";
  var weSetClipTask = false;

  /*
    mode: "parcel" (all points), "buildings" (buildings only, ground fill),
    "trees" (buildings only, ground fill and trees) or null
  */
  function setRecordMode(record, mode) {
    parcelsOfRecord(record).forEach(function (parcel) {
      var id = parcelId(parcel);

      hiddenParcels.delete(id);
      buildingParcels.delete(id);
      greenParcels.delete(id);

      if (mode === "parcel") {
        hiddenParcels.add(id);
      } else if (mode === "buildings" || mode === "trees") {
        buildingParcels.add(id);
        if (mode === "trees") {
          greenParcels.add(id);
        }
        prepareBuildings(parcel).catch(function () {});
      }
    });

    updateHideButton();
    updatePanel();

    if (mode === "parcel" && window.state && state.sectionVolume) {
      status("The parcel is hidden once the section is closed");
    }
  }

  function showAllParcels() {
    hiddenParcels.clear();
    buildingParcels.clear();
    greenParcels.clear();
    updateHideButton();
    updatePanel();
  }

  function cross(o, a, b) {
    return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  }

  function cleanRing(ring) {
    var points = ring.slice();

    if (points.length > 1) {
      var first = points[0], last = points[points.length - 1];
      if (first[0] === last[0] && first[1] === last[1]) {
        points.pop();
      }
    }

    /* Drop repeated and straight-through corners */
    var changed = true;
    while (changed && points.length > 3) {
      changed = false;
      for (var i = 0; i < points.length; i++) {
        var a = points[(i + points.length - 1) % points.length];
        var b = points[i];
        var c = points[(i + 1) % points.length];
        var length = Math.hypot(c[0] - a[0], c[1] - a[1]) || 1;

        if (Math.abs(cross(a, b, c)) / length < 0.01) {
          points.splice(i, 1);
          changed = true;
          break;
        }
      }
    }

    var area = 0;
    for (var k = 0; k < points.length; k++) {
      var p = points[k], q = points[(k + 1) % points.length];
      area += p[0] * q[1] - q[0] * p[1];
    }

    /* Counter-clockwise */
    return area < 0 ? points.reverse() : points;
  }

  function insideTriangle(p, a, b, c) {
    return cross(a, b, p) > 1e-9 && cross(b, c, p) > 1e-9 && cross(c, a, p) > 1e-9;
  }

  /* Ear clipping: triangles as index triples, counter-clockwise */
  function triangulate(points) {
    var indices = points.map(function (_, i) { return i; });
    var triangles = [];
    var guard = 0;

    while (indices.length > 3 && guard++ < 10000) {
      var cut = false;

      for (var i = 0; i < indices.length; i++) {
        var ia = indices[(i + indices.length - 1) % indices.length];
        var ib = indices[i];
        var ic = indices[(i + 1) % indices.length];
        var a = points[ia], b = points[ib], c = points[ic];

        if (cross(a, b, c) <= 1e-9) {
          continue;
        }

        var blocked = indices.some(function (index) {
          return index !== ia && index !== ib && index !== ic &&
            insideTriangle(points[index], a, b, c);
        });

        if (!blocked) {
          triangles.push([ia, ib, ic]);
          indices.splice(i, 1);
          cut = true;
          break;
        }
      }

      if (!cut) {
        break;
      }
    }

    if (indices.length === 3) {
      triangles.push(indices.slice());
    }

    return triangles;
  }

  /* Neighbouring triangles grouped into pieces of at most 8 corners */
  function splitRing(ring) {
    var points = cleanRing(ring);

    if (points.length < 3) {
      return [];
    }

    if (points.length <= 8) {
      return [points];
    }

    var triangles = triangulate(points);
    var edgeOwners = {};

    triangles.forEach(function (triangle, t) {
      for (var e = 0; e < 3; e++) {
        var u = triangle[e], v = triangle[(e + 1) % 3];
        var key = Math.min(u, v) + ":" + Math.max(u, v);
        (edgeOwners[key] = edgeOwners[key] || []).push(t);
      }
    });

    function neighbours(t) {
      var result = [];
      var triangle = triangles[t];
      for (var e = 0; e < 3; e++) {
        var u = triangle[e], v = triangle[(e + 1) % 3];
        (edgeOwners[Math.min(u, v) + ":" + Math.max(u, v)] || []).forEach(function (other) {
          if (other !== t) result.push(other);
        });
      }
      return result;
    }

    var used = new Array(triangles.length).fill(false);
    var pieces = [];

    for (var seed = 0; seed < triangles.length; seed++) {
      if (used[seed]) {
        continue;
      }

      /* Up to 6 connected triangles = up to 8 corners */
      var group = [seed];
      used[seed] = true;

      for (var g = 0; g < group.length && group.length < 6; g++) {
        neighbours(group[g]).forEach(function (other) {
          if (!used[other] && group.length < 6) {
            used[other] = true;
            group.push(other);
          }
        });
      }

      /* Outline of the group: edges that belong to only one of its triangles */
      var directed = {};
      var count = {};

      group.forEach(function (t) {
        var triangle = triangles[t];
        for (var e = 0; e < 3; e++) {
          var u = triangle[e], v = triangle[(e + 1) % 3];
          var key = Math.min(u, v) + ":" + Math.max(u, v);
          count[key] = (count[key] || 0) + 1;
          directed[u + ">" + v] = [u, v];
        }
      });

      var next = {};
      var boundary = 0;
      var pinch = false;

      Object.keys(directed).forEach(function (key) {
        var edge = directed[key];
        if (count[Math.min(edge[0], edge[1]) + ":" + Math.max(edge[0], edge[1])] === 1) {
          if (next[edge[0]] !== undefined) pinch = true;
          next[edge[0]] = edge[1];
          boundary++;
        }
      });

      var start = Number(Object.keys(next)[0]);
      var loop = [start];
      var current = next[start];

      while (current !== undefined && current !== start && loop.length <= boundary) {
        loop.push(current);
        current = next[current];
      }

      if (!pinch && current === start && loop.length === boundary && loop.length <= 8) {
        pieces.push(loop.map(function (index) { return points[index]; }));
      } else {
        /* Unusual shape: use the single triangles of this group */
        group.forEach(function (t) {
          pieces.push(triangles[t].map(function (index) { return points[index]; }));
        });
      }
    }

    return pieces;
  }

  function maxClipPieces() {
    try {
      var gl = viewer.renderer.getContext();
      var vectors = gl.getParameter(gl.MAX_VERTEX_UNIFORM_VECTORS) || 1024;
      /* Each piece uses 13 uniform slots; keep room for Potree's own */
      return Math.max(4, Math.floor((vectors - 320) / 13));
    } catch (error) {
      return 40;
    }
  }

  function buildClipPieces(shift) {
    var Matrix4 = viewer.scene.getActiveCamera().matrixWorld.constructor;
    var identity = new Matrix4();
    var pieces = [];

    parcels.forEach(function (parcel) {
      if (!hiddenParcels.has(parcelId(parcel))) {
        return;
      }

      parcel.polygons.forEach(function (rings) {
        var moved = rings[0].map(function (point) {
          return [point[0] + shift[0], point[1] + shift[1]];
        });

        splitRing(moved).forEach(function (piece) {
          pieces.push({
            name: "parcel_hide_" + parcelId(parcel),
            initialized: true,
            parcelPiece: true,
            viewMatrix: identity.clone(),
            projMatrix: identity.clone(),
            markers: piece.map(function (point) {
              return { position: { x: point[0], y: point[1], z: 0 } };
            })
          });
        });
      });
    });

    return pieces;
  }

  function removeClipPieces() {
    if (!window.viewer || !viewer.scene || !viewer.scene.polygonClipVolumes) {
      return;
    }

    var list = viewer.scene.polygonClipVolumes;

    for (var i = list.length - 1; i >= 0; i--) {
      if (list[i] && list[i].parcelPiece) {
        list.splice(i, 1);
      }
    }
  }

  /* Runs every frame while Parcel Analysis is on */
  /* Hidden parcels and removed buildings show while the analysis is on, or when kept */
  function editsShown() {
    return active || (options.keep && (hiddenParcels.size > 0 || buildingParcels.size > 0));
  }

  function syncClipping() {
    if (!window.viewer || !viewer.scene || !window.Potree) {
      return;
    }

    var section = window.state && state.sectionVolume;
    var want = editsShown() && hiddenParcels.size > 0 && !section;
    var shift = getShift();

    if (!want) {
      if (clipPieces.length) {
        removeClipPieces();
        clipPieces = [];
        clipKey = "";
      }

      if (weSetClipTask && !section) {
        viewer.setClipTask(Potree.ClipTask.NONE);
      }
      weSetClipTask = false;
      return;
    }

    var key = Array.from(hiddenParcels).sort().join(",") + "|" + shift.join(",");

    if (key !== clipKey) {
      removeClipPieces();
      clipPieces = buildClipPieces(shift);

      var limit = maxClipPieces();
      if (clipPieces.length > limit) {
        clipPieces = clipPieces.slice(0, limit);
        status("Too many hidden parcels for this device; some stay visible", "error");
      }

      Array.prototype.push.apply(viewer.scene.polygonClipVolumes, clipPieces);
      clipKey = key;
    }

    if (viewer.clipTask !== Potree.ClipTask.SHOW_OUTSIDE) {
      viewer.setClipTask(Potree.ClipTask.SHOW_OUTSIDE);
    }
    if (viewer.clipMethod !== Potree.ClipMethod.INSIDE_ANY) {
      viewer.setClipMethod(Potree.ClipMethod.INSIDE_ANY);
    }
    weSetClipTask = true;
  }


  /* ------------------------------------------------------------------------ */
  /* REMOVING BUILDINGS                                                       */
  /* ------------------------------------------------------------------------ */

  /*
    The scans are not classified, so buildings are found per parcel:
      - the terrain comes from swissALTI3D (without buildings),
      - on a 0.5 m grid, a cell is roof where points stand clearly above the
        terrain, most of them are not green and they form a smooth surface
        (tree crowns are bumpy and green),
      - small spots are dropped, small enclosed gaps (dark skylights,
        shadows) are closed, and the outline grows by 1 m for walls and eaves,
      - building points get an internal class that is not drawn; vegetation
        above the roof and the ground around stay,
      - new points on the terrain fill the gap, as dense as the points
        around, in one of three shades from grey to meadow green that follow
        the colour of the ground nearby.
    When zooming in or out (more or fewer points loaded) the detection and
    the fill are redone, so the fill keeps the density of its surroundings.
  */
  var HIDDEN_CLASS = 31;
  var CELL = 0.5;
  var ROOF_MIN = 1.8;          /* m above terrain: lowest roofs (garages, sheds) */
  var ROOF_SURE = 3.0;         /* m above terrain: above this colour alone decides */
  var GROW_CELLS = 2;          /* 1 m around the roof for walls and eaves */
  var MAX_FILL_POINTS = 400000;
  var EXTEND_OWN = 8;          /* m beyond the parcel line, along the roof of an own registered building */
  var EXTEND_EAVES = 2;        /* m beyond the parcel line without own register entries (eaves) */
  var buildingParcels = new Set();
  var greenParcels = new Set();      /* removed buildings replaced by trees */
  var buildingInfo = new Map();      /* parcel id -> { mask, roof, grid, dz, fill } */
  var buildingLoading = new Map();   /* key -> promise */
  var touchedGeometries = new Set();
  var hiddenPoints = new WeakMap();  /* geometry -> { indices, original } */
  var buildingKey = "";
  var three = null;
  var loadWatch = { total: 0, since: 0 };

  /* Three shades from grey to meadow, as hue; brightness comes from the surroundings */
  var FILL_SHADES = [
    [0.49, 0.50, 0.46],   /* grey: gravel, paths, asphalt nearby */
    [0.45, 0.51, 0.39],   /* grey-green: worn or dry meadow */
    [0.37, 0.52, 0.28]    /* pasture green */
  ];

  function isGreen(r, g, b) {
    return g > r * 1.06 && g >= b;
  }

  /* three.js classes from objects Potree already created */
  function threeClasses() {
    if (three) {
      return three;
    }

    var found = {};

    state.loadedClouds.forEach(function (cloud) {
      if (!found.RawMaterial && cloud.material) {
        /* PointCloudMaterial extends RawShaderMaterial */
        var proto = Object.getPrototypeOf(cloud.material);
        while (proto && !Object.prototype.hasOwnProperty.call(proto, "isRawShaderMaterial")) {
          proto = Object.getPrototypeOf(proto);
        }
        if (proto) {
          found.RawMaterial = proto.constructor;
        }
      }

      (cloud.visibleNodes || []).some(function (node) {
        var geometry = node.geometryNode && node.geometryNode.geometry;
        if (geometry && geometry.attributes.position && geometry.setAttribute && node.sceneNode) {
          found.Points = node.sceneNode.constructor;
          found.Geometry = geometry.constructor;
          found.Attribute = geometry.attributes.position.constructor;
          return true;
        }
        return false;
      });
    });

    if (found.RawMaterial && found.Points && found.Geometry && found.Attribute) {
      three = found;
    }

    return three;
  }

  /*
    Registered buildings (federal register GWR) around the parcel: one
    point per building, with the parcel number it stands on. Used to tell
    this parcel's roofs from the neighbours' where they touch.
  */
  function loadBuildingRegister(parcel) {
    var key = "parcelGwr:" + parcelId(parcel);
    var cached = cacheGet(key);
    if (cached) {
      return Promise.resolve(cached);
    }

    var box = [
      Math.floor(parcel.bbox[0] - 30 + settings.offsetE), Math.floor(parcel.bbox[1] - 30 + settings.offsetN),
      Math.ceil(parcel.bbox[2] + 30 + settings.offsetE), Math.ceil(parcel.bbox[3] + 30 + settings.offsetN)
    ].join(",");

    var url =
      GEO_API + "/ech/MapServer/identify?geometryType=esriGeometryEnvelope" +
      "&geometry=" + box + "&mapExtent=" + box + "&imageDisplay=1000,1000,96&tolerance=0" +
      "&layers=all:ch.bfs.gebaeude_wohnungs_register&sr=2056&returnGeometry=true" +
      "&geometryFormat=geojson&limit=200&lang=de";

    return fetch(url)
      .then(function (response) { return response.ok ? response.json() : { results: [] }; })
      .then(function (data) {
        var points = (data.results || []).map(function (result) {
          var p = result.properties || {};
          var xy = result.geometry && result.geometry.coordinates;
          if (!result.geometry || result.geometry.type !== "Point" || !xy) return null;
          if (p.gstat === 1007 || p.gstat === 1005) return null;   /* demolished / not usable */
          return {
            x: xy[0] - settings.offsetE,
            y: xy[1] - settings.offsetN,
            own: (parcel.egrid && p.egrid === parcel.egrid) || String(p.lparz || "").trim() === String(parcel.number)
          };
        }).filter(Boolean);
        cacheSet(key, points);
        return points;
      })
      .catch(function () {
        return [];   /* without the register only eaves are followed */
      });
  }

  /* Terrain heights on a 1 m grid around the parcel (Swiss grid, as in the survey) */
  function loadTerrain(parcel) {
    var key = "parcelTerrain2:" + parcelId(parcel);
    var cached = cacheGet(key);

    if (cached) {
      cached.z = Float32Array.from(cached.z);
      return Promise.resolve(cached);
    }

    var margin = 10;   /* room for roofs reaching over the parcel line */
    var x0 = Math.floor(parcel.bbox[0] - margin);
    var y0 = Math.floor(parcel.bbox[1] - margin);
    var cols = Math.ceil(parcel.bbox[2] + margin - x0) + 1;
    var rows = Math.ceil(parcel.bbox[3] + margin - y0) + 1;
    var z = new Float32Array(cols * rows).fill(NaN);

    var tasks = [];

    for (var r = 0; r < rows; r++) {
      (function (row) {
        tasks.push(function () {
          var y = y0 + row + settings.offsetN;
          var line = {
            type: "LineString",
            coordinates: [[x0 + settings.offsetE, y], [x0 + cols - 1 + settings.offsetE, y]]
          };

          var url =
            GEO_API + "/profile.json?sr=2056&nb_points=" + Math.max(2, cols * 2) +
            "&geom=" + encodeURIComponent(JSON.stringify(line));

          return fetch(url)
            .then(function (response) {
              return response.ok ? response.json() : [];
            })
            .then(function (points) {
              var samples = (points || []).map(function (point) {
                var alts = point.alts || {};
                return [
                  point.easting - settings.offsetE,
                  Number(alts.COMB !== undefined ? alts.COMB : alts.DTM2 !== undefined ? alts.DTM2 : alts.DTM25)
                ];
              }).filter(function (sample) {
                return isFinite(sample[1]);
              }).sort(function (a, b) {
                return a[0] - b[0];
              });

              /* Resample the profile onto the grid columns */
              var k = 0;
              for (var c = 0; c < cols && samples.length; c++) {
                var x = x0 + c;
                while (k < samples.length - 2 && samples[k + 1][0] < x) {
                  k++;
                }
                var a = samples[k], b = samples[Math.min(k + 1, samples.length - 1)];
                var t = b[0] > a[0] ? Math.min(1, Math.max(0, (x - a[0]) / (b[0] - a[0]))) : 0;
                z[row * cols + c] = a[1] + (b[1] - a[1]) * t;
              }
            })
            .catch(function () {});
        });
      })(r);
    }

    return runLimited(tasks, 6).then(function () {
      var grid = { x0: x0, y0: y0, cols: cols, rows: rows, z: z };
      cacheSet(key, { x0: x0, y0: y0, cols: cols, rows: rows, z: Array.from(z) });
      return grid;
    });
  }

  /* Terrain height at survey coordinates (bilinear) */
  function terrainAt(grid, x, y) {
    var fx = x - grid.x0, fy = y - grid.y0;
    var c = Math.floor(fx), r = Math.floor(fy);

    if (c < 0 || r < 0 || c >= grid.cols - 1 || r >= grid.rows - 1) {
      return NaN;
    }

    var tx = fx - c, ty = fy - r;
    var i = r * grid.cols + c;
    var z00 = grid.z[i], z10 = grid.z[i + 1], z01 = grid.z[i + grid.cols], z11 = grid.z[i + grid.cols + 1];

    return (z00 * (1 - tx) + z10 * tx) * (1 - ty) + (z01 * (1 - tx) + z11 * tx) * ty;
  }

  function insideParcel(parcel, x, y) {
    var box = parcel.bbox;

    if (x < box[0] || x > box[2] || y < box[1] || y > box[3]) {
      return false;
    }

    return parcel.polygons.some(function (rings) {
      return inRing(x, y, rings[0]) &&
        !rings.slice(1).some(function (hole) {
          return inRing(x, y, hole);
        });
    });
  }

  /* Every loaded point of the visible scans, in world coordinates */
  function forEachLoadedPoint(callback) {
    state.loadedClouds.forEach(function (cloud) {
      if (cloud.visible === false) {
        return;
      }

      (cloud.visibleNodes || []).forEach(function (node) {
        var geometry = node.geometryNode && node.geometryNode.geometry;
        var position = geometry && geometry.attributes.position;
        var color = geometry && (geometry.attributes.rgba || geometry.attributes.color);

        if (!position) {
          return;
        }

        var m = node.sceneNode.matrixWorld.elements;
        var p = position.array;
        var c = color ? color.array : null;
        var cs = color ? color.itemSize : 0;

        for (var i = 0; i < position.count; i++) {
          callback(
            p[i * 3] + m[12], p[i * 3 + 1] + m[13], p[i * 3 + 2] + m[14],
            c ? c[i * cs] : 0, c ? c[i * cs + 1] : 0, c ? c[i * cs + 2] : 0
          );
        }
      });
    });
  }

  /* Number of points loaded right now (cheap: counts per node) */
  function loadedPointTotal() {
    var total = 0;
    state.loadedClouds.forEach(function (cloud) {
      if (cloud.visible === false) return;
      (cloud.visibleNodes || []).forEach(function (node) {
        var geometry = node.geometryNode && node.geometryNode.geometry;
        if (geometry && geometry.attributes.position) {
          total += geometry.attributes.position.count;
        }
      });
    });
    return total;
  }

  /* Grid of 0.5 m cells over the parcel, with the terrain margin around it */
  function cellGrid(grid) {
    var cols = Math.round((grid.cols - 1) / CELL);
    var rows = Math.round((grid.rows - 1) / CELL);
    return {
      x0: grid.x0, y0: grid.y0, cols: cols, rows: rows,
      index: function (x, y) {
        var c = Math.floor((x - grid.x0) / CELL), r = Math.floor((y - grid.y0) / CELL);
        return c >= 0 && r >= 0 && c < cols && r < rows ? r * cols + c : -1;
      }
    };
  }

  function median(values) {
    if (!values.length) return NaN;
    values.sort(function (a, b) { return a - b; });
    return values[Math.floor(values.length / 2)];
  }

  /* Connected groups of set cells (4-neighbours) */
  function groups(mask, cols, rows, value, visit) {
    var seen = new Uint8Array(mask.length);
    for (var s = 0; s < mask.length; s++) {
      if (mask[s] !== value || seen[s]) continue;
      var stack = [s], group = [], border = false;
      seen[s] = 1;
      while (stack.length) {
        var q = stack.pop();
        group.push(q);
        var qc = q % cols, qr = (q - qc) / cols;
        if (qc === 0 || qr === 0 || qc === cols - 1 || qr === rows - 1) border = true;
        if (qc + 1 < cols && mask[q + 1] === value && !seen[q + 1]) { seen[q + 1] = 1; stack.push(q + 1); }
        if (qc > 0 && mask[q - 1] === value && !seen[q - 1]) { seen[q - 1] = 1; stack.push(q - 1); }
        if (qr + 1 < rows && mask[q + cols] === value && !seen[q + cols]) { seen[q + cols] = 1; stack.push(q + cols); }
        if (qr > 0 && mask[q - cols] === value && !seen[q - cols]) { seen[q - cols] = 1; stack.push(q - cols); }
      }
      visit(group, border);
    }
  }

  /*
    Finds the building cells of a parcel from the points loaded now.
    Also measures the ground around: density (for the fill) and colour.
  */
  function detectBuildings(parcel, grid, shift, gwr) {
    var cells = cellGrid(grid);
    var n = cells.cols * cells.rows;
    var cols = cells.cols, rows = cells.rows;

    var high = new Uint16Array(n);       /* points above ROOF_MIN */
    var highGreen = new Uint16Array(n);
    var hMin = new Float32Array(n).fill(Infinity);
    var hMax = new Float32Array(n).fill(-Infinity);
    var heights = new Array(n);          /* non-green heights, for the roof level */
    var lows = new Array(n);             /* heights near the terrain, for the ground level */
    var groundCount = new Uint16Array(n);
    var greenGround = new Uint16Array(n);  /* grass that stays visible */
    var groundRGB = new Float32Array(n * 3);
    var inside = new Uint8Array(n);
    var groundDiffs = [];
    var samples = [];
    var vegColours = [];
    var support = 0;

    /* A cell counts when any part of it lies in the parcel (the points are clipped exactly later) */
    for (var k = 0; k < n; k++) {
      var kc = k % cols, kr = (k - kc) / cols;
      var cx0 = cells.x0 + kc * CELL, cy0 = cells.y0 + kr * CELL;
      inside[k] = (
        insideParcel(parcel, cx0 + CELL / 2, cy0 + CELL / 2) ||
        insideParcel(parcel, cx0, cy0) || insideParcel(parcel, cx0 + CELL, cy0) ||
        insideParcel(parcel, cx0, cy0 + CELL) || insideParcel(parcel, cx0 + CELL, cy0 + CELL)
      ) ? 1 : 0;
    }

    var x1 = cells.x0 + cols * CELL, y1 = cells.y0 + rows * CELL;

    forEachLoadedPoint(function (x, y, z, r, g, b) {
      var sx = x - shift[0], sy = y - shift[1];
      if (sx < cells.x0 || sy < cells.y0 || sx >= x1 || sy >= y1) return;

      var ground = terrainAt(grid, sx, sy);
      if (!isFinite(ground)) return;

      var cell = cells.index(sx, sy);
      if (cell < 0) return;

      var h = z - ground;
      if (inside[cell]) {
        support++;
        if (Math.abs(h) < 2 && groundDiffs.length < 30000) {
          groundDiffs.push(h);
        }
      }
      samples.push(cell, h, r, g, b);
    });

    /* The scan and the terrain model differ a little in height */
    groundDiffs.sort(function (a, b) { return a - b; });
    var dz = groundDiffs.length ? groundDiffs[Math.floor(groundDiffs.length * 0.3)] : 0;

    for (var i = 0; i < samples.length; i += 5) {
      var c = samples[i], hh = samples[i + 1] - dz;
      var green = isGreen(samples[i + 2], samples[i + 3], samples[i + 4]);

      if (Math.abs(hh) < 0.5) {
        groundCount[c]++;
        if (green) greenGround[c]++;
        groundRGB[c * 3] += samples[i + 2];
        groundRGB[c * 3 + 1] += samples[i + 3];
        groundRGB[c * 3 + 2] += samples[i + 4];
      }

      if (Math.abs(hh) < 1.2) {
        (lows[c] || (lows[c] = [])).push(hh);
      }

      /* Colours of real tree crowns nearby, for planted trees */
      if (green && hh > 2.5 && vegColours.length < 6000) {
        vegColours.push(samples[i + 2], samples[i + 3], samples[i + 4]);
      }

      if (hh > ROOF_MIN) {
        high[c]++;
        if (green) {
          highGreen[c]++;
        } else {
          (heights[c] || (heights[c] = [])).push(hh);
        }
        if (hh < hMin[c]) hMin[c] = hh;
        if (hh > hMax[c]) hMax[c] = hh;
      }
    }

    /*
      Ground level per cell, measured from the scan (lower quarter of the
      points near the terrain, so grass and low bushes don't lift it).
      The fill follows it, so it meets the surrounding ground without a step.
    */
    var groundH = new Float32Array(n).fill(NaN);
    for (var gi = 0; gi < n; gi++) {
      var list = lows[gi];
      if (list && list.length >= 2) {
        list.sort(function (a, b) { return a - b; });
        groundH[gi] = list[Math.floor(list.length * 0.25)];
      }
    }

    /* Roof candidates on the whole grid, decided on the 3 x 3 neighbourhood (1.5 m) */
    var candidate = new Uint8Array(n);
    var roof = new Float32Array(n).fill(NaN);

    for (var m = 0; m < n; m++) {
      if (!high[m]) continue;

      var mc = m % cols, mr = (m - mc) / cols;
      var count = 0, greenCount = 0;

      for (var dy = -1; dy <= 1; dy++) {
        for (var dx = -1; dx <= 1; dx++) {
          var nc = mc + dx, nr = mr + dy;
          if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue;
          var q = nr * cols + nc;
          count += high[q];
          greenCount += highGreen[q];
        }
      }

      var notGreen = count ? 1 - greenCount / count : 0;
      /* A roof is smooth within half a metre; a tree crown is not */
      var smooth = high[m] < 3 || hMax[m] - hMin[m] < 1.2;
      var level = median((heights[m] || []).slice());

      var isRoof = count >= 3 && (
        (notGreen >= 0.75 && (smooth || level > ROOF_SURE)) ||
        (notGreen >= 0.55 && smooth && level > ROOF_SURE)
      );

      if (isRoof && isFinite(level)) {
        candidate[m] = 1;
        roof[m] = level;
      }
    }

    /* Roofs inside the parcel */
    var mask = new Uint8Array(n);
    for (var mi = 0; mi < n; mi++) {
      if (candidate[mi] && inside[mi]) mask[mi] = 1;
    }

    /* Drop small spots (a chimney of a neighbour, a car, noise): under 3 m² */
    groups(mask, cols, rows, 1, function (group) {
      if (group.length * CELL * CELL < 3) {
        group.forEach(function (cell) { mask[cell] = 0; });
      }
    });

    /*
      Roofs that reach over the parcel line: follow the same roof surface
      outwards (no height jump between neighbouring cells), but only as long
      as the nearest registered building (GWR) stands on this parcel. That
      stops at the party wall of a semi-detached house. Without own
      register entries, only eaves up to 2 m are taken.
    */
    var outside = new Uint8Array(n);   /* cells outside the parcel that belong to the building */
    var own = (gwr || []).filter(function (point) { return point.own; });
    var foreign = (gwr || []).filter(function (point) { return !point.own; });
    var reach = own.length ? EXTEND_OWN : EXTEND_EAVES;

    /* Distance (in cells) from the parcel */
    var distance = new Uint16Array(n).fill(65535);
    var front = [];
    for (var di = 0; di < n; di++) {
      if (inside[di]) { distance[di] = 0; front.push(di); }
    }
    for (var head = 0; head < front.length; head++) {
      var a = front[head], ac = a % cols, ar = (a - ac) / cols;
      for (var ny = -1; ny <= 1; ny++) {
        for (var nx = -1; nx <= 1; nx++) {
          var bc = ac + nx, br = ar + ny;
          if (bc < 0 || br < 0 || bc >= cols || br >= rows) continue;
          var bq = br * cols + bc;
          if (distance[bq] > distance[a] + 1) {
            distance[bq] = distance[a] + 1;
            front.push(bq);
          }
        }
      }
    }

    function belongsHere(cell) {
      var cc = cell % cols, cr = (cell - cc) / cols;
      var x = cells.x0 + (cc + 0.5) * CELL, y = cells.y0 + (cr + 0.5) * CELL;
      var best = Infinity, bestOwn = false;
      (gwr || []).forEach(function (point) {
        var d = Math.hypot(point.x - x, point.y - y);
        if (d < best) { best = d; bestOwn = point.own; }
      });
      if (own.length) {
        return bestOwn;
      }
      /* No own entry: never closer to a neighbour's building point than 5 m */
      return !foreign.length || best > 5;
    }

    var queue = [];
    for (var qi = 0; qi < n; qi++) {
      if (mask[qi]) queue.push(qi);
    }
    for (var qh = 0; qh < queue.length; qh++) {
      var from = queue[qh], fc = from % cols, fr = (from - fc) / cols;
      for (var sy2 = -1; sy2 <= 1; sy2++) {
        for (var sx2 = -1; sx2 <= 1; sx2++) {
          var tc2 = fc + sx2, tr2 = fr + sy2;
          if (tc2 < 0 || tr2 < 0 || tc2 >= cols || tr2 >= rows) continue;
          var to = tr2 * cols + tc2;
          if (mask[to] || inside[to] || !candidate[to]) continue;
          if (distance[to] * CELL > reach) continue;
          if (Math.abs(roof[to] - roof[from]) > 1.0) continue;
          if (!belongsHere(to)) continue;
          mask[to] = 1;
          outside[to] = 1;
          queue.push(to);
        }
      }
    }

    /*
      Cells cut by the parcel line next to roof parts beyond it: the roof
      continues there, so their points are not cut at the line
    */
    for (var ci = 0; ci < n; ci++) {
      if (!mask[ci] || outside[ci]) continue;
      var ic = ci % cols, ir = (ci - ic) / cols, touches = false;
      for (var ey = -1; ey <= 1 && !touches; ey++) {
        for (var ex = -1; ex <= 1 && !touches; ex++) {
          var jc = ic + ex, jr = ir + ey;
          if (jc < 0 || jr < 0 || jc >= cols || jr >= rows) continue;
          var jq = jr * cols + jc;
          touches = outside[jq] === 1 && !inside[jq];
        }
      }
      if (touches) outside[ci] = 2;   /* 2: on the line, taken whole */
    }
    for (var cj = 0; cj < n; cj++) {
      if (outside[cj] === 2) outside[cj] = 1;
    }

    /* Close small gaps inside a roof (skylights, dark spots): under 6 m² */
    groups(mask, cols, rows, 0, function (group, border) {
      if (!border && group.length * CELL * CELL < 6) {
        group.forEach(function (cell) {
          if (inside[cell] || distance[cell] * CELL <= reach) {
            mask[cell] = 1;
            if (!inside[cell]) outside[cell] = 1;
          }
        });
      }
    });

    /* Grow by 1 m for walls and eaves; beyond the parcel only around roof parts that are already there */
    var grown = mask.slice();
    for (var t = 0; t < n; t++) {
      if (mask[t] !== 1) continue;
      var tc = t % cols, tr = (t - tc) / cols;
      for (var gy = -GROW_CELLS; gy <= GROW_CELLS; gy++) {
        for (var gx = -GROW_CELLS; gx <= GROW_CELLS; gx++) {
          var oc = tc + gx, or = tr + gy;
          if (oc < 0 || or < 0 || oc >= cols || or >= rows) continue;
          var o = or * cols + oc;
          if (inside[o]) {
            grown[o] = 1;
          } else if (outside[t] && (outside[o] || belongsHere(o))) {
            grown[o] = 1;
            outside[o] = 1;
          }
        }
      }
    }

    /* Ground around the building: density and colour for the fill */
    var groundPoints = 0, groundCells = 0;
    for (var u = 0; u < n; u++) {
      if (!grown[u] && groundCount[u]) {
        groundPoints += groundCount[u];
        groundCells++;
      }
    }

    var area = 0, beyond = 0;
    for (var v = 0; v < n; v++) {
      area += grown[v];
      if (grown[v] && outside[v]) beyond++;
    }

    return {
      cells: cells,
      mask: grown,
      inside: inside,
      outside: outside,
      roof: roof,
      dz: dz,
      grid: grid,
      gwr: gwr,
      area: area * CELL * CELL,
      beyond: beyond * CELL * CELL,
      support: support,
      /* points per m² on open ground around */
      density: groundCells ? groundPoints / (groundCells * CELL * CELL) : 0,
      groundCount: groundCount,
      greenGround: greenGround,
      groundRGB: groundRGB,
      groundH: groundH,
      vegColours: vegColours
    };
  }

  /* Building cell of a point (or -1); inside the parcel the outline cuts exactly */
  function buildingCell(info, parcel, sx, sy) {
    var cell = info.cells.index(sx, sy);
    if (cell < 0 || info.mask[cell] !== 1) {
      return -1;
    }
    return info.outside[cell] || insideParcel(parcel, sx, sy) ? cell : -1;
  }

  /*
    Ground level under the building, from the measured ground around:
    each building cell takes the distance-weighted ground of the open cells
    nearby; between cell centres it is interpolated, so the fill runs into
    the surrounding scan without a step at the edge.
  */
  function groundField(info) {
    var cols = info.cells.cols, rows = info.cells.rows, n = cols * rows;
    var field = new Float32Array(n).fill(NaN);

    /* Measured: open ground, and grass that stays visible inside the removed area */
    var fixed = new Uint8Array(n);
    for (var c = 0; c < n; c++) {
      if (isFinite(info.groundH[c]) && (!info.mask[c] || info.greenGround[c] >= 2)) {
        field[c] = info.groundH[c];
        fixed[c] = 1;
      }
    }

    for (var m = 0; m < n; m++) {
      if (!info.mask[m] || fixed[m]) continue;
      var mc = m % cols, mr = (m - mc) / cols;
      var sum = 0, weight = 0, found = 0;

      for (var radius = 1; radius <= 30 && found < 16; radius++) {
        for (var dy = -radius; dy <= radius; dy++) {
          for (var dx = -radius; dx <= radius; dx++) {
            if (Math.max(Math.abs(dx), Math.abs(dy)) !== radius) continue;
            var nc = mc + dx, nr = mr + dy;
            if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue;
            var q = nr * cols + nc;
            if (!fixed[q]) continue;
            var w = 1 / (dx * dx + dy * dy);
            sum += info.groundH[q] * w;
            weight += w;
            found++;
          }
        }
      }

      field[m] = weight ? sum / weight : 0;
    }

    return field;
  }

  function groundOffsetAt(info, field, x, y) {
    var fx = (x - info.cells.x0) / CELL - 0.5, fy = (y - info.cells.y0) / CELL - 0.5;
    var c0 = Math.floor(fx), r0 = Math.floor(fy);
    var tx = fx - c0, ty = fy - r0;
    var cols = info.cells.cols, rows = info.cells.rows;
    var sum = 0, weight = 0;

    for (var j = 0; j <= 1; j++) {
      for (var i = 0; i <= 1; i++) {
        var c = c0 + i, r = r0 + j;
        if (c < 0 || r < 0 || c >= cols || r >= rows) continue;
        var value = field[r * cols + c];
        if (!isFinite(value)) continue;
        var w = (i ? tx : 1 - tx) * (j ? ty : 1 - ty);
        sum += value * w;
        weight += w;
      }
    }

    return weight > 1e-6 ? sum / weight : 0;
  }

  function cellOf(info, sx, sy) {
    var cell = info.cells.index(sx, sy);
    return cell >= 0 && info.mask[cell] === 1 ? cell : -1;
  }

  /* Average colour of the open ground around a cell (searches outwards up to 6 m) */
  function groundColourNear(info, cell) {
    var cols = info.cells.cols, rows = info.cells.rows;
    var cc = cell % cols, cr = (cell - cc) / cols;
    var r = 0, g = 0, b = 0, weight = 0, found = 0;

    for (var radius = 1; radius <= 16 && found < 40; radius++) {
      for (var dy = -radius; dy <= radius; dy++) {
        for (var dx = -radius; dx <= radius; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== radius) continue;
          var nc = cc + dx, nr = cr + dy;
          if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue;
          var q = nr * cols + nc;
          var count = info.groundCount[q];
          if (!count || info.mask[q]) continue;
          var w = 1 / radius;
          r += info.groundRGB[q * 3] / count * w;
          g += info.groundRGB[q * 3 + 1] / count * w;
          b += info.groundRGB[q * 3 + 2] / count * w;
          weight += w;
          found++;
        }
      }
    }

    return weight ? [r / weight, g / weight, b / weight] : [95, 110, 80];
  }

  function luminance(c) {
    return 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
  }

  /*
    Conifers for "Forest" (spruce and fir, as around Brienz/Brinzauls).
    Two kinds, mixed at random:
      - branch whorls: tiers of drooping branches, each a loose sleeve of
        needle points,
      - needle tufts: the crown built from many small flat clumps of
        needles, cloudy like the photogrammetric trees in the scan.
    No trunk: the lowest branches reach close to the ground. Colours are
    the tree colours of the scan nearby (the darkest fifth and the
    brightest few left out), so the forest matches the existing vegetation;
    without enough samples a fixed palette is used. Trees are 5 to 18 m
    tall and stand close together over the whole parcel. Positions, sizes and shapes come from a random
    sequence seeded with the parcel, so a parcel always gets the same trees.
  */
  var CONIFER_PALETTE = [[62, 82, 40], [74, 96, 48], [88, 108, 58], [70, 92, 52], [56, 78, 44], [80, 100, 62]];

  function plantTrees(parcel, info, shift, field, spacing, positions, colours) {
    var seed = 1;
    String(parcelId(parcel)).split("").forEach(function (ch) {
      seed = (seed * 31 + ch.charCodeAt(0)) % 2147483647;
    });
    function random() {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    }
    /* Roughly normal distribution (for fuzz around branches and tufts) */
    function gauss() {
      return (random() + random() + random() - 1.5) * 1.15;
    }

    /* The whole parcel is planted, plus building parts beyond its line */
    var cells = info.cells;
    var spots = [];
    for (var c = 0; c < info.mask.length; c++) {
      if (info.inside[c] || info.mask[c]) spots.push(c);
    }
    if (!spots.length) return 0;

    function onParcel(x, y) {
      return insideParcel(parcel, x, y) || buildingCell(info, parcel, x, y) >= 0;
    }

    /* Tree colours of the scan nearby, without the darkest fifth (shadow) and the brightest few */
    var samples = [];
    for (var v = 0; v + 2 < info.vegColours.length; v += 3) {
      samples.push([info.vegColours[v], info.vegColours[v + 1], info.vegColours[v + 2]]);
    }
    samples.sort(function (a, b) { return luminance(a) - luminance(b); });
    var palette = samples.slice(Math.floor(samples.length * 0.2), Math.floor(samples.length * 0.95));
    if (palette.length < 30) palette = CONIFER_PALETTE;

    function groundAt(x, y) {
      return terrainAt(info.grid, x, y) + info.dz + groundOffsetAt(info, field, x, y);
    }

    var added = 0;
    function push(x, y, z, light) {
      var base = palette[Math.floor(random() * palette.length)];
      var k = light * (0.88 + random() * 0.24);
      positions.push(x + shift[0], y + shift[1], z);
      colours.push(
        Math.min(1, base[0] / 255 * k),
        Math.min(1, base[1] / 255 * k),
        Math.min(1, base[2] / 255 * k)
      );
      added++;
    }

    /* Spacing of the needle points: as dense as the scan, but not finer than 12 cm */
    var step = Math.max(0.15, spacing);

    /* Branch whorls: every 35-60 cm a ring of 5-7 drooping branches */
    function whorlTree(x, y, ground, height) {
      var radius = height * (0.15 + random() * 0.05);
      var start = Math.min(0.8, height * (0.03 + random() * 0.07));
      var z = start;

      while (z < height * 0.97) {
        var t = (z - start) / (height - start);
        var length = radius * Math.pow(1 - t, 0.9) + 0.15;
        var branches = 5 + Math.floor(random() * 3);

        for (var b = 0; b < branches; b++) {
          var angle = random() * Math.PI * 2;
          var count = Math.max(6, Math.round(length * 3.5 / step));

          for (var i = 0; i < count; i++) {
            var s = Math.pow(random(), 0.8);                     /* along the branch */
            var droop = -0.35 * length * s * s;                  /* tips hang down */
            var fuzz = 0.12 + 0.28 * s * (1 - t * 0.5);          /* sleeve widens to the tip */
            push(
              x + Math.cos(angle) * s * length + gauss() * fuzz,
              y + Math.sin(angle) * s * length + gauss() * fuzz,
              ground + z + droop + gauss() * fuzz * 0.6,
              0.85 + 0.2 * t + 0.12 * s
            );
          }
        }
        z += 0.35 + random() * 0.25;
      }

      /* Leader at the top */
      for (var k = 0; k < 6; k++) {
        push(x + gauss() * 0.03, y + gauss() * 0.03, ground + height - k * 0.12, 1.05);
      }
      return radius;
    }

    /* Needle tufts: the crown as many small flat clumps */
    function tuftTree(x, y, ground, height) {
      var radius = height * (0.15 + random() * 0.05);
      var start = Math.min(0.8, height * (0.03 + random() * 0.07));
      var tufts = Math.round(height * height * 1.4);

      for (var n = 0; n < tufts; n++) {
        var t = 1 - Math.sqrt(random());
        var z = start + t * (height - start);
        var reach = radius * Math.pow(1 - t, 0.9);
        var r = reach * (0.35 + random() * 0.65);
        var angle = random() * Math.PI * 2;
        var cx = x + Math.cos(angle) * r;
        var cy = y + Math.sin(angle) * r;
        var cz = z - 0.25 * r;
        var size = (0.25 + random() * 0.3) * (0.6 + 0.4 * (1 - t));
        var count = Math.max(4, Math.round(4 * Math.PI * size * size / (step * step) * 0.7));
        var light = 0.8 + 0.2 * t + 0.15 * (reach > 0.01 ? r / reach : 1);

        for (var i = 0; i < count; i++) {
          /* Random direction on a flattened sphere */
          var dx = gauss(), dy = gauss(), dz = gauss();
          var len = Math.hypot(dx, dy, dz) || 1;
          var d = size * (0.7 + random() * 0.3) / len;
          push(cx + dx * d, cy + dy * d, ground + cz + dz * d * 0.6, light);
        }
      }
      return radius;
    }

    /*
      Trees close together, the same density on every parcel: about one per
      20 m², placed until no more fit. Heights from 5 m up to 18 m on small
      parcels and up to 25 m on large ones (from about 2000 m²), more small
      than tall trees; crowns may touch and overlap a little.
    */
    var area = spots.length * CELL * CELL;
    var tallest = 18 + 7 * Math.min(1, Math.max(0, (area - 500) / 1500));
    var wanted = Math.max(1, Math.round(area / 20));
    var attempts = Math.max(3000, wanted * 60);
    var trees = [];

    for (var attempt = 0; attempt < attempts && trees.length < wanted; attempt++) {
      var cell = spots[Math.floor(random() * spots.length)];
      var col = cell % cells.cols, row = (cell - col) / cells.cols;
      var tx = cells.x0 + (col + random()) * CELL;
      var ty = cells.y0 + (row + random()) * CELL;
      if (!onParcel(tx, ty)) continue;

      var height = 5 + Math.pow(random(), 1.3) * (tallest - 5);
      var radius = height * 0.17;
      var fits = trees.every(function (tree) {
        return Math.hypot(tree.x - tx, tree.y - ty) > (tree.radius + radius) * 0.62;
      });
      if (!fits) continue;

      trees.push({ x: tx, y: ty, height: height, radius: radius });
    }

    /*
      Point budget: about 1.5 million points for the whole forest. Large
      forests get slightly coarser needles instead of fewer trees.
    */
    var estimate = 0;
    trees.forEach(function (tree) { estimate += tree.height * tree.height * 42; });
    estimate *= (0.15 / step) * (0.15 / step);
    if (estimate > 1500000) {
      step *= Math.sqrt(estimate / 1500000);
    }

    trees.forEach(function (tree) {
      var ground = groundAt(tree.x, tree.y);
      if (!isFinite(ground)) return;
      if (random() < 0.5) {
        whorlTree(tree.x, tree.y, ground, tree.height);
      } else {
        tuftTree(tree.x, tree.y, ground, tree.height);
      }
    });

    return added;
  }

  /* Points on the ground where the building stood (and trees, if asked) */
  function buildFill(parcel, info, shift, withTrees) {
    var classes = threeClasses();
    /* A forest is planted even on a parcel without a building */
    if (!classes || (!info.area && !withTrees)) {
      return null;
    }

    /* As dense as the ground around (within sensible limits) */
    var density = Math.min(400, Math.max(4, info.density || 16));
    density = Math.min(density, MAX_FILL_POINTS / Math.max(1, info.area));
    var spacing = 1 / Math.sqrt(density);

    var seed = 7;
    function noise() {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    }

    var positions = [];
    var colours = [];
    var cellColour = new Map();
    var shadeLum = FILL_SHADES.map(function (shade) { return luminance(shade); });
    var cells = info.cells;
    var x1 = cells.x0 + cells.cols * CELL, y1 = cells.y0 + cells.rows * CELL;
    var field = groundField(info);

    /*
      Brightness: half from the ground nearby, half from all open ground
      around, so the shadow of the removed building does not print onto
      the fill
    */
    var sum = [0, 0, 0], total = 0;
    for (var q = 0; q < info.groundCount.length; q++) {
      if (info.mask[q] || !info.groundCount[q]) continue;
      sum[0] += info.groundRGB[q * 3]; sum[1] += info.groundRGB[q * 3 + 1]; sum[2] += info.groundRGB[q * 3 + 2];
      total += info.groundCount[q];
    }
    var overallLum = total ? luminance([sum[0] / total, sum[1] / total, sum[2] / total]) : 110;

    for (var y = cells.y0; y < y1; y += spacing) {
      for (var x = cells.x0; x < x1; x += spacing) {
        var px = x + (noise() - 0.5) * spacing * 0.8;
        var py = y + (noise() - 0.5) * spacing * 0.8;
        var cell = buildingCell(info, parcel, px, py);
        if (cell < 0) continue;

        var ground = terrainAt(info.grid, px, py);
        if (!isFinite(ground)) continue;

        /* Where grass stays visible (it is green), add only what is missing */
        var kept = info.greenGround[cell] / (density * CELL * CELL);
        if (kept > 0 && noise() < kept) continue;

        var around = cellColour.get(cell);
        if (!around) {
          around = groundColourNear(info, cell);
          cellColour.set(cell, around);
        }

        /* Grey, grey-green or green, after how green the ground nearby is */
        var greenness = (around[1] - Math.max(around[0], around[2])) / Math.max(around[1], 1);
        /* Under planted trees the ground is a meadow: one shade greener */
        if (withTrees) greenness += 0.08;
        var dither = (noise() - 0.5) * 0.06;
        var shade = greenness + dither < 0.04 ? 0 : greenness + dither < 0.12 ? 1 : 2;

        /* Brightness of the ground nearby, with a little variation */
        var lum = Math.min(0.62, Math.max(0.2, (luminance(around) + overallLum) / 2 / 255));
        var k = lum / shadeLum[shade] * (0.92 + noise() * 0.16);

        var level = ground + info.dz + groundOffsetAt(info, field, px, py);
        positions.push(px + shift[0], py + shift[1], level + (noise() - 0.5) * 0.04);
        colours.push(
          Math.min(1, FILL_SHADES[shade][0] * k),
          Math.min(1, FILL_SHADES[shade][1] * k),
          Math.min(1, FILL_SHADES[shade][2] * k)
        );
      }
    }

    var groundPoints = positions.length / 3;
    var treePoints = withTrees ? plantTrees(parcel, info, shift, field, spacing, positions, colours) : 0;

    if (!positions.length) {
      return null;
    }

    var geometry = new classes.Geometry();
    geometry.setAttribute("position", new classes.Attribute(new Float32Array(positions), 3));
    geometry.setAttribute("fillColor", new classes.Attribute(new Float32Array(colours), 3));
    geometry.computeBoundingSphere();

    var material = new classes.RawMaterial({
      uniforms: {
        uSpacing: { value: spacing },
        uSize: { value: 1 },
        uFixed: { value: 0 },
        uMin: { value: 2 },
        uMax: { value: 50 },
        uScreenHeight: { value: 800 },
        uCircle: { value: 0 },
        /* The section box of the viewer (same test as Potree's clip boxes) */
        uClipOn: { value: 0 },
        uClipInverse: { value: viewer.scene.getActiveCamera().matrixWorld.clone() }
      },
      vertexShader: [
        "precision highp float;",
        "attribute vec3 position;",
        "attribute vec3 fillColor;",
        "uniform mat4 modelViewMatrix;",
        "uniform mat4 projectionMatrix;",
        "uniform float uSpacing, uSize, uFixed, uMin, uMax, uScreenHeight, uClipOn;",
        "uniform mat4 uClipInverse;",
        "varying vec3 vColor;",
        "varying float vClipped;",
        "void main() {",
        "  vec4 mv = modelViewMatrix * vec4(position, 1.0);",
        "  gl_Position = projectionMatrix * mv;",
        "  float scale = projectionMatrix[1][1] * uScreenHeight * 0.5;",
        "  float proj = projectionMatrix[3][3] > 0.5 ? scale : scale / max(0.001, -mv.z);",
        "  float size = uFixed > 0.0 ? uFixed : uSize * uSpacing * proj;",
        "  gl_PointSize = clamp(size, uMin, uMax);",
        "  vColor = fillColor;",
        "  vec3 local = (uClipInverse * vec4(position, 1.0)).xyz;",
        "  vClipped = uClipOn > 0.5 && any(greaterThan(abs(local), vec3(0.5))) ? 1.0 : 0.0;",
        "}"
      ].join("\n"),
      fragmentShader: [
        "precision highp float;",
        "uniform float uCircle;",
        "varying vec3 vColor;",
        "varying float vClipped;",
        "void main() {",
        "  if (vClipped > 0.5) discard;",
        "  if (uCircle > 0.5 && length(gl_PointCoord - 0.5) > 0.5) discard;",
        "  gl_FragColor = vec4(vColor, 1.0);",
        "}"
      ].join("\n")
    });

    var points = new classes.Points(geometry, material);
    points.name = "parcel_fill_" + parcelId(parcel);
    points.frustumCulled = false;
    points.userData.fillPoints = groundPoints;
    points.userData.treePoints = treePoints;
    points.userData.withTrees = Boolean(withTrees);

    return points;
  }

  /* Same point size rules as the scan (Potree: fixed, attenuated or adaptive) */
  function updateFillSize(fill) {
    var uniforms = fill.material.uniforms;
    var cloud = null;
    state.loadedClouds.forEach(function (c) { if (!cloud && c.visible !== false) cloud = c; });
    var material = cloud && cloud.material;

    uniforms.uScreenHeight.value = viewer.renderer.domElement.height || 800;

    if (!material) return;

    var types = window.Potree && Potree.PointSizeType;
    /* Potree's adaptive size is about twice the point spacing at size 1 (checked on the scans) */
    var size = Number(material.size) || 1;
    uniforms.uSize.value = size * 2;
    uniforms.uFixed.value = types && material.pointSizeType === types.FIXED ? size : 0;
    uniforms.uMin.value = Number(material.minSize) || 2;
    uniforms.uMax.value = Number(material.maxSize) || 50;
    uniforms.uCircle.value = window.Potree && Potree.PointShape && material.shape !== Potree.PointShape.SQUARE ? 1 : 0;

    /* Follow the section: show only what lies inside the section box */
    var section = window.state && state.sectionVolume;
    if (section && section.matrixWorld) {
      section.updateMatrixWorld && section.updateMatrixWorld(true);
      var inverse = uniforms.uClipInverse.value;
      inverse.copy(section.matrixWorld);
      if (typeof inverse.invert === "function") {
        inverse.invert();
      } else {
        inverse.getInverse(section.matrixWorld);
      }
      uniforms.uClipOn.value = 1;
    } else {
      uniforms.uClipOn.value = 0;
    }
  }

  function removeFill(info) {
    if (info && info.fill) {
      viewer.scene.scene.remove(info.fill);
      info.fill.geometry.dispose();
      info.fill.material.dispose();
      info.fill = null;
    }
  }

  /* Runs the detection on the points loaded now and replaces the fill */
  var detectVersion = 0;

  function applyDetection(parcel, grid, shift, previous, gwr) {
    var id = parcelId(parcel);
    var info = detectBuildings(parcel, grid, shift, gwr);

    /* With fewer points (zoomed out) keep the better outline, but adapt the density */
    if (previous && !previous.failed && previous.support > info.support * 1.1) {
      info.mask = previous.mask;
      info.outside = previous.outside;
      info.roof = previous.roof;
      info.area = previous.area;
      info.beyond = previous.beyond;
      info.support = previous.support;
    }

    /* No open ground measured right now: keep the density from before */
    if (previous && !previous.failed && !info.density && previous.density) {
      info.density = previous.density;
    }

    removeFill(previous);

    info.base = id + "|" + shift.join(",");
    info.key = info.base + "#" + (++detectVersion);
    info.shift = shift;
    info.fill = buildFill(parcel, info, shift, greenParcels.has(id));
    info.fillTrees = greenParcels.has(id);
    info.loadedTotal = loadedPointTotal();

    if (info.fill && buildingParcels.has(id) && editsShown()) {
      updateFillSize(info.fill);
      viewer.scene.scene.add(info.fill);
    }

    buildingInfo.set(id, info);
    return info;
  }

  /* Detects the buildings of a parcel (once per shift) and adds the fill */
  function prepareBuildings(parcel) {
    var id = parcelId(parcel);
    var shift = getShift();
    var base = id + "|" + shift.join(",");

    var known = buildingInfo.get(id);
    if (known && known.base === base) {
      return Promise.resolve(known);
    }

    if (buildingLoading.has(base)) {
      return buildingLoading.get(base);
    }

    status("Finding buildings on parcel " + parcel.number + "…");

    var promise = Promise.all([loadTerrain(parcel), loadBuildingRegister(parcel)]).then(function (loaded) {
      var info = applyDetection(parcel, loaded[0], shift, null, loaded[1]);
      removeFill(known);
      buildingLoading.delete(base);

      var removed = "buildings removed (" + Math.round(info.area) + " m²" +
        (info.beyond >= 1 ? ", of which " + Math.round(info.beyond) + " m² beyond the parcel line" : "") + ")";
      if (greenParcels.has(parcelId(parcel))) {
        status("Parcel " + parcel.number + ": forest planted" + (info.area ? ", " + removed : ""));
      } else {
        status(
          info.area
            ? "Parcel " + parcel.number + ": " + removed
            : "Parcel " + parcel.number + ": no building found. Zoom in closer and try again"
        );
      }

      return info;
    }).catch(function (error) {
      console.error("Parcel Analysis (buildings):", error);
      /* Remember the failure, so it is not retried on every frame */
      buildingInfo.set(id, { base: base, key: base + "#failed", failed: true, area: 0 });
      buildingLoading.delete(base);
      status("Could not find the buildings of parcel " + parcel.number, "error");
      throw error;
    });

    buildingLoading.set(base, promise);
    return promise;
  }

  /*
    Zooming loads more points (or drops them). Once loading has settled and
    the amount changed by a quarter, detect again: a sharper outline and a
    fill as dense as the points around it.
  */
  function redetectWhenLoaded(ready) {
    if (!ready.length) return;

    var now = performance.now();
    var total = loadedPointTotal();

    if (!total) return;

    if (Math.abs(total - loadWatch.total) > loadWatch.total * 0.02) {
      loadWatch.total = total;
      loadWatch.since = now;
      return;
    }

    if (now - loadWatch.since < 800) return;

    ready.forEach(function (entry) {
      var before = entry.info.loadedTotal || 1;
      if (Math.abs(total - before) / before > 0.25) {
        applyDetection(entry.parcel, entry.info.grid, entry.info.shift, entry.info, entry.info.gwr);
      }
    });
  }

  function ensureHiddenClass() {
    var classes = viewer.classifications;

    if (classes && (!classes[HIDDEN_CLASS] || classes[HIDDEN_CLASS].visible !== false)) {
      var copy = Object.assign({}, classes);
      copy[HIDDEN_CLASS] = { visible: false, name: "hidden by parcel analysis", color: [0, 0, 0, 1] };
      viewer.setClassifications(copy);
    }
  }

  function restoreGeometry(geometry) {
    var stored = hiddenPoints.get(geometry);
    var attribute = geometry.attributes.classification;

    if (stored && attribute) {
      for (var i = 0; i < stored.indices.length; i++) {
        attribute.array[stored.indices[i]] = stored.original[i];
      }
      attribute.needsUpdate = true;
    }

    hiddenPoints.delete(geometry);
    geometry._parcelBuildingKey = null;
  }

  function restoreAllGeometries() {
    touchedGeometries.forEach(restoreGeometry);
    touchedGeometries.clear();
  }

  /* Runs every frame: marks building points in nodes that are new or outdated */
  function syncBuildings() {
    if (!window.viewer || !window.state || !state.loadedClouds) {
      return;
    }

    var shift = getShift();
    var ready = [];

    buildingParcels.forEach(function (id) {
      var parcel = parcels.find(function (p) { return parcelId(p) === id; });
      var info = buildingInfo.get(id);

      if (!parcel) return;

      if (!info || info.base !== id + "|" + shift.join(",")) {
        prepareBuildings(parcel).catch(function () {});
        return;
      }

      if (!info.failed) {
        ready.push({ parcel: parcel, info: info });
      }
    });

    if (editsShown()) {
      redetectWhenLoaded(ready);
      ready = ready.map(function (entry) {
        return { parcel: entry.parcel, info: buildingInfo.get(parcelId(entry.parcel)) };
      });
    }

    /* Fill points: shown only for parcels that are removed right now */
    buildingInfo.forEach(function (info, id) {
      if (info.failed) return;

      /* Switched between "Remove buildings" and "Forest": rebuild the fill */
      var wantTrees = greenParcels.has(id);
      if (buildingParcels.has(id) && Boolean(info.fillTrees) !== wantTrees) {
        var parcel = parcels.find(function (p) { return parcelId(p) === id; });
        if (parcel) {
          removeFill(info);
          info.fill = buildFill(parcel, info, info.shift, wantTrees);
          info.fillTrees = wantTrees;
        }
      }

      if (!info.fill) return;

      var show = editsShown() && buildingParcels.has(id);
      var shown = info.fill.parent === viewer.scene.scene;
      if (show) updateFillSize(info.fill);
      if (show && !shown) viewer.scene.scene.add(info.fill);
      if (!show && shown) viewer.scene.scene.remove(info.fill);
    });

    var key = editsShown()
      ? ready.map(function (entry) { return entry.info.key; }).sort().join(";")
      : "";

    if (key !== buildingKey) {
      restoreAllGeometries();
      buildingKey = key;
    }

    if (!key) {
      return;
    }

    ensureHiddenClass();

    state.loadedClouds.forEach(function (cloud) {
      (cloud.visibleNodes || []).forEach(function (node) {
        var geometry = node.geometryNode && node.geometryNode.geometry;

        if (!geometry || geometry._parcelBuildingKey === key) {
          return;
        }

        var position = geometry.attributes.position;
        var classification = geometry.attributes.classification;
        var color = geometry.attributes.rgba || geometry.attributes.color;

        geometry._parcelBuildingKey = key;

        if (!position || !classification) {
          return;
        }

        var m = node.sceneNode.matrixWorld.elements;
        var p = position.array;
        var c = color ? color.array : null;
        var cs = color ? color.itemSize : 0;
        var indices = [];
        var original = [];

        /* No bounding-box shortcut here: depending on the format, node
           boxes are stored relative to the node or in world coordinates.
           The cell test below rejects points outside a parcel quickly. */
        for (var i = 0; i < position.count; i++) {
          var sx = p[i * 3] + m[12] - shift[0];
          var sy = p[i * 3 + 1] + m[13] - shift[1];
          var z = p[i * 3 + 2] + m[14];

          for (var e = 0; e < ready.length; e++) {
            var entry = ready[e];
            var cell = buildingCell(entry.info, entry.parcel, sx, sy);
            if (cell < 0) {
              continue;
            }

            var h = z - (terrainAt(entry.info.grid, sx, sy) + entry.info.dz);
            var green = c ? isGreen(c[i * cs], c[i * cs + 1], c[i * cs + 2]) : false;
            var roofLevel = entry.info.roof[cell];

            /*
              In a building cell everything that is not vegetation goes,
              including the ground and the foot of the walls (the fill
              replaces them). Green points on the roof itself (moss, green
              tiles) go too; a tree above the roof or a bush stays.
            */
            var onRoof = isFinite(roofLevel) && Math.abs(h - roofLevel) < 0.8;

            if (h > -1 && (!green || onRoof)) {
              indices.push(i);
              original.push(classification.array[i]);
              classification.array[i] = HIDDEN_CLASS;
            }
            break;
          }
        }

        if (indices.length) {
          hiddenPoints.set(geometry, {
            indices: Uint32Array.from(indices),
            original: Uint8Array.from(original)
          });
          touchedGeometries.add(geometry);
          classification.needsUpdate = true;
        }
      });
    });
  }



  /* ------------------------------------------------------------------------ */
  /* OUTLINES ON SCREEN                                                       */
  /* ------------------------------------------------------------------------ */

  function project(point) {
    return window.MeasureTool && typeof window.MeasureTool.project === "function"
      ? window.MeasureTool.project({ x: point[0], y: point[1], z: point[2] })
      : null;
  }

  function outlinePath(parcel, shift) {
    var d = "";

    parcel.outline.forEach(function (points) {
      var drawing = false;

      points.forEach(function (point) {
        var screen = project([point[0] + shift[0], point[1] + shift[1], point[2]]);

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

    var shift = getShift();
    var visible = "";
    var hidden = "";

    /* Outlines can be switched off; the outline under the mouse still shows */
    if (options.outlines) {
      parcels.forEach(function (parcel) {
        if (hiddenParcels.has(parcelId(parcel)) || buildingParcels.has(parcelId(parcel))) {
          hidden += outlinePath(parcel, shift);
        } else {
          visible += outlinePath(parcel, shift);
        }
      });
    }

    pathAll.setAttribute("d", visible);
    pathHidden.setAttribute("d", hidden);
    pathHover.setAttribute("d", hoverParcel && !aligning ? outlinePath(hoverParcel, shift) : "");

    /* The first corner chosen while aligning */
    if (alignCorner) {
      var screen = project([alignCorner[0] + shift[0], alignCorner[1] + shift[1], alignCorner[2]]);
      markCorner.setAttribute("visibility", screen ? "visible" : "hidden");
      if (screen) {
        markCorner.setAttribute("cx", screen.x.toFixed(1));
        markCorner.setAttribute("cy", screen.y.toFixed(1));
      }
    } else {
      markCorner.setAttribute("visibility", "hidden");
    }

    syncClipping();
    syncBuildings();
    updatePanelScan();

    frame = window.requestAnimationFrame(drawOverlay);
  }


  /* ------------------------------------------------------------------------ */
  /* PANEL                                                                    */
  /* ------------------------------------------------------------------------ */

  var panelScanKey = null;

  function shortScanName(scan) {
    if (!scan) {
      return "no scan open";
    }
    return typeof window.displayScanName === "function"
      ? window.displayScanName(scan)
      : String(scan.name || scan.filename);
  }

  function updatePanelScan() {
    var key = scanKey(activeScan());

    if (key !== panelScanKey) {
      panelScanKey = key;
      updatePanel();
    }
  }

  function updatePanel() {
    if (!panel) {
      return;
    }

    panel.hidden = !active;

    if (!active) {
      return;
    }

    var shift = getShift();
    var hiddenNumbers = parcels
      .filter(function (parcel) { return hiddenParcels.has(parcelId(parcel)); })
      .map(function (parcel) { return parcel.number; });
    var buildingNumbers = parcels
      .filter(function (parcel) {
        return buildingParcels.has(parcelId(parcel)) && !greenParcels.has(parcelId(parcel));
      })
      .map(function (parcel) { return parcel.number; });
    var treeNumbers = parcels
      .filter(function (parcel) { return greenParcels.has(parcelId(parcel)); })
      .map(function (parcel) { return parcel.number; });

    panel.querySelector(".pp-scan").textContent = shortScanName(activeScan());
    panel.querySelector(".pp-shift").textContent =
      "Shift x " + (shift[0] >= 0 ? "+" : "") + shift[0].toFixed(2) +
      " m · y " + (shift[1] >= 0 ? "+" : "") + shift[1].toFixed(2) + " m";

    var outlinesButton = panel.querySelector(".pp-outlines");
    outlinesButton.setAttribute("aria-pressed", String(options.outlines));
    outlinesButton.textContent = options.outlines ? "Outlines on" : "Outlines off";
    panel.querySelector(".pp-keep").setAttribute("aria-pressed", String(options.keep));

    var alignButton = panel.querySelector(".pp-align");
    alignButton.textContent = aligning ? "Done" : "Align";
    alignButton.setAttribute("aria-pressed", String(aligning));

    var hint = panel.querySelector(".pp-hint");
    hint.hidden = !aligning;
    hint.textContent = alignCorner
      ? "Now click the same corner in the model."
      : "Click a corner of a yellow outline, then the same corner in the model. Arrow keys: 10 cm, with Shift 1 m.";

    var hiddenRow = panel.querySelector(".pp-hidden");
    hiddenRow.hidden = hiddenNumbers.length + buildingNumbers.length + treeNumbers.length === 0;
    panel.querySelector(".pp-hidden-list").textContent = [
      hiddenNumbers.length ? "Hidden: " + hiddenNumbers.join(", ") : "",
      buildingNumbers.length ? "Without buildings: " + buildingNumbers.join(", ") : "",
      treeNumbers.length ? "Forest: " + treeNumbers.join(", ") : ""
    ].filter(Boolean).join(" · ");
  }

  function createPanel(host) {
    panel = document.createElement("div");
    panel.className = "parcel-panel";
    panel.hidden = true;

    panel.innerHTML =
      '<div class="pp-title">Parcels · <span class="pp-scan"></span></div>' +
      '<div class="pp-shift"></div>' +
      '<div class="pp-row">' +
        '<button type="button" class="pp-align">Align</button>' +
        '<button type="button" class="pp-reset">Reset</button>' +
        '<button type="button" class="pp-copy">Copy settings</button>' +
      "</div>" +
      '<p class="pp-hint" hidden></p>' +
      '<div class="pp-row pp-options">' +
        '<button type="button" class="pp-outlines" title="Show or hide the parcel outlines">Outlines</button>' +
        '<button type="button" class="pp-keep" title="Keep hidden parcels, removed buildings and trees after closing Parcel Analysis">Keep after closing</button>' +
      "</div>" +
      '<div class="pp-hidden" hidden>' +
        '<span class="pp-hidden-list"></span> ' +
        '<button type="button" class="pp-show-all">Show all</button>' +
      "</div>";

    panel.querySelector(".pp-align").addEventListener("click", function () {
      setAligning(!aligning);
    });

    panel.querySelector(".pp-reset").addEventListener("click", function () {
      resetShift();
      status("Parcel outlines reset for this scan");
    });

    panel.querySelector(".pp-copy").addEventListener("click", function () {
      copyText(shiftsSnippet()).then(function () {
        status("Settings copied: paste them into parcelAnalysis in location-config.js");
      }, function () {
        window.prompt("Copy these settings into location-config.js", shiftsSnippet());
      });
    });

    panel.querySelector(".pp-show-all").addEventListener("click", showAllParcels);

    panel.querySelector(".pp-outlines").addEventListener("click", function () {
      options.outlines = !options.outlines;
      saveOptions();
      updatePanel();
    });

    panel.querySelector(".pp-keep").addEventListener("click", function () {
      options.keep = !options.keep;
      saveOptions();
      updatePanel();
      status(options.keep
        ? "Changes stay visible after closing Parcel Analysis"
        : "Changes are shown only while Parcel Analysis is open");
    });

    ["pointerdown", "wheel", "keydown"].forEach(function (type) {
      panel.addEventListener(type, function (event) {
        event.stopPropagation();
      });
    });

    host.appendChild(panel);
  }


  /* ------------------------------------------------------------------------ */
  /* SETUP                                                                    */
  /* ------------------------------------------------------------------------ */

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

    pathHidden = document.createElementNS(ns, "path");
    pathHidden.setAttribute("class", "parcel-hidden");

    pathHover = document.createElementNS(ns, "path");
    pathHover.setAttribute("class", "parcel-hover");

    markCorner = document.createElementNS(ns, "circle");
    markCorner.setAttribute("class", "parcel-corner");
    markCorner.setAttribute("r", "6");
    markCorner.setAttribute("visibility", "hidden");

    overlay.append(pathAll, pathHidden, pathHover, markCorner);
    host.appendChild(overlay);

    createPanel(host);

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

    /* Before the viewer's own keys, so arrows move outlines, not the camera */
    window.addEventListener("keydown", onAlignKey, true);

    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && pinned) {
        unpin();
      }
    });
  }

  /*
    While Parcel Analysis is closed but its changes are kept, only the
    hiding and the fill points keep running (no outlines, no windows).
  */
  var keptFrame = 0;

  function keptLoop() {
    keptFrame = 0;
    if (active || !editsShown()) {
      return;
    }
    syncClipping();
    syncBuildings();
    keptFrame = window.requestAnimationFrame(keptLoop);
  }

  function startKeptLoop() {
    if (!keptFrame) {
      keptFrame = window.requestAnimationFrame(keptLoop);
    }
  }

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
      aligning = false;
      alignCorner = null;
      unpin();
      window.cancelAnimationFrame(frame);
      frame = 0;
      /* Hidden parcels come back while the analysis is off, unless kept */
      syncClipping();
      syncBuildings();
      updatePanel();
      if (editsShown()) {
        startKeptLoop();
        status("Parcel Analysis off · changes kept (open it again and use Show all to undo)");
      } else {
        status("Parcel Analysis off");
      }
      return;
    }

    updatePanel();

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
    },
    getShift: getShift,
    setShift: setShift,
    hidden: function () {
      return Array.from(hiddenParcels);
    },
    withTrees: function () {
      return Array.from(greenParcels);
    },
    withoutBuildings: function () {
      return Array.from(buildingParcels);
    },
    splitRing: splitRing
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start, { once: true });
  } else {
    start();
  }
})();
