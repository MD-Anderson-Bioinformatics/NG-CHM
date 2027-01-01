// Maintain a database of current plugin instances.
(function () {
  "use strict";
  NgChm.markFile();

  const PIM = NgChm.createNS("NgChm.PIM");
  const UTIL = NgChm.importNS("NgChm.UTIL");
  const UHM = NgChm.importNS("NgChm.UHM");
  const MAPREP = NgChm.importNS("NgChm.MAPREP");
  const MMGR = NgChm.importNS("NgChm.MMGR");
  const PANE = NgChm.importNS("NgChm.Pane");
  const SRCHSTATE = NgChm.importNS("NgChm.SRCHSTATE");

  // Every plugin instance is identified by a unique nonce.
  // The following object maps nonces to plugin instances.
  const instances = {};
  let activeSaveRequest;
  let lastSaveRequest = 0;

  // Class for a plugin instance.
  class PluginInstance {
    constructor({
      kind,
      nonce,
      source,
      plugin,
      params,
      iframe,
      config,
      dataFromPlugin,
    } = {}) {
      if (kind === undefined) kind = "panel-plugin";
      if (
        ["panel-plugin", "linkout-plugin", "hamburger-plugin"].indexOf(kind) ===
        -1
      ) {
        alert("Unknown plugin kind");
      }
      Object.assign(this, {
        kind,
        nonce,
        source,
        plugin,
        params,
        iframe,
        config,
        dataFromPlugin,
      });
    }
  }

  PIM.getPluginInstance = function getPluginInstance(nonce) {
    return instances[nonce];
  };

  PIM.getPluginInstances = function getPluginInstances() {
    return instances;
  };

  PIM.removePluginInstance = function removePluginInstance(loc, elements) {
    const nonceToRemove =
      elements[0].getElementsByTagName("IFRAME")[0].dataset.nonce;
    delete instances[nonceToRemove];
    activeSaveRequest?.remove(nonceToRemove);
  };

  PIM.getPluginInstanceByName = function getPluginInstanceByName(name) {
    let p = 0;
    const k = Object.keys(instances);
    while (p < k.length && instances[k[p]].plugin.name !== name) p++;
    return p === k.length ? null : instances[k[p]];
  };

  // Set the parameters for a panel plugin instance.
  // Element is a DOM element within the panel plugin.
  // Options contains the parameters to set.
  // Also sets the panel's title bar.
  PIM.setPanePluginOptions = function (element, options, initializePlugin) {
    const loc = PANE.findPaneLocation(element);
    const iframe = loc.pane.getElementsByTagName("IFRAME")[0];
    const nonce = iframe.dataset.nonce;
    instances[nonce].params = options;
    loc.paneTitle.innerText =
      instances[nonce].plugin.name + ". " + options.plotTitle;
    initializePlugin(nonce, options);
  };

  // Preserve the old export for custom integrations.
  PIM.getNewNonce = UTIL.getNewNonce;

  // Create a new instance of the specified plugin and return the
  // iframe associated with the new instance.  The caller is
  // responsible for inserting the iframe into the correct place
  // in the DOM.
  PIM.createPluginInstance = function createPluginInstance(kind, plugin) {
    const nonce = UTIL.getNewNonce();
    const isBlob = /^blob:/.test(plugin.src);
    const url = isBlob
      ? plugin.src
      : plugin.src +
        (plugin.src.indexOf("?") == -1 ? "?" : "&") +
        "nonce=" +
        nonce;

    const iframe = document.createElement("IFRAME");
    iframe.dataset.nonce = nonce;
    instances[nonce] = new PluginInstance({
      kind,
      nonce,
      plugin,
      params: {},
      iframe,
      config: plugin.config,
    });

    iframe.setAttribute("title", plugin.name);
    if (isBlob) {
      iframe.onload = function () {
        PIM.sendMessageToPlugin({ nonce, op: "nonce" });
      };
    }
    iframe.setAttribute("src", url);

    return iframe;
  };

  // Send a Vanodi message to the plugin instance identified by msg.nonce.
  PIM.sendMessageToPlugin = function sendMessageToPlugin(msg) {
    const src =
      instances[msg.nonce].source || instances[msg.nonce].iframe.contentWindow;
    if (src !== null) {
      src.postMessage({ vanodi: msg }, "*");
    } else {
      console.warn("Plugin with nonce " + msg.nonce + " does not exist");
    }
  };

  function paneIdFor(instance) {
    return instance.kind === "panel-plugin" && instance.iframe.isConnected
      ? instance.iframe.parentElement?.parentElement?.id : undefined;
  }

  // Confirmed replies stay separate from the live config until the user proceeds.
  PIM.collectPluginData = function (heatMap, signal, sourceLifetime, { keepOpenAfterTimeout = false, onChange } = {}) {
    const requestId = String(++lastSaveRequest);
    const participants = new Map();
    const liveUpdates = new Map();
    for (const instance of Object.values(instances)) {
      const paneId = paneIdFor(instance);
      if (paneId) participants.set(instance.nonce, { instance, paneId });
    }
    let resolveReady;
    const ready = new Promise(resolve => { resolveReady = resolve; });
    let timer;
    let accepting = true;
    let applied = false;
    function finish() {
      if (!accepting) return;
      accepting = false;
      clearTimeout(timer);
      resolveReady();
    }
    function isCurrent({ instance, paneId }) {
      return instances[instance.nonce] === instance && paneIdFor(instance) === paneId;
    }
    function finishIfComplete() {
      if (![...participants.values()].some(entry => isCurrent(entry) && !entry.reply)) finish();
    }
    function close() {
      finish();
      if (activeSaveRequest === request) activeSaveRequest = undefined;
      signal.removeEventListener("abort", close);
      // Untagged data is never part of the confirmed snapshot or fallback copy.
      // Still retain live updates, using a later version than the export's snapshot.
      if (!sourceLifetime.aborted && MMGR.getHeatMap() === heatMap) {
        for (const entry of liveUpdates.values()) {
          if (!isCurrent(entry)) continue;
          if (applied && entry.supersededBy) {
            // Keep the confirmed state as fallback. A distinct earlier message has no
            // capture timestamp, so do not acknowledge that the live state is clean.
            if (JSON.stringify(entry.data) !== JSON.stringify(entry.supersededBy.data)) {
              heatMap.setUnAppliedChanges(true);
            }
          } else {
            storePluginData(heatMap, entry.instance, entry.paneId, entry.data);
          }
        }
      }
      liveUpdates.clear();
    }
    const request = {
      ready,
      close,
      remove(nonce) {
        participants.delete(nonce);
        liveUpdates.delete(nonce);
        finishIfComplete();
        onChange?.();
      },
      rememberLiveUpdate(instance, paneId, data) {
        liveUpdates.set(instance.nonce, { instance, paneId, data });
      },
      receive(instance, msg) {
        const entry = participants.get(instance.nonce);
        if (!accepting || MMGR.getHeatMap() !== heatMap || msg.requestId !== requestId ||
            !entry || !isCurrent(entry) || entry.reply) return;
        const reply = snapshotPluginData(msg.pluginData);
        if (!reply) return;
        entry.reply = reply;
        const earlierUpdate = liveUpdates.get(instance.nonce);
        if (earlierUpdate) earlierUpdate.supersededBy = reply;
        finishIfComplete();
        onChange?.();
      },
      missingPlugins() {
        return [...participants.values()].filter(entry => isCurrent(entry) && !entry.reply)
          .map(entry => entry.instance);
      },
      hasUncollectedPlugins() {
        return Object.values(instances).some(instance => {
          const paneId = paneIdFor(instance);
          const entry = participants.get(instance.nonce);
          return !!paneId && (!entry?.reply || !isCurrent(entry));
        });
      },
      apply() {
        for (const entry of participants.values()) {
          if (entry.reply && isCurrent(entry)) {
            storePluginData(heatMap, entry.instance, entry.paneId, entry.reply.data);
          }
        }
        applied = true;
      },
    };
    activeSaveRequest?.close();
    if (signal.aborted) {
      finish();
      return request;
    }
    activeSaveRequest = request;
    signal.addEventListener("abort", close, { once: true });
    if (participants.size) {
      timer = setTimeout(keepOpenAfterTimeout ? resolveReady : finish, 3000);
      for (const nonce of participants.keys()) {
        PIM.sendMessageToPlugin({ nonce, op: "requestForPluginData", requestId });
      }
    } else {
      finish();
    }
    return request;
  };

  function snapshotPluginData(data) {
    try {
      const json = JSON.stringify(data, function (key, value) {
        const input = this[key];
        if (input === null || ["string", "boolean"].includes(typeof input) || Number.isFinite(input) ||
            Array.isArray(input) || Object.prototype.toString.call(input) === "[object Object]") return value;
        throw new TypeError("Plugin state must be JSON data");
      });
      return { data: JSON.parse(json) };
    } catch (_) {
      return null;
    }
  }

  function storePluginData(heatMap, instance, paneId, data) {
    heatMap.saveDataFromPluginToMapConfig(paneId, data);
    instance.dataFromPlugin = data;
  }

  PIM.receivePluginData = function (instance, msg, source) {
    const paneId = paneIdFor(instance);
    if (!paneId || !source || source !== (instance.source || instance.iframe.contentWindow)) return;
    if (Object.prototype.hasOwnProperty.call(msg, "requestId")) {
      activeSaveRequest?.receive(instance, msg);
    } else {
      // Legacy live updates can still be retained, but never satisfy a save request.
      const reply = snapshotPluginData(msg.pluginData);
      if (!reply) return;
      if (activeSaveRequest) {
        activeSaveRequest.rememberLiveUpdate(instance, paneId, reply.data);
        return;
      }
      const heatMap = MMGR.getHeatMap();
      if (MMGR.getArchiveSource(heatMap)) storePluginData(heatMap, instance, paneId, reply.data);
    }
  };

  /* Request data generated by plugin and required to recreate state of plugin
       (e.g. the zoom level on a scatter plot)
    */
  PIM.requestDataFromPlugins = function requestDataFromPlugins() {
    let pluginInstances = PIM.getPluginInstances();
    for (const nonce of Object.keys(pluginInstances)) {
      PIM.sendMessageToPlugin({ nonce, op: "requestForPluginData" });
    }
  };

  /* Check if all plugins have reported their data
   */
  PIM.havePluginData = function havePluginData() {
    let pluginInstances = PIM.getPluginInstances();
    let havePluginDataList = [];
    Object.keys(pluginInstances).forEach((pi) => {
      if (typeof pluginInstances[pi]["dataFromPlugin"] != "undefined") {
        havePluginDataList.push(pluginInstances[pi]["nonce"]);
      }
    });
    if (
      JSON.stringify(havePluginDataList.sort()) ===
      JSON.stringify(Object.keys(pluginInstances).sort())
    ) {
      return true;
    } else {
      return false;
    }
  };

  /* Display warning message if some plugins did not provide their data
   */
  PIM.warnAboutMissingPluginData = function warnAboutMissingPluginData() {
    if (PIM.havePluginData()) {
      return false; // have all plugins' data...no need for warning message
    }
    let warningText =
      "Unable to save some data elements from the following plugins: <br>";
    let pluginInstances = PIM.getPluginInstances();
    Object.keys(pluginInstances).forEach((pi) => {
      if (typeof pluginInstances[pi]["dataFromPlugin"] == "undefined") {
        warningText +=
          "<br>&nbsp;&nbsp;" + pluginInstances[pi]["plugin"]["name"];
      }
    });
    let dialog = document.getElementById("msgBox");
    UHM.initMessageBox();
    UHM.setMessageBoxHeader("Warning: Unable to save some plugin data");
    UHM.setMessageBoxText(warningText);
    UHM.setMessageBoxButton("ok", { type: "text", text: "OK" }, "OK Button");
    UHM.displayMessageBox();
  };

  // Send a Vanodi message to all plugin instances except the one identified by srcNonce.
  PIM.sendMessageToAllOtherPlugins = function sendMessageToAllOtherPlugins(
    srcNonce,
    msg,
  ) {
    const iframes = document.getElementsByTagName("iframe");
    for (let i = 0; i < iframes.length; i++) {
      const nonce = iframes[i].dataset.nonce;
      if (nonce && nonce !== srcNonce) {
        PIM.sendMessageToPlugin(Object.assign({}, msg, { nonce }));
      }
    }
  };

  // Send message to all plugins regarding selected labels.
  //
  // @function postSelectionToLinkouts
  // @param {String} axis 'Column' (if column label clicked) or 'Row' (if row label clicked)
  // @parram {String} clickType Denotes type of click. Choices: 'standardClick' & 'ctrlClick'
  // @param {int} lastClickIndex Index of last-clicked label. Can be '0' (e.g. if clicked dendogram).
  // @param {String} srcNonce nonce for plugin
  // TODO: make this work with specific registered linkouts
  PIM.postSelectionToPlugins = function (
    axis,
    clickType,
    lastClickIndex,
    srcNonce,
  ) {
    const allLabels = MMGR.getHeatMap().getAxisLabels(axis).labels;
    const searchAxis = MAPREP.isRow(axis) ? "Row" : "Column";
    const searchItems = SRCHSTATE.getAxisSearchResults(searchAxis);
    const pointLabelNames = [];
    for (let i = 0; i < searchItems.length; i++) {
      let pointId = allLabels[searchItems[i] - 1];
      if (pointId) {
        pointId =
          pointId.indexOf("|") !== -1
            ? pointId.substring(0, pointId.indexOf("|"))
            : pointId;
        pointLabelNames.push(pointId);
      } else {
        console.error("pointId is null");
      }
    }
    const lastClickText = lastClickIndex > 0 ? allLabels[lastClickIndex] : "";
    PIM.sendMessageToAllOtherPlugins(srcNonce, {
      op: "makeHiLite",
      data: { axis, pointIds: pointLabelNames, clickType, lastClickText },
    });
  };
})();
