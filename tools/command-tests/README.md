# Command reorganization tests

Run from the repository root with Node.js 20 or newer. No install, browser, or
heatmap download is needed.

```sh
node --test tools/command-tests/*.test.mjs
```

`command-baseline.test.mjs` started by recording behavior at
`2ddb9a86678a7126f3e679c184557d7bd080e5ab`, the parent of the
command-reorganization WIP. It runs the checkout's viewer
command modules, including the lexer, dialog, and linkout adapter, in a fresh
Node VM for each case. The DOM, viewer services, and two heatmaps are fixtures.
This is a command-layer test, not a browser, rendering, build, or archive test.

`nonce.test.mjs` exercises the shared and legacy nonce exports and the plugin
iframe initialization paths. `archive.test.mjs` uses the viewer's ZIP library
and matrix manager to save and reopen generated single- and multi-map archives.

| Surface | Behavior on the parent |
| --- | --- |
| Dialog text | Quoted arguments can contain spaces; results and parse errors appear in the dialog. |
| Dialog help | `help` lists commands, `help heatmap` lists subcommands, and `heatmap get-labels --help` shows usage and options. |
| Linkout token arrays | A label query returns the raw array; a preset query returns a raw string or `null` when missing; output-only and unknown commands return `undefined`. |
| Linkout result display | Result printing is off by default. Enabling it does not change the returned value. Output-only commands and errors still write messages. |
| Linkout text and structured objects | Text is read as characters, so `heatmap …` reports an unknown command `h`. An object throws `TypeError`. Neither behavior is a contract to preserve. |

Keep characterization separate from fixes. Add regression tests against the
old code before intentional changes. Stage 3 replaces the two parent-only
linkout input assertions: text and structured legacy-token requests now work.

## Stage 3 route engine

`route-engine.test.mjs` covers the synchronous `NgChm.EXEC.execCommand(input,
options)` entry point. Input is command text, a string token array, or a
structured request. Registered groups select a route using
`arguments.subCommand`; their parser turns positional input into named
arguments. Both forms run the same `middleware` functions, which validate or
normalize arguments without reading or changing viewer state. Only `execute`
changes viewer state or produces a result. Route callbacks must be synchronous.

```js
// Older callers can still pass a token array inside the structured envelope.
NgChm.EXEC.execCommand({ command: 'covar', arguments: { tokens: ['get-list', 'row'] } });
```

The envelope has `status` (`success`, `parsed`, or `error`), normalized
`input.inputJSON` when available, and `result` (undefined for commands with no
return value). Failures have an `error` with `code` and `message`. The linkout
adapter still returns the raw result rather than the envelope. The optional
output sink uses `write`, `error`, `indent`, and `unindent`; `showResult` controls
only result printing. `parseOnly: true` runs no execution handler and produces
no output. For an unmigrated command it checks input shape and the registered
subcommand, but does not run command-specific legacy middleware. Named input
validation for those commands moves over with each family. There is no pending
status, asynchronous callback, or completion protocol in this stage.

For linkouts that need the envelope, `linkouts.execCommand2(input, options)`
is an alias for `NgChm.EXEC.execCommand(input, options)`. For example:

```js
const reply = linkouts.execCommand2(['heatmap', 'get-labels', 'row']);
if (reply.status === 'success') console.log(reply.result);
```

`linkouts.showLinkoutOutput` still controls result printing for
`linkouts.execCommand` only. The alias uses the engine's output options as-is.

## Stage 4: Heatmap and redraw routes

`map-routes.test.mjs` covers the `heatmap` and `redraw` routes. Commands that
target a map use the current map unless `--map name` (text/token input) or
`arguments.mapName` (structured input) selects another. Missing maps produce
`NO_MAPS` or `MAP_NOT_FOUND` during execution, not during `parseOnly` or help.

```js
const { EXEC } = NgChm;
EXEC.execCommand({ command: 'heatmap', arguments: { subCommand: 'get-labels', axis: 'row' } });
EXEC.execCommand({ command: 'redraw', arguments: { mapName: 'Second Map' } }, { parseOnly: true });
EXEC.getRouteMetadata('heatmap');
```

