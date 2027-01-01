(function () {
  "use strict";
  NgChm.markFile();

  // MatrixManager is responsible for retrieving clustered heat maps.
  //

  // Once the maps have been loaded,
  // - MMGR.getAllHeatMaps() returns all maps.
  // - MMGR.getHeatMap() returns the current map.
  // - MMGR.getHeatMapByName(name) returns the first map with that name or null.

  // Define Namespace for NgChm MatrixManager
  const MMGR = NgChm.createNS("NgChm.MMGR");

  const UTIL = NgChm.importNS("NgChm.UTIL");
  const HEAT = NgChm.importNS("NgChm.HEAT");

  const UHM = NgChm.importNS("NgChm.UHM");
  const COMPAT = NgChm.importNS("NgChm.CM");

  const debugMMGR = UTIL.getDebugFlag("mmgr");
  const debugWorker = UTIL.getDebugFlag("mmgr-worker");

  // NG-CHMs can be loaded from the following types of sources:
  //
  MMGR.API_SOURCE = "api"; // NG-CHM can be accessed via API (e.g. shaidy server).
  MMGR.WEB_SOURCE = "web"; // NG-CHM can be accessed in a web folder.
  MMGR.ZIP_SOURCE = "zip"; // NG-CHM is stored in a zip archive.

  // The loader we are using to access all NG-CHMs. It will be created and
  // initialized when we know the type of the source.
  var ngchmLoader = null;
  let loaderLifetime;
  let loadedBy;

  // An archive save belongs to a loaded map and the loader that supplied it.
  MMGR.getArchiveSource = function (map) {
    if (!loadedBy || loadedBy !== ngchmLoader || !allHeatMaps.includes(map)) return null;
    return { fromServer: loadedBy.fileSrc === MMGR.API_SOURCE, signal: loaderLifetime.signal };
  };

  function replaceLoader(loader) {
    const previous = loaderLifetime;
    ngchmLoader = loader;
    loaderLifetime = new AbortController();
    previous?.abort();
    return loader;
  }

  MMGR.getSource = function getSource() {
    if (!ngchmLoader) {
      throw `trying to get NG-CHM source before it has been determined`;
    }
    return ngchmLoader.fileSrc;
  };

  // Send request to a server (not necessarily the API server).
  MMGR.callServlet = callServlet;
  function callServlet(verb, url, data) {
    const form = document.createElement("form");
    form.action = url;
    form.method = verb;
    if (data) {
      const input = document.createElement("textarea");
      input.name = "configData";
      input.id = "configData";
      input.value = data;
      form.appendChild(input);
    }
    form.style.display = "none";
    document.body.appendChild(form);
    form.submit();
  }

  // For both API_SOURCE and WEB_SOURCE, we will create a Worker process to overlap I/O and computation.
  function WebLoader () {
    this.worker = null;
    this.mapsInitialized = 0;
    this.heatMapCache = new Map();
  }

  // Return the API endpoint for NG-CHMs loaded from an API endpoint.
  MMGR.getApi = function () {
    if (!ngchmLoader) {
      throw `cannot get API before ngchmLoader defined`;
    }
    if (ngchmLoader.fileSrc != MMGR.API_SOURCE) {
      throw `cannot get API for source type ${ngchmLoader.fileSrc}`;
    }
    return ngchmLoader.baseURL;
  };

  // Create a worker thread to request/receive json data and tiles.  Using a separate
  // thread allows large I/O to overlap extended periods of heavy computation.
  //
  // srcInfo.fileSrc determines the type of URLs used to load data/tiles.
  // API_SOURCE:
  // - The baseURL is srcInfo.options.api, which may be absolute or relative to document.location.origin.
  // - Tile URLs look like "${baseURL}/GetTile?map=" + mapId + "&datalayer=" + job.layer + "&level=" + job.level + "&tile=" + job.tileName
  // - GetDescriptors returns both descriptors and a revision; GetDescriptor is the legacy read fallback.
  // - API servers can also be used to lookup NG-CHMs by name
  // WEB_SOURCE:
  // - spec can be a comma-separated list of mapIds
  // - For each NG-CHM, the baseURL is srcInfo.options.repository + "/"
  // - Tile URLs look like "${baseURL}/" + mapId + "/" + job.layer + "/" + job.level + "/" + job.tileName+".tile"'
  //   - (A very long time ago, tiles had .bin extensions. When we discoved many ngchm files were being blocked by
  //     security scanners because of this, the extension was changed to .tile. If you look inside a very old ngchm file,
  //     you might find tiles named .bin.  You will have to rename all such files from <x>.bin to <x>.tile.
  // - JSON URLS look like "${baseURL}/" + name + ".json"
  //
  // ngChmsLoaded is a function that will be called when all requested NG-CHMs have loaded.
  // updateCallbacks is an array of callbacks that will be passed to every heatmap created by
  // the loader.
  WebLoader.prototype.createWorker = function createWorker (srcInfo, updateCallbacks, ngChmsLoaded) {
    const fileSrc = srcInfo.fileSrc;
    this.baseURL = getLoaderBaseURL(fileSrc);
    this.fileSrc = fileSrc;
    this.updateCallbacks = updateCallbacks;
    this.ngChmsLoaded = ngChmsLoaded;

    // Define worker script.
    // (it was seen to cause problems to include "use strict" in wS [code string passed to web worker])
    let wS = `const debug = ${debugWorker};`;
    wS += `const maxActiveRequests = 2;`; // Maximum number of tile requests that can be in flight concurrently
    wS += `var active = 0;`; // Number of tile requests in flight
    wS += `const pending = [];`; // Additional tile requests
    wS += `const baseURL = "${this.baseURL}";`; // Base URL to prepend to requests.
    wS += `const apiSource = ${fileSrc === MMGR.API_SOURCE};`;
    if (fileSrc == MMGR.API_SOURCE) {
      wS += `const nameLookupURL = "${this.baseURL}/GetMapByName/";`;
    }

    // Create a function that determines the get tile request.
    // Body of function depends on fileSrc.
    wS += "function tileURL(job){return baseURL+";
    if (fileSrc === MMGR.API_SOURCE) {
      wS +=
        '"GetTile?map=" + encodeURIComponent(job.mapId) + "&datalayer=" + encodeURIComponent(job.layer) + "&level=" + encodeURIComponent(job.level) + "&tile=" + encodeURIComponent(job.tileName)';
    } else {
      wS += 'job.mapId+"/"+job.layer+"/"+job.level+"/"+job.tileName+".tile"';
    }
    wS += ";}";

    // The following function is stringified and sent to the web loader.
    function loadTile(job) {
      if (active === maxActiveRequests) {
        pending.push(job);
        return;
      }
      active++;
      const req = new XMLHttpRequest();
      req.open("GET", tileURL(job), true);
      req.timeout = 30000;
      req.responseType = "arraybuffer";
      req.onreadystatechange = function () {
        if (req.readyState == req.DONE) {
          active--;
          if (pending.length > 0) {
            loadTile(pending.shift());
          }
          if (req.status !== 200 || !req.response) {
            postMessage({ op: "tileLoadFailed", mapId: job.mapId, job, status: req.status });
          } else {
            // Transfer buffer to main thread.
            postMessage({ op: "tileLoaded", mapId: job.mapId, job, buffer: req.response }, [
              req.response,
            ]);
          }
        }
      };
      req.send();
    }
    wS += loadTile.toString();

    // Create a function that determines the get JSON file request.
    // Body of function depends on the fileSrc of the NG-CHM.
    wS += "function jsonFileURL(name, mapId){return baseURL+";
    if (fileSrc === MMGR.API_SOURCE) {
      wS += '"GetDescriptor?map=" + encodeURIComponent(mapId) + "&type=" + name';
    } else {
      wS += 'mapId+"/"+name+".json"';
    }
    wS += ";}";

    // The following function is stringified and sent to the web loader.
    function loadJson(name, mapId, mapName) {
      const req = new XMLHttpRequest();
      req.open("GET", jsonFileURL(name, mapId), true);
      req.responseType = "json";
      req.onreadystatechange = function () {
        if (req.readyState == req.DONE) {
          if (req.status != 200) {
            postMessage({ op: "jsonLoadFailed", mapName, mapId, name });
          } else {
            // Send json to main thread.
            postMessage({ op: "jsonLoaded", mapName, mapId, name, json: req.response });
          }
        }
      };
      req.send();
    }
    wS += loadJson.toString();

    // This function will be stringified and sent to the web loader.
    function handleMessage(e) {
      if (debug)
        console.log({ m: "Worker: got message", e, t: performance.now() });
      if (e.data.op === "loadTile") {
        loadTile(e.data.job);
      } else if (e.data.op === "loadMapById") {
        getConfigAndData(e.data.mapId, e.data.mapId);
      } else if (e.data.op === "loadMapByName") {
        getMapId(e.data.mapName);
      } else {
        console.error ("WebWorker: Unknown message received", { message: e.data });
      }
    }
    wS += handleMessage.toString();

    // This function will be stringified and sent to the web loader.
    async function getConfigAndData(mapId, mapName) {
      if (apiSource && await loadDescriptorSnapshot(mapId, mapName)) return;
      // Retrieve all map configuration data.
      loadJson("mapConfig", mapId, mapName);
      // Retrieve all map supporting data (e.g. labels, dendros) from JSON.
      loadJson("mapData", mapId, mapName);
    }
    wS += getConfigAndData.toString();

    // Return false only for servers without the aggregate endpoint.
    async function loadDescriptorSnapshot(mapId, mapName) {
      try {
        const response = await fetch(baseURL + "GetDescriptors?map=" + encodeURIComponent(mapId), { cache: "no-store" });
        if ([404, 405, 501].includes(response.status)) return false;
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const text = await response.text();
        let snapshot;
        try {
          snapshot = JSON.parse(text);
        } catch (error) {
          // Some legacy servers route unrecognized URLs to a non-JSON success page.
          if (!/[/+]json(?:\s*;|$)/i.test(response.headers.get("Content-Type") || "")) return false;
          throw error;
        }

        function parseDescriptor(raw) {
          if (typeof raw !== "string") throw new Error("Missing descriptor text");
          const json = JSON.parse(raw);
          if (!json || typeof json !== "object" || Array.isArray(json)) throw new Error("Expected a JSON object");
          return json;
        }
        const mapConfig = parseDescriptor(snapshot.mapConfig);
        const mapData = parseDescriptor(snapshot.mapData);
        const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
        const configuration = mapConfig.data_configuration;
        const info = isObject(configuration) && configuration.map_information;
        const validEntries = value => isObject(value) && Object.keys(value).length > 0 && Object.values(value).every(isObject);
        const dimensions = ["total_rows", "total_cols", "tile_rows", "tile_cols", "rows_per_tile", "cols_per_tile"];
        const levels = isObject(info) && info.levels;
        if (!isObject(info) || typeof info.name !== "string" || !info.name.trim() ||
            !validEntries(levels) || !isObject(levels.tn) ||
            !Object.values(levels).every(level => dimensions.every(key => level[key] != null)) ||
            !validEntries(info.data_layer)) {
          throw new Error("Incomplete map configuration");
        }
        // Validate both before sending either, and associate the revision before the map can become ready.
        postMessage({ op: "jsonLoaded", mapName, mapId, name: "mapConfig", json: mapConfig, revision: snapshot.revision });
        postMessage({ op: "jsonLoaded", mapName, mapId, name: "mapData", json: mapData });
      } catch (error) {
        if (debug) console.warn("Failed to load descriptor snapshot", error);
        postMessage({ op: "jsonLoadFailed", name: "GetDescriptors", mapName, mapId });
      }
      return true;
    }
    wS += loadDescriptorSnapshot.toString();

    // If the map was specified by name, send the code to find the
    // map's id by name.  Otherwise just get the map's config
    // and data.
    function getMapId(mapName) {
      const url = nameLookupURL + mapName;
      fetch(url).then((res) => {
        if (res.status === 200) {
          res.json().then((mapinfo) => {
            mapId = mapinfo.data.id;
            getConfigAndData(mapId, mapName);
          });
        } else {
          postMessage({ op: "jsonLoadFailed", name: "GetMapByName", mapName });
        }
      });
    }
    if (fileSrc == MMGR.API_SOURCE) {
      wS += getMapId.toString();
    }

    wS += `onmessage = ${handleMessage.name};`;
    if (debugWorker)
      wS += `console.log ({ m:'TileLoader loaded', t: performance.now() });`;

    // Create blob and start worker.
    const blob = new Blob([wS], { type: "application/javascript" });
    if (debugWorker) console.log({ m: "WebLoader.createWorker", blob, wS });
    this.worker = new Worker(URL.createObjectURL(blob));
    // It is possible for the web worker to post a reply to the main thread
    // before the message handler is defined.  Stash any such messages away
    // and play them back once it has been.
    {
      const thisLoader = this;
      const pendingMessages = [];

      // Create a temporary message handler that will buffer messages until the
      // application can set the actual message handler (via setMessageHandler).
      thisLoader.worker.onmessage = function (e) {
        if (debugWorker) {
          console.log ('Saving pending message', { data: e.data });
        }
        if (e.data.op === "jsonLoaded" && e.data.name == "mapConfig") {
          if (debugWorker) {
            console.log ('Peeking at mapConfig', { data: e.data });
          }
          // Currently need this to create the first HeatMap, which will
          // initialize the broader environment, which will then initiate
          // creation of the full message handler.  Not ideal.
          thisLoader.getHeatMap (e.data);
        }
        pendingMessages.push(e);
      };

      // Define an instance method for setting the message handler. The instance
      // method has access to pendingMessages, which is not otherwise accessible.
      //
      // When the specified messageHandler is set, it is first called with each of
      // the messages in pendingMessages, so that all messages are processed in
      // order of receipt.
      thisLoader.setMessageHandler = function (mh) {
        // Run asychronously so that the heatmap can be defined before processing messages.
        setTimeout(function () {
          while (pendingMessages.length > 0) {
            mh(pendingMessages.shift());
          }
          thisLoader.worker.onmessage = mh;
        }, 0);
      };
    }

    // Called locally.
    function getLoaderBaseURL() {
        // Because a tile worker thread doesn't share our origin, we have to pass it
        // an absolute URL, and to substitute in the srcInfo.options.api variable, we want to
        // build the URL using the same logic as a browser for relative vs. absolute
        // paths.
      let URL = document.location.origin;
      const api = srcInfo.options.repository;
      if (api.substring(0,4) == "http") {
        if (!UTIL.isValidURL(api)) {
          throw `badly formed URL ${api}`;
        }
        URL = api;
      } else {
        if (api[0] !== "/") {
          // Convert a path relative to the document location to an absolute path
          // on the same server.
          URL +=
            "/" +
            window.location.pathname.substring(
              1,
              window.location.pathname.lastIndexOf("/")+1,
            );
        }
        URL += api;
      }
      // Ensure URL is terminated by a slash.
      if (URL[URL.length-1] != "/") {
        URL += "/";
      }
      return URL;
    }
    this.connectMessageHandler();
  };

  WebLoader.prototype.openMapsById = function (ids) {
    for (const mapId of ids) {
      this.worker.postMessage({ op: "loadMapById", mapId });
    }
  };
  WebLoader.prototype.openMapsByName = function (names) {
    for (const mapName of names) {
      this.worker.postMessage({ op: "loadMapByName", mapName });
    }
  };

  const serverBaseline = new WeakMap();
  function isDescriptorRevision(value) {
    return typeof value === "string" && value.length === 64 && /^[a-f0-9]{64}$/.test(value);
  }
  WebLoader.prototype.getHeatMap = function getHeatMap (msgData) {
    let map;
    if (this.heatMapCache.has(msgData.mapId)) {
      map = this.heatMapCache.get(msgData.mapId);
    } else {
      map = new HEAT.HeatMap(
        msgData.mapName,  // Speculative.
        this.updateCallbacks,
        this.getTileLoaderGetter(msgData.mapId),
        () => {
          // Compatibility upgrades happen before readiness; they do not count
          // as user data edits for purposes of a config-only original save.
          if (this.fileSrc === MMGR.API_SOURCE && isDescriptorRevision(msgData.revision)) {
            serverBaseline.set(map, { revision: msgData.revision, mapData: JSON.stringify(map.mapData) });
          }
          this.noteInitialized();
        },
      );
      // Save loadSpec details in case we can and want to save it later.
      map.loadSpec = { mapId: msgData.mapId, mapName: msgData.mapName };
      this.heatMapCache.set(msgData.mapId, map);
    }
    if (msgData.op == "jsonLoaded" && msgData.name == "mapConfig") {
      map.mapName = msgData.json.data_configuration.map_information.name;
    }
    return map;
  };

  // Returns a function that
  // - takes a HeatMap as a parameter, and
  // - returns a function that will load a tile
  //   for that HeatMap.
  //
  // In this case, the mapId is not known to the
  // HeatMap, so we have an extra level of
  // encapsulation and the HeatMap parameter is
  // not used.
  //
  WebLoader.prototype.getTileLoaderGetter = function getTileLoaderGetter (mapId) {
    const worker = this.worker;
    return function getTileLoader (heatMap) {
      return function loadTile (job) {
        if (debugWorker) {
          console.log ("loadTile " + mapId, { job });
        }
        // Inject the mapId into the job.
        job.mapId = mapId;
        worker.postMessage({ op: "loadTile", job });
      };
    };
  };

  WebLoader.prototype.noteInitialized = function () {
    this.mapsInitialized++;
    if (debugWorker) {
      console.log (`WebLoader: ${this.mapsInitialized}/${this.mapCount} maps initialized`);
    }
    if (this.mapsInitialized == this.mapCount) {
      this.ngChmsLoaded.call(null, [...this.heatMapCache.values()]);
    }
  };

  // Handle replies from tileio worker.
  WebLoader.prototype.connectMessageHandler = function connectMessageHandler() {
    if (debugWorker) console.log("Connecting worker message handler");
    const theLoader= this;
    this.setMessageHandler(function (e) {
      if (ngchmLoader !== theLoader) return;
      if (debugWorker) console.log("Received message from WebLoader: " + e.data.op, { data: e.data });
      if (!e.data.mapId) {
        console.warn ('webworker message does not have expected heatmap id');
      }
      if (!e.data.mapName && !["tileLoaded","tileLoadFailed"].includes(e.data.op)) {
        console.warn ('webworker message does not have expected heatmap name');
      }
      const heatMap = theLoader.getHeatMap (e.data);
      if (e.data.op === "tileLoaded") {
        tileArrived(heatMap, e.data.job, e.data.buffer);
      } else if (e.data.op === "tileLoadFailed") {
        tileFailed(heatMap, e.data.job, e.data.status === 404 ? "missing" : "unavailable");
      } else if (e.data.op === "jsonLoaded") {
        heatMap.addJson (e.data.name, e.data.json);
      } else if (e.data.op === "jsonLoadFailed") {
        console.error(
          `Failed to get JSON file ${e.data.name} for ${e.data.mapName} (${heatMap.mapName}) from server`,
        );
        UHM.mapNotFound(heatMap.mapName);
      } else {
        console.error("connectWebLoader: unknown op", { data: e.data });
      }
    });
  };

  // Create
  // Determine whether srcInfo specifies that the NG-CHM(s) will be loaded from the
  // network.
  //
  // If not, the function returns false and no further actions are taken.
  // - Determine
  //
  // Otherwise:
  // - A web worker is created.
  // - Loading of the map(s)' configuration and data is initiated.
  // - The function returns true.
  //
  WebLoader.prototype.loadWebMaps =
  function loadWebMaps (srcInfo, updateCallbacks, mapsReady) {
    if (debugMMGR || debugWorker) {
      console.log ("Loading web maps", { srcInfo });
    }
    let reason = 'Trying to load web maps but ';
    // - Embedded && sourceType == WEB_SOURCE.
    // - Not embedded && either ?map or ?name options specified.
    if (srcInfo.embedded) {
      if (srcInfo.options.sourceType == MMGR.WEB_SOURCE) {
        srcInfo.fileSrc = MMGR.WEB_SOURCE;
        srcInfo.mapIds = srcInfo.spec.split(',');
        srcInfo.mapNames = [];
        ngchmLoader.createWorker(srcInfo, updateCallbacks, mapsReady);
        ngchmLoader.mapCount = srcInfo.mapIds.length;
        ngchmLoader.openMapsById (srcInfo.mapIds);
        return;
      } else {
        reason += `sourceType ${srcInfo.options.sourceType} is not an option for embedded maps.`;
      }
    }
    else if (srcInfo.mapIds.length + srcInfo.mapNames.length > 0) {
      srcInfo.fileSrc = srcInfo.options.sourceType == MMGR.API_SOURCE ? MMGR.API_SOURCE : MMGR.WEB_SOURCE;
      ngchmLoader.mapCount = srcInfo.mapIds.length + srcInfo.mapNames.length;
      ngchmLoader.createWorker(srcInfo, updateCallbacks, mapsReady);
      if (srcInfo.mapIds.length > 0) {
        ngchmLoader.openMapsById (srcInfo.mapIds);
      }
      if (srcInfo.mapNames.length > 0) {
        ngchmLoader.openMapsByName (srcInfo.mapNames);
      }
      return;
    } else {
      reason += `no mapIds or mapNames were specified`;
    }
    UHM.mapLoadError("", reason);
  }

  // Save an NG-CHM loaded from a zip file.
  //
  // heatMap is current heatMap.
  // mapConfig is mapConfig of current map with current state.
  const reportedTileProblems = new WeakMap();

  function tileFailed(heatMap, job, problem) {
    let reported = reportedTileProblems.get(heatMap);
    if (!reported) reportedTileProblems.set(heatMap, reported = new Map());
    if (reported.get(job.tileCacheName) !== problem) {
      reported.set(job.tileCacheName, problem);
      UHM.reportTileProblem(heatMap, job, problem);
    }
    heatMap.tileRequestComplete(job.tileCacheName, null);
  }

  function validTileSize(bytes, level, row, tileRows, rows, cols) {
    const rowBytes = cols * Float32Array.BYTES_PER_ELEMENT;
    const expected = rows * rowBytes;
    if (!Number.isSafeInteger(expected) || rows <= 0 || cols <= 0) return false;
    if (bytes === expected) return true;
    // ImportTileData historically writes one overlapping row in interior
    // horizontal ribbon tiles. It is not part of the viewer's logical grid.
    return level === "rh" && row > 1 && row < tileRows && bytes === expected + rowBytes;
  }

  function tileArrived(heatMap, job, buffer) {
    if (!buffer || !validTileSize(buffer.byteLength, job.level, job.tileRow, job.tileRows, job.rows, job.cols)) {
      tileFailed(heatMap, job, "unavailable");
      return;
    }
    heatMap.tileRequestComplete(job.tileCacheName, new Float32Array(buffer));
    if (reportedTileProblems.get(heatMap)?.delete(job.tileCacheName)) UHM.resolveTileProblem(heatMap, job);
  }

  // On save, check the filename and uncompressed length of each declared
  // physical tile. Undeclared fallback levels have no files of their own.
  async function findTileGaps(configs, entries, signal) {
    const groups = new Map();
    let expected = 0;
    for (const [directory, config] of configs) {
      const { levels, data_layer: layers } = config.data_configuration.map_information;
      for (const layer of Object.keys(layers)) {
        for (const [level, description] of Object.entries(levels)) {
          const { tile_rows: rows, tile_cols: cols } = description;
          if (!Number.isSafeInteger(rows) || rows < 1 || !Number.isSafeInteger(cols) || cols < 1) {
            throw new Error("Invalid tile grid in the map configuration.");
          }
          expected += rows * cols;
          if (!Number.isSafeInteger(expected)) throw new Error("Tile grid is too large to validate.");
          groups.set(`${directory}/${layer}/${level}/`, { level, rows, cols, description, present: new Set() });
        }
      }
    }
    let processed = 0;
    let present = 0;
    const yieldToViewer = () => new Promise(resolve => setTimeout(resolve, 0));
    for (const { filename: name, uncompressedSize, directory } of entries) {
      if (directory) continue;
      if (++processed % 2048 === 0) {
        await yieldToViewer();
        signal?.throwIfAborted();
      }
      const base = name.lastIndexOf("/") + 1;
      const grid = groups.get(name.slice(0, base));
      if (!grid || !name.startsWith(`${grid.level}.`, base)) continue;
      const match = /^([1-9]\d*)\.([1-9]\d*)\.(?:tile|bin)$/.exec(name.slice(base + grid.level.length + 1));
      if (!match) continue;
      const row = Number(match[1]);
      const col = Number(match[2]);
      if (row <= grid.rows && col <= grid.cols) {
        const { rows_per_tile: rowSpan, cols_per_tile: colSpan, total_rows: height, total_cols: width } = grid.description;
        const rows = Math.min(rowSpan, height - (row - 1) * rowSpan);
        const cols = Math.min(colSpan, width - (col - 1) * colSpan);
        if (!validTileSize(uncompressedSize, grid.level, row, grid.rows, rows, cols)) {
          throw new Error(`Unexpected tile length for ${name}.`);
        }
        const index = (row - 1) * grid.cols + col - 1;
        if (!grid.present.has(index)) {
          grid.present.add(index);
          ++present;
        }
      }
    }
    const count = expected - present;
    const examples = [];
    if (count) for (const [directory, grid] of groups) {
      const size = grid.rows * grid.cols;
      if (grid.present.size === size) continue;
      for (let index = 0; index < size && examples.length < 8; ++index) {
        if (++processed % 2048 === 0) {
          await yieldToViewer();
          signal?.throwIfAborted();
        }
        if (!grid.present.has(index)) {
          examples.push(`${directory}${grid.level}.${Math.floor(index / grid.cols) + 1}.${index % grid.cols + 1}`);
        }
      }
      if (examples.length === 8) break;
    }
    return { count, examples };
  }

  function archiveName(heatMap, gaps) {
    return heatMap.mapName + (gaps.count ? "-incomplete.ngchm" : ".ngchm");
  }

  MMGR.zipSaveMapProperties = zipSaveMapProperties;
  async function zipSaveMapProperties(heatMap, mapConf, progressMeter, { signal, confirmIncomplete } = {}) {
    try {
      const entries = Object.values(ngchmLoader.zipFiles);
      // The bundled writer trims names. Do not silently rename entries.
      if (entries.some(entry => entry.filename.trim() !== entry.filename)) {
        throw new Error("This archive has an entry with leading or trailing whitespace in its name.");
      }
      // Use directory names recorded by the loader, not the maps' display names.
      const descriptors = new Map();
      const configs = new Map();
      for (const [directory, map] of ngchmLoader.mapsByDirectory) {
        const config = map === heatMap && mapConf ? mapConf : map.mapConfig;
        configs.set(directory, config);
        descriptors.set(`${directory}/mapConfig.json`, JSON.stringify(config));
        descriptors.set(`${directory}/mapData.json`, JSON.stringify(map.mapData));
      }
      const gaps = await findTileGaps(configs, entries, signal);
      if (gaps.count && !(await confirmIncomplete?.(gaps))) return "cancelled";
      signal?.throwIfAborted();
      const writer = new zip.ZipWriter(new zip.BlobWriter());
      for (const [index, entry] of entries.entries()) {
        signal?.throwIfAborted();
        if (progressMeter && !progressMeter((index + 1) / (entries.length + 1))) return false;
        if (entry.directory) {
          await writer.add(entry.filename, undefined, { directory: true });
        } else {
          const blob = await entry.getData(new zip.BlobWriter(), { checkSignature: true, signal });
          if (blob.size !== entry.uncompressedSize) throw new Error(`Incomplete ZIP entry ${entry.filename}.`);
          const replacement = descriptors.get(entry.filename);
          // Keep the exact original bytes if the loaded descriptor did not change.
          const changed = descriptors.has(entry.filename) &&
            replacement !== JSON.stringify(JSON.parse(await blob.text()));
          await writer.add(entry.filename, changed ? new zip.TextReader(replacement) : new zip.BlobReader(blob), { signal });
        }
      }
      if (progressMeter && !progressMeter(1)) return false;
      const archive = await writer.close();
      signal?.throwIfAborted();
      saveAs(archive, archiveName(heatMap, gaps));
      return gaps.count ? "incomplete" : true;
    } catch (error) {
      if (signal?.aborted) return "cancelled";
      const msgBox = UHM.newMessageBox("error-saving-ngchm");
      msgBox.style.width = "20em";
      UHM.setNewMessageBoxHeader(msgBox, "Failed to save NG-CHM");
      const txtBox = UHM.getNewMessageTextBox(msgBox);
      txtBox.textContent = "The NG-CHM was not saved. " + error;
      UHM.setNewMessageBoxButton(msgBox, "close", {
        type: "text",
        text: "Close",
        tooltip: "Closes this dialog",
        default: true,
      });
      UHM.displayNewMessageBox(msgBox);
      return false;
    }
  }

  MMGR.getOriginalSaveSource = function (map) {
    const source = MMGR.getArchiveSource(map);
    if (!source?.fromServer || map !== MMGR.getHeatMap() || map.isReadOnly() ||
        map.getMapInformation().read_only !== "N" || !serverBaseline.has(map) || MMGR.originalSaveNeedsReload(map)) return null;
    return { ...source, baseURL: loadedBy.baseURL, mapId: map.loadSpec.mapId };
  };

  MMGR.originalSaveNeedsReload = (map) => serverBaseline.get(map)?.stale === true;

  MMGR.webSaveMapProperties = async function (map, source, submitted, signal) {
    const current = MMGR.getOriginalSaveSource(map);
    if (signal.aborted || current?.signal !== source.signal || current?.mapId !== source.mapId ||
        current?.baseURL !== source.baseURL) return false;
    const baseline = serverBaseline.get(map);
    const descriptors = { mapConfig: submitted.mapConfig };
    if (baseline.mapData !== submitted.mapData) descriptors.mapData = submitted.mapData;
    return writeServerDescriptors(source, baseline, descriptors);
  };

  async function writeServerDescriptors(source, baseline, descriptors) {
    // UI cancellation is only meaningful before submission. Bound the HTTP request
    // independently, through acknowledgement body consumption.
    const transport = new AbortController();
    const deadline = setTimeout(() => transport.abort(), 30000);
    try {
      const response = await fetch(source.baseURL + "SaveMapDescriptors?map=" + encodeURIComponent(source.mapId), {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...descriptors, revision: baseline.revision }), signal: transport.signal,
      });
      if (response.status === 409) {
        baseline.stale = true;
        return "conflict";
      }
      if (response.status !== 200) return false;
      const revision = response.headers.get("X-NGCHM-Revision");
      if (!isDescriptorRevision(revision) || (await response.text()) !== "true") return false;
      // Only an exact acknowledgement advances the baseline. An unacknowledged
      // write may have succeeded; in that case the old revision cannot overwrite it.
      baseline.revision = revision;
      if (descriptors.mapData !== undefined) baseline.mapData = descriptors.mapData;
      return true;
    } catch (error) {
      if (transport.signal.aborted) return "timeout";
      console.error("Failed to save original NG-CHM", error);
      return false;
    } finally {
      clearTimeout(deadline);
    }
  }

  // Startup compatibility saves only config; they never capture or acknowledge UI/plugin state.
  MMGR.autoSaveWebMapConfig = async function (map) {
    try {
      const source = MMGR.getOriginalSaveSource(map);
      if (!source) return false;
      const baseline = serverBaseline.get(map);
      if (baseline.mapData !== JSON.stringify(map.mapData)) return false;
      return await writeServerDescriptors(source, baseline, { mapConfig: JSON.stringify(map.getMapConfig()) });
    } catch (error) {
      console.error("Failed to save map properties on the server", error);
      return false;
    }
  };

  MMGR.zipMapProperties = zipMapProperties;
  async function zipMapProperties(heatMap, mapConfig, { signal, confirmIncomplete } = {}) {
    try {
      const mapId = heatMap.loadSpec.mapId;
      const url = MMGR.getApi() + "ZippedMap?map=" + encodeURIComponent(mapId);
      // Send serialized descriptors so the server does not reinterpret numeric values.
      const expected = { mapConfig: JSON.stringify(mapConfig), mapData: JSON.stringify(heatMap.mapData) };
      const inventory = await fetch(`${url}&inventory=tiles`, { signal, cache: "no-store" });
      if (!inventory.ok || !inventory.headers.get("Content-Type")?.startsWith("application/json")) return false;
      const files = await inventory.json();
      if (!Array.isArray(files)) return false;
      const inventorySizes = new Map();
      for (const entry of files) {
        if (!entry || typeof entry.filename !== "string" || !isTileFilename(entry.filename, mapId) ||
            !Number.isSafeInteger(entry.uncompressedSize) || entry.uncompressedSize < 0 || inventorySizes.has(entry.filename)) {
          return false;
        }
        inventorySizes.set(entry.filename, entry.uncompressedSize);
      }
      const configs = new Map([[mapId, JSON.parse(expected.mapConfig)]]);
      const gaps = await findTileGaps(configs, files, signal);
      if (gaps.count && !(await confirmIncomplete?.(gaps))) return "cancelled";
      signal?.throwIfAborted();
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(expected),
        signal,
      });
      // The old servlet can return HTTP 200 for a config-only or incomplete ZIP.
      if (!response.ok || response.headers.get("Content-Type") !== "application/vnd.ngchm+zip") return false;
      const archive = await response.blob();
      const reader = new zip.ZipReader(new zip.BlobReader(archive));
      try {
        const entries = await reader.getEntries();
        for (const entry of entries) {
          if (!entry.directory && isTileFilename(entry.filename, mapId)) {
            // A valid ZIP entry can still be shorter than the preflight file.
            if (inventorySizes.get(entry.filename) !== entry.uncompressedSize || !inventorySizes.delete(entry.filename)) {
              return false;
            }
          }
        }
        if (inventorySizes.size) return false;
        for (const [name, value] of Object.entries(expected)) {
          const matches = entries.filter(entry => !entry.directory && entry.filename === `${mapId}/${name}.json`);
          if (matches.length !== 1 || await matches[0].getData(new zip.TextWriter(), { checkSignature: true }) !== value) return false;
        }
      } finally {
        await reader.close();
      }
      signal?.throwIfAborted();
      saveAs(archive, archiveName(heatMap, gaps));
      return gaps.count ? "incomplete" : true;
    } catch (error) {
      if (signal?.aborted) return "cancelled";
      console.error("Failed to download a complete NG-CHM archive", error);
      return false;
    }
  }

  function isTileFilename(name, mapId) {
    return name.startsWith(`${mapId}/`) && /^[^/]+\/[^/]+\/[^/]+\.(?:tile|bin)$/.test(name.slice(mapId.length + 1));
  }

  // CLASS ZipFileLoader.
  //
  function ZipFileLoader() {
    this.fileSrc = MMGR.ZIP_SOURCE;
    this.mapNames = [];
    this.mapsByDirectory = new Map();
    this.zipFiles = Object.create(null);
  }

  // Load the NG-CHMs contained in an open zip file.
  //
  // - Adds an entry for each file in the zip file to zipFiles.
  // - Determines all the top-level directories in zipFiles.
  // - Determines which directories contain an NG-CHM.
  // - Initiates loading of those NG-CHMs.
  // - Returns.
  //
  // - Later, when all the maps have been initialized, an array
  //   containing the loaded maps is passed to ngChmsLoaded().
  //
  ZipFileLoader.prototype.readZipFile = async function readZipFile (chmFile, updateCallbacks, ngChmsLoaded) {
    if (chmFile.size === 0) {
      UHM.mapLoadError(chmFile.name, "File is empty (zero bytes)");
      return;
    }
    const reader = new zip.ZipReader(new zip.BlobReader(chmFile));
    const loader = this;
    // get all entries from the zip
    return reader
      .getEntries()
      .then(function (entries) {
        //Inspect the first entry path to grab the true heatMapName.
        //The user may have renamed the zip file OR it was downloaded
        //as a second+ generation of a file by the same name (e.g. with a " (1)"
        //in the name).
        if (entries.length == 0) {
          throw "Empty zip file";
        }
        const dirs = [];
        for (let i = 0; i < entries.length; i++) {
          // Save entry to zipFiles.
          const entryName = entries[i].filename;
          loader.zipFiles[entryName] = entries[i];
          // Collect all top-level directory names.
          const slashIdx = entryName.indexOf("/");
          if (slashIdx > 0) {
            const dirName = entryName.substring(0,slashIdx);
            if (!dirs.includes(dirName)) {
              dirs.push (dirName);
            }
          }
        }
        // Determine which directories contain an NGCHM.
        for (const dir of dirs) {
          const mapConfigName = dir + "/mapConfig.json";
          if (mapConfigName in loader.zipFiles) {
            loader.mapNames.push (dir);
          }
        }
        // If none do, it's not an ngchm file.
        if (loader.mapNames.length == 0) {
          throw "File format not recognized";
        }
        // Create the heatmaps.
        loader.createHeatMaps(updateCallbacks, ngChmsLoaded);
      })
      .catch(function (error) {
        console.error ("Error opening zip file: " + error);
        UHM.mapLoadError(chmFile.name, error);
      });
  };

  // Create the heat maps that were found in the zip file.
  // - Keeps track of the created maps and how many have been
  //   initialized.
  // - When all maps have been initialized, passes the array of
  //   maps to ngChmsLoaded.
  ZipFileLoader.prototype.createHeatMaps =
    function createHeatMaps(updateCallbacks, ngChmsLoaded) {
      // zipFile might contain multiple maps.
      const numMaps = this.mapNames.length;
      const maps = [];
      let numInitialized = 0;
      // Maps will initialize asynchronously.
      for (const directory of this.mapNames) {
        const map = new HEAT.HeatMap(
          directory,
          updateCallbacks,
          this.getTileLoaderGetter(directory),
          noteInitialized
        );
        this.mapsByDirectory.set(directory, map);
        maps.push(map);
      }
      // Helper function.
      function noteInitialized () {
        numInitialized++;
        if (numInitialized == numMaps) {
          // All maps initialized.
          ngChmsLoaded(maps);
        }
      }
    };

  // Initiates loading of the heatMap's configuration files from the zip file.
  ZipFileLoader.prototype.loadConfigFiles = function loadNgChmFromZip(heatMap, directory) {
    const mapConfigName = directory + "/mapConfig.json";
    const mapDataName = directory + "/mapData.json";
    if (mapConfigName in this.zipFiles && mapDataName in this.zipFiles) {
      setTimeout(() => { this.zipFetchJson(heatMap, directory, "mapConfig"); });
      setTimeout(() => { this.zipFetchJson(heatMap, directory, "mapData"); });
    } else {
      UHM.mapLoadError(heatMap.mapName, "Missing NG-CHM content");
    }
  };

  // Fetch a json file "${name}.json" for ${heatMap} from the zip file
  // and add it to the heatmap.
  ZipFileLoader.prototype.zipFetchJson = function zipFetchJson(heatMap, directory, name) {
    const entry = this.zipFiles[`${directory}/${name}.json`];
    entry.getData(new zip.TextWriter(), {}).then((text) => {
      heatMap.addJson (name, JSON.parse(text));
    });
  };

  // Returns a function that
  // - takes a HeatMap as a parameter.
  // - initiates loading of the HeatMap's configuration files.
  // - returns a function for loading tiles for that HeatMap
  //   from the zip file.
  //
  ZipFileLoader.prototype.getTileLoaderGetter = function getTileLoaderGetter(directory) {
    const loader = this;
    return function getTileLoader (heatMap) {
      loader.loadConfigFiles(heatMap, directory);
      return function loadTile (job) {
        loader.fetchTile (heatMap, directory, job);
      };
    };
  };

  // Read the tile specified by job from the HeatMap's zip file.
  //
  // Calls heatMap.tileRequestComplete when done.
  //
  ZipFileLoader.prototype.fetchTile = function zipFetchTile(heatMap, directory, job) {
    const debug = false;
    const complete = (data, problem) => {
      if (ngchmLoader !== this) return;
      if (data) tileArrived(heatMap, job, data);
      else tileFailed(heatMap, job, problem);
    };
    const baseName =
      directory + "/" + job.layer + "/" + job.level + "/" + job.tileName;
    let entry = this.zipFiles[baseName + ".tile"];
    if (!entry || entry.directory) {
      // Tiles in ancient NG-CHMs had a .bin extension.
      entry = this.zipFiles[baseName + ".bin"];
    }
    if (!entry || entry.directory) {
      complete(null, "missing");
    } else {
      setTimeout(async function getEntryData() {
        let buffer;
        try {
          const blob = await entry.getData(new zip.BlobWriter(), { checkSignature: true });
          buffer = await blob.arrayBuffer();
        } catch (error) {
          console.error("Error getting zip tile data", error);
          complete(null, "unavailable");
          return;
        }
        if (debug) console.log("Got data for tile " + job.tileCacheName);
        complete(buffer);
      }, 1);
    }
  };

  // Matrix Manager block.
  {
    var allHeatMaps = [];
    var heatMap = null;

    // Return the current heat map.
    MMGR.getHeatMap = function getHeatMap() {
      return heatMap;
    };

    MMGR.getHeatMapByName = function getHeatMapByName(name) {
      for (const map of allHeatMaps) {
        if (map.getMapInformation().name == name) {
          return map;
        }
      }
      return null;
    };

    // Return all heat maps.
    MMGR.getAllHeatMaps = function getAllHeatMaps() {
      return allHeatMaps;
    };

    // Return true iff any heatmap has unsaved changes.
    MMGR.hasUnsavedChanges = function () {
      for (const heatmap of allHeatMaps) {
        if (heatmap.getUnAppliedChanges()) {
          return true;
        }
      }
      return false;
    };

    // Return true iff any read-only heatmap has unsaved changes.
    MMGR.hasReadOnlyChanges = function () {
      for (const heatmap of allHeatMaps) {
        if (heatMap.isReadOnly() && heatmap.getUnAppliedChanges()) {
          return true;
        }
      }
      return false;
    };

    // Clear unsaved changes flag on all heat maps.
    MMGR.clearUnsavedChanges = function () {
      for (const heatmap of allHeatMaps) {
        heatmap.setUnAppliedChanges(false);
      }
    };

    // Return true if any heatmap was updated on load.
    MMGR.mapUpdatedOnLoad = function () {
      for (const heatmap of allHeatMaps) {
        if (heatmap.mapUpdatedOnLoad) {
          return true;
        }
      }
      return false;
    };

    // Initiates loading NG-CHM(s) from either a web or api source.
    // - srcInfo specifies source details.
    //
    // - When all maps have completed loading, ngChmsLoaded() is called.
    //
    MMGR.loadWebMaps = function loadWebMaps (srcInfo, updateCallbacks, ngChmsLoaded) {
      UHM.resetTileNotices?.();
      const loader = replaceLoader(new WebLoader());
      loader.loadWebMaps (srcInfo, updateCallbacks, saveMaps(loader, ngChmsLoaded));
    };

    // Initiates loading NG-CHM(s) from an open zip file.
    // - mapFile is an open zip file.
    //
    // - When all maps have completed loading, ngChmsLoaded() is called.
    //
    MMGR.loadZipMaps = function loadZipMaps (mapFile, updateCallbacks, ngChmsLoaded) {
      UHM.resetTileNotices?.();
      const loader = replaceLoader(new ZipFileLoader());
      loader.readZipFile (mapFile, updateCallbacks, saveMaps(loader, ngChmsLoaded));
    };

    // Helper function.
    // Create an onMapsLoaded function that can be passed to
    // createWebWorker/loadZipMaps that:
    // - saves the loaded maps to allHeatMaps.
    // - picks the initial heatMap.
    // - calls the callback function to indicate that all maps have loaded.
    function saveMaps (loader, callback) {
      return function onMapsLoaded (maps) {
        if (loader !== ngchmLoader) return;
        loadedBy = loader;
        allHeatMaps = maps;
        heatMap = allHeatMaps[0];
        callback();
      };
    }

  }
})();
