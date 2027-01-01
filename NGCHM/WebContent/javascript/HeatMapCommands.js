/**********************************************************************************
 * HEATMAP COMMANDS:  The following functions define commands for managing heatmaps.
 **********************************************************************************/
(function () {
  "use strict";
  NgChm.markFile();

  // Import required namespaces.
  const MAPREP = NgChm.importNS("NgChm.MAPREP");
  const MMGR = NgChm.importNS("NgChm.MMGR");
  const UTIL = NgChm.importNS("NgChm.UTIL");
  const EXEC = NgChm.importNS("NgChm.EXEC");

  // Potentially useful for many commands.
  EXEC.mapOptions = new Map();
  EXEC.mapOptions.set ("--map", { field: "mapName", args: 1 });
  EXEC.helpMapOptions = function (req, res, next) {
    res.output.write(`--map name  : set the heat map (default is the current heat map).`);
    next();
  };
  EXEC.axisOptions = new Map();
  EXEC.axisOptions.set ("--row", {
    field: "--row",
    args: 0,
  });
  EXEC.axisOptions.set ("--column", {
    field: "--column",
    args: 0,
  });
  EXEC.helpAxisOptions = function (req, res, next) {
    res.output.write(`--row : use the heat map rows.`);
    res.output.write(`--column : use the heat map columns.`);
    next();
  };

  EXEC.getHeatMap = function getHeatMap (req, res, next) {
    if (!req.mapName) {
      req.heatMap = MMGR.getHeatMap();
      req.mapName = req.heatMap.getMapInformation().name;
    }
    for (const heatMap of MMGR.getAllHeatMaps()) {
      const info = heatMap.getMapInformation();
      if (info.name == req.mapName) {
        req.heatMap = heatMap;
        return next();
      }
    }
    throw `did not find a heatmap called ${req.mapName}`;
  };

  // Required covariate.
  EXEC.reqCovariate = function reqCovariate(req, res, next) {
    if (req.args.length == 0) {
      throw `Missing covariate name.`;
    }
    req.covariateName = req.args.shift();
    if (req.covariateName.length == 0) {
      throw `Covariate name cannot be empty.`;
    }
    if (req.axis) {
      // User specified the axis.
      const covBars = req.heatMap.getAxisCovariateConfig(req.axis);
      if (covBars.hasOwnProperty(req.covariateName)) {
        req.covar = covBars[req.covariateName];
        return next();
      }
      throw `unknown ${req.axis} covariate ${req.covariateName}`;
    } else {
      // Look for it on the columns.
      const columnBars = req.heatMap.getAxisCovariateConfig("column");
      const rowBars = req.heatMap.getAxisCovariateConfig("row");
      const onColumns = columnBars.hasOwnProperty(req.covariateName);
      const onRows = rowBars.hasOwnProperty(req.covariateName);
      if (onColumns && onRows) {
        throw `ambiguous axis for covariate ${req.covariateName}`;
      } else if (onColumns) {
        req.axis = "column";
        req.covar = columnBars[req.covariateName];
        return next();
      } else if (onRows) {
        req.axis = "row";
        req.covar = rowBars[req.covariateName];
        return next();
      } else {
        throw `unknown covariate ${req.covariateName}`;
      }
    }
  };

  const readOnly = { readOnly: true, changesViewerState: false, emitsEvents: [] };
  EXEC.registerRoute("heatmap", {
    acceptLegacyTokens: true,
    groupDescription: "Discover loaded heatmaps and inspect their contents.",
    metadata: {
      description: "List loaded heatmaps and mark the current heatmap.",
      arguments: [],
      errors: ["INVALID_ARGUMENTS"],
      preconditions: [],
      examples: [{ text: "heatmap list" }],
      result: {
        type: "array",
        items: {
          type: "object",
          required: ["mapName", "current"],
          properties: { mapName: { type: "string" }, current: { type: "boolean" } },
          additionalProperties: false,
        },
      },
      sideEffects: readOnly,
    },
    execute(_args, output) {
      const currentMap = MMGR.getHeatMap();
      const maps = MMGR.getAllHeatMaps().map(heatMap => ({
        mapName: heatMap.getMapInformation().name,
        current: heatMap === currentMap,
      }));
      output.write();
      output.write("Heatmaps:");
      output.indent();
      output.write();
      for (const { mapName, current } of maps) output.write(`${current ? "(*) " : ""}${mapName}`);
      output.unindent();
      return maps;
    },
  }, "list");

  const mapArgument = {
    name: "mapName",
    option: "--map",
    metavar: "name",
    required: false,
    schema: { type: "string", minLength: 1 },
    description: "Resolve the named heatmap instead of the current heatmap.",
  };
  const axisArgument = {
    name: "axis",
    metavar: "axis",
    required: true,
    schema: { type: "string", enum: ["row", "column"] },
    description: "Use row or column; unambiguous prefixes are accepted.",
  };

  // Shared by registered routes that target a map. Keep the earlier helpers
  // available to legacy callers during the command migration.
  EXEC.registerMapRoute = function registerMapRoute(command, {
    subCommand, groupDescription, axis = false, parameters = [], normalize = args => args,
    errors = [], preconditions = [], usageOnMissing, execute, ...metadata
  }) {
    const specs = [mapArgument, ...(axis ? [axisArgument] : []), ...parameters];
    const options = new Map(specs.filter(arg => arg.option).map(arg => [arg.option, arg]));
    const positionals = specs.filter(arg => !arg.option);
    const names = new Set(specs.map(arg => arg.name));
    EXEC.registerRoute(command, {
      acceptLegacyTokens: true,
      groupDescription,
      metadata: {
        ...metadata,
        arguments: specs.map(EXEC.withPrefixEnum),
        preconditions: ["A current heatmap exists, or the named heatmap is loaded.", ...preconditions],
        errors: ["INVALID_ARGUMENTS", "NO_MAPS", "MAP_NOT_FOUND", ...errors],
      },
      parse(tokens) {
        const args = {};
        while (tokens[0]?.startsWith("--")) {
          const flag = tokens.shift();
          if (flag === "--") break;
          const spec = options.get(flag);
          if (!spec) invalid(`Unexpected option ${flag}.`);
          if (Object.hasOwn(args, spec.name)) invalid(`Duplicate option ${flag}.`);
          if (spec.metavar && !tokens.length) invalid(`${flag} requires ${spec.metavar}.`);
          args[spec.name] = spec.metavar ? tokens.shift() : true;
        }
        for (const spec of positionals) {
          if (!tokens.length) break;
          args[spec.name] = spec.variadic ? tokens.splice(0) : tokens.shift();
        }
        if (tokens.length) invalid("Unexpected command arguments.");
        return args;
      },
      middleware: [args => {
        if (Object.keys(args).some(key => !names.has(key))) invalid("Unexpected command arguments.");
        for (const { name, required, schema } of specs) {
          if (!Object.hasOwn(args, name)) {
            if (required) {
              throw new EXEC.CommandError("INVALID_ARGUMENTS", `Missing ${name}.`, { showUsage: usageOnMissing === name });
            }
            continue;
          }
          if (schema.type === "string") {
            if (typeof args[name] !== "string" || args[name].length < (schema.minLength ?? 0)) {
              invalid(`Invalid ${name}: expected a ${schema.minLength ? "non-empty " : ""}string.`);
            }
            if (schema.enum) args[name] = EXEC.mustMatch(args[name], schema.enum);
          } else if (schema.type === "boolean" && typeof args[name] !== "boolean") {
            invalid(`Invalid ${name}: expected a boolean.`);
          }
        }
        return normalize(args);
      }],
      execute(args, output) {
        return execute(resolveMap(args.mapName), args, output);
      },
    }, subCommand);
  };

  function invalid(message) {
    throw new EXEC.CommandError("INVALID_ARGUMENTS", message);
  }

  function resolveMap(mapName) {
    if (mapName === undefined) {
      const current = MMGR.getHeatMap();
      if (current) return current;
      throw new EXEC.CommandError("NO_MAPS", "No current heatmap is loaded.");
    }
    const map = MMGR.getHeatMapByName(mapName);
    if (map) return map;
    throw new EXEC.CommandError("MAP_NOT_FOUND", `No heatmap named ${mapName} is loaded.`);
  }

  const text = { type: "string" };
  const strings = { type: "array", items: text };
  const dimensions = { type: "integer", minimum: 0 };
  const infoProperties = {
    mapName: text,
    current: { type: "boolean" },
    description: text,
    layers: {
      type: "array",
      items: {
        type: "object",
        required: ["id", "layerProps"],
        properties: {
          id: { type: "string", minLength: 1 },
          layerProps: {
            type: "object",
            description: "A snapshot of the layer's configuration; additional properties may be present.",
            required: ["name"],
            properties: {
              name: text,
              cuts_color: text,
              grid_color: text,
              grid_show: text,
              selection_color: text,
              color_map: {
                type: "object",
                properties: {
                  type: text,
                  thresholds: {
                    type: "array",
                    description: "Threshold values as stored in the map; older maps can use strings.",
                    items: { type: ["number", "string"] },
                  },
                  colors: strings,
                  missing: text,
                },
              },
            },
          },
        },
        additionalProperties: false,
      },
    },
    numRows: dimensions,
    numColumns: dimensions,
    labelTypes: {
      type: "object",
      description: "Comma-separated label types for each axis.",
      required: ["row", "column"],
      properties: { row: text, column: text },
      additionalProperties: false,
    },
  };

  EXEC.registerMapRoute("heatmap", {
    subCommand: "info",
    aliases: ["show"],
    description: "Get a detailed summary of a heatmap.",
    examples: [{
      text: "heatmap info --map Sheet1",
      arguments: { mapName: "Sheet1" },
      precondition: "A heatmap named Sheet1 is loaded.",
    }],
    result: {
      type: "object",
      required: Object.keys(infoProperties),
      properties: infoProperties,
      additionalProperties: false,
    },
    sideEffects: readOnly,
    execute(map, _args, output) {
      const { name: mapName, description: mapDescription } = map.getMapInformation();
      const description = typeof mapDescription === "string" ? mapDescription : "";
      const result = {
        mapName,
        description,
        current: map === MMGR.getHeatMap(),
        layers: map.getSortedLayers().map(([id, layerProps]) => ({ id, layerProps: structuredClone(layerProps) })),
        numRows: map.getNumRows(MAPREP.DETAIL_LEVEL),
        numColumns: map.getNumColumns(MAPREP.DETAIL_LEVEL),
        labelTypes: {
          row: labelTypes(map, "row").join(", "),
          column: labelTypes(map, "column").join(", "),
        },
      };
      output.write();
      output.write(`Heatmap: ${mapName}`);
      output.write("Description:");
      output.indent();
      output.write(description);
      output.unindent();
      output.write(`${result.layers.length} layer(s): ${result.layers.map(entry => entry.layerProps.name).join(", ")}.`);
      output.write(`Size: ${result.numRows} rows, ${result.numColumns} columns`);
      for (const axis of ["row", "column"]) {
        output.write(`${UTIL.toTitleCase(axis)} label type(s): ${result.labelTypes[axis]}`);
      }
      return result;
    },
  });

  function labelTypes(map, axis) {
    return map.getAxisLabels(axis).labelTypes.map(label => label.type);
  }

  EXEC.registerMapRoute("heatmap", {
    subCommand: "get-label-types",
    axis: true,
    description: "Get the label types on an axis of a heatmap.",
    result: strings,
    sideEffects: readOnly,
    execute: (map, { axis }) => labelTypes(map, axis),
  });

  EXEC.registerMapRoute("heatmap", {
    subCommand: "get-labels",
    axis: true,
    usageOnMissing: "axis",
    description: "Get the labels on an axis of a heatmap.",
    examples: [{ text: "heatmap get-labels row", arguments: { axis: "row" } }],
    result: strings,
    sideEffects: readOnly,
    execute: (map, { axis }) => map.getAxisLabels(axis).labels.slice(),
  });
})();