Help and metadata use the same registered descriptors. `heatmap show` remains
an alias for `heatmap info`; both produce the same normalized request and
detailed result. `heatmap list` still prints its summary and now returns an
array (empty before any map loads); `redraw` has no return value (`result: null`
in its descriptor, `undefined` at execution). The Stage 3 `arguments.tokens`
form is still accepted by these commands, but its normalized output uses
named arguments. The full `*metadata` catalog is not published at this stage.

## Stage 5: Search routes

`search-routes.test.mjs` tests search dispatch, label matching, and selection
readback using the real `SearchManager` and `SearchState` modules. The
`label-search-smoke.mjs` Chromium test exercises the command with both Labels
and a covariate selected in the toolbar. Both `--row` and `--column` can be supplied:
that, like supplying neither, searches both axes. Searching one axis leaves
the other axis's selection alone. Structured callers use the boolean
`rowAxis`, `columnAxis`, and `regex` arguments.

`search labels` matches the entire visible label, ignoring case. Spaces and
punctuation within the argument are literal. To match by pattern, use
`--regex` with one expression (use `|` for alternatives). An invalid pattern
returns `INVALID_SEARCH` in both `parseOnly` and execution without replacing
the selection. Toolbar searches still accept their original multi-term syntax.

```js
NgChm.EXEC.execCommand('search labels --row "Tumor sample"');
NgChm.EXEC.execCommand({ command: 'search', arguments: { subCommand: 'select', axis: 'r', indices: ['0', 2] } });
NgChm.EXEC.execCommand('search get-selected row');
```

Selection indices are zero-based at the command boundary. `parseOnly`
normalizes decimal strings to integers without looking up a map; execution
checks every index against the axis length before replacing the selection.
`search get-selected` returns the indices; `search labels` returns the number
of labels matched on the searched axes (zero is a successful search). A no-match
message retains the displayed row and column selection counts. Other search routes have no
return value. `--map` is still accepted but does not make selections per-map.
Covariate search still accepts one term and requires a unique covariate name;
its legacy axis flags do not disambiguate duplicates.

## Stage 6: Preset routes

`preset-routes.test.mjs` checks all seven `preset` routes. Mutations change
in-memory presets whether or not the caller supplies an output sink. They
still print confirmations when output is enabled. `list` and `show` print
summaries; `get-colors` and `get-missing` return data (the colors are a copy).
A missing name is reported as `UNKNOWN_PRESET`; getters also keep their
legacy raw `null` return in that case. Dry runs validate the request without
looking up or modifying a preset. `remove` deletes only the named preset.

```js
NgChm.EXEC.execCommand({ command: 'preset', arguments: {
  subCommand: 'set-colors', datatype: 'continuous', name: 'My palette', colors: ['#443388', '#ffc600'],
} });
NgChm.EXEC.execCommand('preset get-colors continuous "My palette"');
```

## Stage 7: Covariate routes

`covar-routes.test.mjs` covers all twelve `covar` routes. `list` returns
`{ row, column }` and still prints a summary; `get-list` and `get-values` return
copies. Read and edit calls can use the current map or explicitly name a loaded
map. `show` prints settings without returning structured data.

```js
NgChm.EXEC.execCommand({ command: 'covar', arguments: {
  subCommand: 'add-break', axis: 'row', covariateName: 'Group',
  changePt: 'New category', color: '#443388', index: 0,
} });
```

Continuous breakpoints are inserted in numerical order (no explicit index);
discrete categories append by default or accept an insertion index. Changing
a discrete category also updates its detail and summary values. `set`, `add`,
and `scale` use the viewer-wide selection unless `--all` or `all: true` is
supplied. They infer the axis only when the covariate name is unique. Arithmetic
preserves archive missing values, and all value edits leave structural gaps
(`!CUT!`) intact. Continuous summaries use the map's summary-tile intervals.
Input-only checks run in `parseOnly`; map-dependent checks such as bounds and
category existence run before any edit.

