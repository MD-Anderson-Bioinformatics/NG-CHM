import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createContext, Script } from 'node:vm';

const web = new URL('../../NGCHM/WebContent/', import.meta.url);
const commandScripts = new Set([
  'NgChm.js',
  'Config.js',
  'NGCHM_Util.js',
  'CommandParser.js',
  'CompatibilityManager.js',
  'ExecCommand.js',
  'CommandMetadata.js',
  'WebMCP.js',
  'ColorPalettes.js',
  'PluginInstanceManager.js',
  'Linkout.js',
  'CommandMode.js',
  'HeatMapRep.js',
  'ColorMapManager.js',
  'HeatMapClass.js',
  'SearchState.js',
  'UI-Manager.js',
  'HeatMapCommands.js',
  'CovariateCommands.js',
  'SearchCommands.js',
  'lib/lexer/lexer-master/lexer.js',
]);

// Use the viewer's script order without starting rendering or loading plugins.
const scripts = Array.from(
  readFileSync(new URL('chm.html', web), 'utf8').matchAll(/<script\s+src="javascript\/([^"\s]+)"/g),
  ([, name]) => name,
).filter((name) => commandScripts.has(name)).map((name) => {
  const url = new URL(`javascript/${name}`, web);
  return [name, new Script(readFileSync(url, 'utf8'), { filename: fileURLToPath(url) })];
});

export function loadCommands(globals = {}) {
  const elements = new Map();
  const messages = { logs: [], errors: [] };
  const rawErrors = [];
  const buttons = new Map();

  // Only the DOM operations used by UTIL startup and CommandMode are needed.
  class Element {
    children = [];
    classList = new Set();
    style = {};
    dataset = {};
    value = '';

    setAttribute(name, value) {
      if (name === 'id') elements.set(value, this);
      this[name] = value;
    }
    appendChild(child) {
      this.children.push(child);
    }
    removeChild(child) {
      this.children.splice(this.children.indexOf(child), 1);
    }
    addEventListener() {}
    focus() {}
    set innerText(text) {
      this.children = [];
      this.text = text;
    }
    get innerText() {
      return this.text;
    }
  }

  for (const id of [
    'srchCovSelectBox', 'introButton', 'barMenu_btn', 'mapLinks_btn', 'allLinks_btn',
    'linkBoxFootCloseButton', 'aboutButton', 'menuSave', 'menuFileOpen', 'colorMenu_btn', 'menuGear', 'mapName',
  ]) {
    elements.set(id, new Element());
  }
  const context = createContext({
    Element,
    HTMLElement: Element,
    document: {
      body: new Element(),
      modelContext: globals.modelContext,
      createElement: () => new Element(),
      getElementById: (id) => elements.get(id) ?? null,
    },
    location: { search: '' },
    navigator: { userAgent: 'Chrome' },
    structuredClone,
    URLSearchParams,
    addEventListener() {},
    removeEventListener() {},
    console: {
      log: (...args) => messages.logs.push(args.join(' ')),
      warn: (...args) => messages.logs.push(args.join(' ')),
      error: (...args) => { rawErrors.push(args); messages.errors.push(args.join(' ')); },
    },
    ...globals,
  });
  context.window = context;
  context.top = globals.top ?? context;

  function fixtureMap(name, rowLabels, columnLabels) {
    const layers = [
      ['dl1', { name: 'Raw values', color_map: { type: 'linear', colors: ['#000000'], thresholds: [0], missing: '#eeeeee' } }],
      ['dl2', { name: 'Centered values', grid_show: 'Y' }],
    ];
    return {
      getMapInformation: () => ({ name, description: `Description of ${name}` }),
      getSortedLayers: () => layers,
      getNumRows: () => rowLabels.length,
      getNumColumns: () => columnLabels.length,
      getNumAxisElements: axis => axis.toLowerCase() === 'row' ? rowLabels.length : columnLabels.length,
      getAxisLabels: (axis) => ({
        labels: { row: rowLabels, column: columnLabels }[axis.toLowerCase()],
        labelTypes: { row: [{ type: 'gene' }, { type: 'identifier' }], column: [{ type: 'sample' }] }[axis.toLowerCase()],
      }),
    };
  }
  const current = fixtureMap('Current Map', ['gene A'], ['sample A']);
  const other = fixtureMap('Second Map', ['gene B'], ['sample B', 'sample C']);
  for (const [name, script] of scripts) {
    script.runInContext(context);
    if (name === 'NgChm.js') {
      // Replace viewer services outside the command layer: dialogs, panes,
      // plugin startup, and the live map store.
      context.NgChm.createNS('NgChm.CUST', { waitForPlugins() {} });
      context.NgChm.createNS('NgChm.FLICK', { setFlickHandler() {} });
      const body = new Element();
      context.NgChm.createNS('NgChm.UHM', {
        newMessageBox: () => ({ querySelector: () => body }),
        setNewMessageBoxHeader() {},
        setNewMessageBoxButton: (_box, id, _metadata, callback) => buttons.set(id, callback),
        displayNewMessageBox() {},
      });
      context.NgChm.createNS('NgChm.Pane', { registerPaneContentOption() {} });
      context.NgChm.createNS('NgChm.MMGR', {
        getHeatMap: () => current,
        getAllHeatMaps: () => [current, other],
        getHeatMapByName(name) {
          return this.getAllHeatMaps().find(map => map.getMapInformation().name === name);
        },
      });
    }
  }
  // Ignore module initialization diagnostics; capture command output only.
  messages.logs.length = 0;
  messages.errors.length = 0;
  rawErrors.length = 0;

  return {
    NgChm: context.NgChm,
    messages,
    rawErrors,
    linkouts: context.linkouts,
    runDialog(commandText) {
      context.NgChm.CMDD.openCommandDialog();
      elements.get('ngchm-cmd-textarea').value = commandText;
      buttons.get('Execute')();
      const { children } = elements.get('ngchm-cmd-output');
      return {
        lines: children.map((line) => line.innerText),
        errors: children.filter((line) => line.classList.has('ngchm-cmd-error')).map((line) => line.innerText),
      };
    },
  };
}
