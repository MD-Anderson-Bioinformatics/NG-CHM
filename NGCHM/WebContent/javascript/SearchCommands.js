/**********************************************************************************
 * SEARCH COMMANDS: Commands for searching and selecting labels.
 **********************************************************************************/
(function () {
  "use strict";
  NgChm.markFile();

  const EXEC = NgChm.importNS("NgChm.EXEC");
  const UTIL = NgChm.importNS("NgChm.UTIL");
  const SRCH = NgChm.importNS("NgChm.SRCH");
  const MAPREP = NgChm.importNS("NgChm.MAPREP");
  const SRCHSTATE = NgChm.importNS("NgChm.SRCHSTATE");

  const axes = ["row", "column"];
  const changesSelection = { readOnly: false, changesViewerState: true, emitsEvents: [] };
  const indexSchema = { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER };
  const query = {
    name: "string", metavar: "string", required: true,
    schema: { type: "string", minLength: 1 }, description: "The search text.",
  };
  function flag(name, option, description) {
    return { name, option, schema: { type: "boolean" }, description };
  }
  const row = flag("rowAxis", "--row", "Limit the search to rows unless --column is also set.");
  const column = flag("columnAxis", "--column", "Limit the search to columns unless --row is also set.");

  // Selection storage is still viewer-wide. A named map is resolved as before;
  // only commands that already use that map's data (select/covariate) do so here.
  function searchRoute(route) {
    EXEC.registerMapRoute("search", {
      groupDescription: "Search heatmap labels or covariates and manage the viewer selection.",
      ...route,
    });
  }

  searchRoute({
    subCommand: "clear",
    description: "Clear the viewer's selection on one axis, or both axes by default.",
    parameters: [{
      name: "axis", metavar: "axis", schema: { type: "string", enum: [...axes, "both"] },
      description: "Rows, columns, or both (use row, column, both, or an unambiguous prefix).",
    }],
    result: null,
    sideEffects: changesSelection,
    execute(_map, { axis = "both" }) {
      for (const name of axis === "both" ? axes : [axis]) SRCH.clearSearchItems(UTIL.toTitleCase(name));
      SRCH.redrawSearchResults();
    },
  });

  searchRoute({
    subCommand: "labels",
    description: "Search visible labels in the active viewer, matching whole labels case-insensitively by default. With neither or both axis flags, search both axes; --map does not change the search target.",
    parameters: [row, column, flag("regex", "--regex", "Interpret the entire search text as one case-insensitive regular expression."), query],
    result: { type: "integer", minimum: 0, description: "Number of labels matched on the searched axes." },
    sideEffects: { ...changesSelection, emitsEvents: ["makeHiLite"] },
    errors: ["INVALID_SEARCH"],
    normalize(args) {
      if (args.regex) {
        try {
          new RegExp(args.string, "i");
        } catch (error) {
          if (!(error instanceof SyntaxError)) throw error;
          throw new EXEC.CommandError("INVALID_SEARCH", "Invalid label search regular expression.");
        }
      }
      return args;
    },
    execute(_map, { rowAxis = false, columnAxis = false, regex = false, string }) {
      const axis = rowAxis === columnAxis ? "Both" : rowAxis ? "Row" : "Column";
      const pattern = regex ? new RegExp(string, "i") : null;
      const literal = regex ? null : string.toUpperCase();
      const count = SRCH.searchLabels(axis, label => pattern ? pattern.test(label) : label.toUpperCase() === literal);
      SRCH.redrawSearchResults(count === 0);
      return count;
    },
  });

  searchRoute({
    subCommand: "covariate",
    description: "Add selections matching one category or continuous search expression in the specified heatmap. Selections remain viewer-wide.",
    preconditions: ["The covariate exists on exactly one axis; --row and --column do not disambiguate it."],
    parameters: [
      { ...row, description: "Accepted for compatibility; does not disambiguate covariates." },
      { ...column, description: "Accepted for compatibility; does not disambiguate covariates." },
      {
        name: "covariateName", metavar: "covariate", required: true,
        schema: { type: "string", minLength: 1 }, description: "A covariate name found on exactly one axis.",
      },
      { ...query, description: "One discrete category or one continuous search expression." },
    ],
    result: null,
    sideEffects: changesSelection,
    errors: ["UNKNOWN_COVARIATE", "AMBIGUOUS_COVARIATE", "INVALID_SEARCH"],
    execute(map, { covariateName, string }) {
      const matches = axes.flatMap(axis => {
        const config = map.getAxisCovariateConfig(axis);
        return Object.hasOwn(config, covariateName) ? [[axis, config[covariateName]]] : [];
      });
      if (!matches.length) throw new EXEC.CommandError("UNKNOWN_COVARIATE", `Unknown covariate: ${covariateName}.`);
      if (matches.length > 1) throw new EXEC.CommandError("AMBIGUOUS_COVARIATE", `Covariate ${covariateName} exists on both axes.`);
      const [[axis, covariate]] = matches;
      let indices;
      if (covariate.color_map.type === "discrete") {
        indices = SRCH.getSelectedDiscreteSelections([string], map.getAxisCovariateData(axis)[covariateName].values);
      } else {
        const [valid, results] = SRCH.continuousCovarSearch(map, axis, covariateName, string);
        if (!valid) throw new EXEC.CommandError("INVALID_SEARCH", `Invalid continuous search for ${covariateName}.`);
        indices = results;
      }
      SRCH.setAxisSearchResultsVec(axis, indices);
      SRCH.redrawSearchResults();
    },
  });

  searchRoute({
    subCommand: "get-selected",
    axis: true,
    description: "Return the zero-based indices of the viewer's selected labels on one axis.",
    result: { type: "array", items: { type: "integer", minimum: 0 } },
    sideEffects: { readOnly: true, changesViewerState: false, emitsEvents: [] },
    execute(_map, { axis }) {
      return SRCHSTATE.getAxisSearchResults(axis).map(index => index - 1);
    },
  });

  searchRoute({
    subCommand: "select",
    axis: true,
    description: "Replace the viewer-wide selection on one axis. Indices are zero-based and checked against the specified heatmap. Gaps are not selectable.",
    preconditions: ["Each supplied index is smaller than the selected heatmap's axis length."],
    parameters: [{
      name: "indices", metavar: "index", required: true, variadic: true,
      schema: { type: "array", minItems: 1, items: { anyOf: [indexSchema, { type: "string", pattern: "^[0-9]+$" }] } },
      description: "One or more non-negative safe integers or decimal strings. Each must be smaller than the axis length.",
    }],
    result: null,
    sideEffects: changesSelection,
    errors: ["INDEX_OUT_OF_RANGE"],
    examples: [{
      text: "search select row 0",
      arguments: { axis: "row", indices: [0] },
      precondition: "Use a disposable viewer whose first row is not a structural gap.",
    }],
    normalize(args) {
      if (!Array.isArray(args.indices) || !args.indices.length) {
        throw new EXEC.CommandError("INVALID_ARGUMENTS", "Expected a non-empty array of indices.");
      }
      args.indices = Array.from(args.indices, value => {
        const number = typeof value === "string" && /^[0-9]+$/.test(value) ? Number(value) : value;
        if (!Number.isSafeInteger(number) || number < 0) {
          throw new EXEC.CommandError("INVALID_ARGUMENTS", "Indices must be non-negative safe integers or decimal strings.");
        }
        return number === 0 ? 0 : number;
      });
      return args;
    },
    execute(map, { axis, indices }) {
      const length = map.getNumAxisElements(axis, MAPREP.DETAIL_LEVEL);
      const invalid = indices.find(index => index >= length);
      if (invalid !== undefined) {
        throw new EXEC.CommandError("INDEX_OUT_OF_RANGE", `Index ${invalid} is outside the ${axis} axis (length ${length}).`);
      }
      const title = UTIL.toTitleCase(axis);
      SRCH.clearSearchItems(title);
      SRCH.setAxisSearchResultsVec(title, indices.map(index => index + 1));
      SRCH.redrawSearchResults();
    },
  });
})();