## Stage 8: Runtime discovery and help

```js
const { EXEC } = NgChm;
const { status, result: catalog } = EXEC.execCommand('*metadata');
EXEC.execCommand({ command: 'help', arguments: { topic: 'search', leaf: 'labels' } });
```

Run `help search labels` or `search labels --help` in the command dialog to
see the same usage and options. Built-in help writes to the output sink,
returns no value, and does not change viewer state. Explicit token-based help
for a legacy command passes the target as both `req.command` and the first
element of `req.args`, followed by the entire suffix unchanged. The callback
interprets those tokens and can supply a raw `res.value`, including a Promise
that the engine does not await. `parseOnly` preserves `arguments.tokens`
without invoking the callback. Named legacy help (`topic`/`leaf`) still
delegates after normal help validation. `*metadata` returns a catalog without
a map or an output sink.
`catalog.version` is the viewer version; `schemaVersion` is the catalog
format revision. Group entries carry `description` and `subCommands`;
standalone commands and subcommands describe their own argument and result
schemas, error codes, preconditions, and viewer side effects. A leaf's
`result: null` means no return value on success (`undefined` in JavaScript,
omitted in JSON), not a JSON null result. `commonErrors` lists engine-level
codes; `errorSchema` describes the separate `error` field. Validate a leaf's
result only on success. For example, a failed preset getter preserves its raw
`null` for linkout callers without claiming that as a successful result.

Axis and datatype enums list accepted unambiguous prefixes; the execution
engine still normalizes them to the full names. Examples provide equivalent
text, tokens, and an object. Check their preconditions before running them.
`parseOnly: true` validates invocation
syntax and normalizes arguments; it does not check runtime map state or run
mutations. Read `catalog.commands` to discover the current build, not a
checked-in copy of its routes. `EXEC.getRouteMetadata('*metadata').result` is
the Draft 2020-12 schema for the serialized catalog. The inventory and
example round-trips are covered by `metadata.test.mjs`.

The catalog describes only the viewer's built-in routes.
Custom commands and routes registered afterward, including new leaves in a
built-in group, remain callable and can provide local help but aren't
published by `*metadata`, even if they supply metadata. Discovery is not an
authorization or WebMCP exposure policy. No versioned reference is generated
from the separate API Reference experiment.

## Stage 9: Optional browser WebMCP tool

