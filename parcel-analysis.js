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
  - "Hide points" in a pinned window hides all points inside that parcel.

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
    ".parcel-tooltip .pt-actions { display: none; margin: 0 0 6px; }",
    ".parcel-tooltip.is-pinned .pt-actions { display: block; }",
    ".parcel-tooltip .pt-hide, .parcel-panel button { min-height: 0; padding: 4px 9px; border: 1px solid #555555;",
    "  border-radius: 0; color: #dddddd; background: #111111; font: inherit; font-size: 10px;",
    "  letter-spacing: 0.06em; text-transform: uppercase; cursor: pointer; }",
    ".parcel-tooltip .pt-hide:hover, .parcel-panel button:hover { color: #ffffff; border-color: #aaaaaa; }",
    ".parcel-tooltip .pt-hide[aria-pressed='true'], .parcel-panel .pp-align[aria-pressed='true'] {",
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

  function isRecordHidden(record) {
    var list = parcelsOfRecord(record);
    return list.length > 0 && list.every(function (parcel) {
      return hiddenParcels.has(parcelId(parcel));
    });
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
      '<div class="pt-actions"><button type="button" class="pt-hide"></button></div>';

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

    tooltip.querySelector(".pt-hide").addEventListener("click", function (event) {
      event.stopPropagation();
      toggleRecordHidden(record);
    });

    updateHideButton();
  }

  function updateHideButton() {
    var hideButton = tooltip && tooltip.querySelector(".pt-hide");

    if (!hideButton || !tooltipRecord) {
      return;
    }

    var hidden = isRecordHidden(tooltipRecord);
    hideButton.textContent = hidden ? "Show points" : "Hide points";
    hideButton.setAttribute("aria-pressed", String(hidden));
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

  function toggleRecordHidden(record) {
    var list = parcelsOfRecord(record);
    var hide = !isRecordHidden(record);

    list.forEach(function (parcel) {
      if (hide) {
        hiddenParcels.add(parcelId(parcel));
      } else {
        hiddenParcels.delete(parcelId(parcel));
      }
    });

    updateHideButton();
    updatePanel();

    if (hide && window.state && state.sectionVolume) {
      status("Points are hidden once the section is closed");
    }
  }

  function showAllParcels() {
    hiddenParcels.clear();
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
  function syncClipping() {
    if (!window.viewer || !viewer.scene || !window.Potree) {
      return;
    }

    var section = window.state && state.sectionVolume;
    var want = active && hiddenParcels.size > 0 && !section;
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

    parcels.forEach(function (parcel) {
      if (hiddenParcels.has(parcelId(parcel))) {
        hidden += outlinePath(parcel, shift);
      } else {
        visible += outlinePath(parcel, shift);
      }
    });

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

    panel.querySelector(".pp-scan").textContent = shortScanName(activeScan());
    panel.querySelector(".pp-shift").textContent =
      "Shift x " + (shift[0] >= 0 ? "+" : "") + shift[0].toFixed(2) +
      " m · y " + (shift[1] >= 0 ? "+" : "") + shift[1].toFixed(2) + " m";

    var alignButton = panel.querySelector(".pp-align");
    alignButton.textContent = aligning ? "Done" : "Align";
    alignButton.setAttribute("aria-pressed", String(aligning));

    var hint = panel.querySelector(".pp-hint");
    hint.hidden = !aligning;
    hint.textContent = alignCorner
      ? "Now click the same corner in the model."
      : "Click a corner of a yellow outline, then the same corner in the model. Arrow keys: 10 cm, with Shift 1 m.";

    var hiddenRow = panel.querySelector(".pp-hidden");
    hiddenRow.hidden = hiddenNumbers.length === 0;
    panel.querySelector(".pp-hidden-list").textContent =
      "Hidden: " + hiddenNumbers.join(", ");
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
      /* Hidden parcels come back while the analysis is off */
      syncClipping();
      updatePanel();
      status("Parcel Analysis off");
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
    splitRing: splitRing
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start, { once: true });
  } else {
    start();
  }
})();