Open the top-level viewer in a Chromium build with the experimental
[WebMCP imperative API](https://developer.chrome.com/docs/ai/webmcp/imperative-api)
enabled, and add `?webmcp=1` to the viewer URL (or `&webmcp=1` if it already
has query parameters). Viewers in iframes, viewers without the opt-in, and
viewers in unsupported browsers do not register a tool. A widget embedded
directly in a top-level host page can opt in via the host page's URL. There
is no server dependency or origin trial token in the viewer. Use the opt-in
only with data you intend to make available to the browser's WebMCP clients:
even read-only results can include private map names, metadata, and labels.

The browser discovers one tool, `ng-chm-viewer-command`. Its allowlist is
`heatmap list`, `heatmap info` (alias `heatmap show`), `heatmap get-label-types`,
and `heatmap get-labels`. The same allowlist is enforced before viewer command
validation and execution; a custom route, help redirect, or mutating command
cannot be reached through the tool. The in-page `*metadata` catalog describes
the full built-in viewer API, not the narrower WebMCP surface. There is no
cross-origin exposure configured.

The tool takes a single `command` field, using any of the following forms:

```js
{ command: 'heatmap get-labels row' }
{ command: ['heatmap', 'get-labels', 'row'] }
{ command: { command: 'heatmap', arguments: { subCommand: 'get-labels', axis: 'row' } } }
```

Each returns `{ status: 'success', result }` or
`{ status: 'error', error: { code, message } }`, without writing to command
output. The adapter adds `COMMAND_NOT_EXPOSED` for unsupported routes. With
no map loaded, `heatmap list` returns `[]` and map-specific queries report
`NO_MAPS` or `MAP_NOT_FOUND`. Named WebMCP requests use named arguments, not
the viewer's separate `arguments.tokens` compatibility form.

To verify native registration and invocation in an enabled browser:

```js
const context = document.modelContext;
const tool = (await context.getTools()).find(t => t.name === 'ng-chm-viewer-command');
JSON.parse(await context.executeTool(tool, { command: 'heatmap list' }));
```

`webmcp.test.mjs` covers the adapter against the real viewer command engine
with a stub browser registration API. The native browser check is separate.

## Save integrity regression tests

`archive.test.mjs` saves and reopens fixture ZIPs with separate directory and
display names, duplicate display names, and names containing `tile`. It also
checks that untouched entries keep their bytes. `save-ui.test.mjs` verifies
that **Save original** sends config and only sends `mapData.json` when changed
(or when a prior write could not be confirmed). A failed or outdated response
does not mark unsaved changes clean. It also tests plugin timeouts and late
replies, explicit consent, and cancellation before the POST. **Save to .ngchm**
continues to save both descriptors to a new archive.

Run the server checks with JDK 11 and the Apache Tomcat 9 embedded core and
`javax.annotation-api` JARs on `TOMCAT_CLASSPATH`:

```sh
TOMCAT_CLASSPATH=/path/to/tomcat-embed-core.jar:/path/to/javax.annotation-api.jar \
  bash tools/command-tests/run-server-save-tests.sh
```

The harness starts a loopback-only servlet container with a disposable map
repository. It checks descriptor and tile readback, server-side read-only
checks, concurrent saves within one servlet, and export regressions.

To test **Save original** in the packaged server viewer, build with JDK 11 and
Ant, then run the browser smoke with Playwright and Chromium:

```sh
TOMCAT_CLASSPATH=/path/to/tomcat-embed-core.jar:/path/to/javax.annotation-api.jar \
PLAYWRIGHT_DIR=/path/to/playwright-project CHROMIUM_BIN=/path/to/chromium \
node tools/command-tests/original-save-smoke.mjs \
  /path/to/NGCHM/WebContent/server.app /path/to/Example-NGCHMs/Sheet1.ngchm
```

The smoke test extracts a fresh fixture repository, uses the real servlets,
and checks plugin restore and a covariate edit after reloading. No deployed map
is used. The server's stored `read_only` value controls whether a map can be
written; the viewer's flag is not authorization. The servlet service needs
repository listing and directory write access for same-filesystem atomic file
replacement. The new server loads both descriptors together and returns a
revision. A stale original-save request is rejected so a config-only write
cannot overwrite metadata from a more recent data edit. The write API is
same-origin for browser clients. Older servers still load through the legacy
descriptor reader; they cannot use the new original-save path. Unversioned
legacy original writes are rejected by the upgraded servlet. Two-file saves
stage both descriptors and attempt to restore data if the config replacement
fails; the pair is not a crash-atomic transaction.

### Missing matrix tiles

`archive.test.mjs` and `save-ui.test.mjs` cover missing physical tiles across
layers, legacy `.bin` names, and the incomplete-copy decision. Regressions
check the exact byte length of present tiles (including partial edge tiles)
and reject exports that lose or shorten a tile from the source inventory. The server harness
also checks the `ZippedMap?map=…&inventory=tiles` filenames and lengths and
`GetTile`'s explicit 404 for a missing tile.

Run `missing-tiles-smoke.mjs VIEWER_ROOT VIEWER_PAGE SHEET1_NGCHM` with the
same `PLAYWRIGHT_DIR` and `CHROMIUM_BIN` as the other browser checks. It
creates disposable archives and verifies that an unrequested gap does not
block first display, a zoom exposes a missing detail tile without a dialog,
a missing initial thumbnail produces a load error, and save requires an
explicit decision before downloading an `-incomplete.ngchm` copy. It also
checks restored thumbnail layers, badges on cached layer switches, and
rejection of float-aligned truncated ZIP and HTTP tiles.
