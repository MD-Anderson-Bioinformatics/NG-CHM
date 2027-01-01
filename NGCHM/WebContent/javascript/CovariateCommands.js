/**********************************************************************************
 * COVARIATE COMMANDS: Inspect and edit covariates on a loaded heatmap.
 **********************************************************************************/
(function () {
  "use strict";
  NgChm.markFile();

  const UTIL = NgChm.importNS("NgChm.UTIL");
  const EXEC = NgChm.importNS("NgChm.EXEC");
  const SRCHSTATE = NgChm.importNS("NgChm.SRCHSTATE");

  const axes = ["row", "column"];
  const types = ["discrete", "continuous"];
  const cut = "!CUT!";
  const text = { type: "string" };
  const strings = { type: "array", items: text };
  const scalar = { type: ["string", "number"] };
  const readOnly = { readOnly: true, changesViewerState: false, emitsEvents: [] };
  const editsMap = { readOnly: false, changesViewerState: true, emitsEvents: [] };
  const nameParam = { name: "covariateName", metavar: "name", required: true, schema: { type: "string", minLength: 1 }, description: "The exact covariate name." };
  const indexParam = {
    name: "index", metavar: "index", required: true,
    schema: { anyOf: [{ type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER }, { type: "string", pattern: "^[0-9]+$" }] },
    description: "A zero-based position; a non-negative safe integer or decimal string.",
  };
  const colorParam = {
    name: "color", metavar: "color", required: true,
    schema: { type: "string", minLength: 7, maxLength: 7, pattern: "^#[0-9A-Fa-f]{6}$" },
    description: "A six-digit hex color (for example #ff0000).",
  };
  const changePoint = { name: "changePt", metavar: "break/category", required: true, schema: scalar, description: "A finite continuous breakpoint or a non-empty discrete category." };
  const namedCovariate = ["The named covariate exists on the specified axis."];
  const validPalette = [...namedCovariate, "The covariate has a valid discrete or continuous color map."];
  const axisLookups = ["UNKNOWN_COVARIATE", "AMBIGUOUS_COVARIATE"];
  const breakErrors = ["UNKNOWN_COVARIATE", "BAD_COLOR_MAP", "INDEX_OUT_OF_RANGE", "BAD_BREAK", "DUPLICATE_BREAK"];

  function covarRoute(subCommand, { sideEffects = readOnly, result = null, ...route }) {
    EXEC.registerMapRoute("covar", {
      groupDescription: "Inspect or edit the covariates on a heatmap.",
      subCommand, result, sideEffects, ...route,
    });
  }

  function fail(code, message) {
    throw new EXEC.CommandError(code, message);
  }

  function rejectCut(value, code) {
    if (value === cut) fail(code, `${cut} is reserved for structural gaps.`);
  }

  // An omitted axis is allowed only by the value editing routes.
  function lookup(map, name, axis) {
    const matches = [];
    for (const candidate of axis ? [axis] : axes) {
      const config = map.getAxisCovariateConfig(candidate);
      if (Object.hasOwn(config, name)) matches.push([candidate, config[name]]);
    }
    if (!matches.length) fail("UNKNOWN_COVARIATE", `Unknown ${axis ? axis + " " : ""}covariate: ${name}.`);
    if (matches.length > 1) fail("AMBIGUOUS_COVARIATE", `Covariate ${name} exists on both axes; specify one axis.`);
    return matches[0];
  }

  function normalizeIndex(args) {
    if (Object.hasOwn(args, "index")) {
      const { index } = args;
      const value = typeof index === "string" && /^[0-9]+$/.test(index) ? Number(index) : index;
      if (!Number.isSafeInteger(value) || value < 0) fail("INVALID_ARGUMENTS", "Expected a non-negative integer index.");
      args.index = value === 0 ? 0 : value;
    }
    return args;
  }

  function normalizeColor(args) {
    if (args.color.length !== 7 || !/^#[0-9A-Fa-f]{6}$/.test(args.color)) {
      fail("INVALID_ARGUMENTS", "Expected a six-digit hex color.");
    }
    return args;
  }

  function normalizeScalar(value, name, allowEmpty) {
    if (typeof value === "string" && (allowEmpty || value.trim()) || Number.isFinite(value)) return value;
    fail("INVALID_ARGUMENTS", `Expected a ${allowEmpty ? "" : "non-empty "}string or finite number for ${name}.`);
  }

  function checkPosition(index, max) {
    if (index > max) fail("INDEX_OUT_OF_RANGE", `Index ${index} is out of range (maximum ${max}).`);
  }

  covarRoute("list", {
    description: "List covariates in display order on both axes.",
    result: { type: "object", required: axes, properties: { row: strings, column: strings }, additionalProperties: false },
    execute(map, _args, output) {
      const result = {};
      for (const axis of axes) {
        const names = map.getAxisCovariateOrder(axis).slice();
        result[axis] = names;
        output.write(`${UTIL.toTitleCase(axis)} covariates:`);
        output.write();
        output.indent();
        for (const name of names) output.write(name);
        output.unindent();
        output.write();
      }
      return result;
    },
  });

  covarRoute("get-list", {
    axis: true,
    description: "Return the covariate names for one axis, in display order.",
    examples: [{ text: "covar get-list column", arguments: { axis: "column" } }],
    result: strings,
    execute: (map, { axis }) => map.getAxisCovariateOrder(axis).slice(),
  });

  covarRoute("get-values", {
    axis: true, parameters: [nameParam], errors: ["UNKNOWN_COVARIATE"],
    description: "Return a copy of the covariate's detail values in map order.",
    preconditions: namedCovariate,
    result: { type: "array", items: { type: ["string", "number", "null"] } },
    execute(map, { axis, covariateName }) {
      lookup(map, covariateName, axis);
      return map.getAxisCovariateData(axis)[covariateName].values.slice();
    },
  });

  covarRoute("show", {
    axis: true, parameters: [nameParam], errors: ["UNKNOWN_COVARIATE"],
    description: "Print a covariate's display settings and colors.",
    preconditions: namedCovariate,
    execute(map, { axis, covariateName }, output) {
      const [, covariate] = lookup(map, covariateName, axis);
      const colors = covariate.color_map;
      output.write(`${UTIL.toTitleCase(axis)} covariate ${covariateName}:`);
      output.write();
      output.indent();
      output.write(`Bar type: ${covariate.bar_type}, Bar height: ${covariate.height}, Show: ${covariate.show}.`);
      if (covariate.bar_type === "color_plot") {
        output.write(`Data type: ${colors.type}, ${colors.colors.length} colors.`);
        output.write(colors.type === "discrete" ? "Categories:" : "Breakpoints:");
        output.indent();
        colors.thresholds.forEach((threshold, index) => output.write(`${threshold}: ${colors.colors[index]}`));
        output.write(`Missing: ${colors.missing}`);
        output.unindent();
      } else {
        output.write(`Data type: ${colors.type}, Low bound: ${covariate.low_bound}, High bound: ${covariate.high_bound}.`);
        output.write(`Foreground: ${covariate.fg_color}, Background: ${covariate.bg_color}, Missing: ${covariate.missing}`);
      }
      output.unindent();
      output.write();
    },
  });

  covarRoute("create", {
    axis: true,
    parameters: [
      { ...nameParam, name: "name", description: "A non-empty name not already used on this axis or reserved for object properties." },
      { name: "datatype", metavar: "datatype", required: true, schema: { type: "string", enum: types }, description: "Discrete or continuous; unambiguous prefixes are accepted." },
    ],
    errors: ["DUPLICATE_COVARIATE"], sideEffects: editsMap,
    description: "Create a covariate with missing values on the specified axis.",
    preconditions: ["The name is not already used on that axis."],
    normalize(args) {
      if (!args.name.trim() || Object.hasOwn(Object.prototype, args.name) || args.name === "prototype") {
        fail("INVALID_ARGUMENTS", "Expected a non-empty, non-reserved covariate name.");
      }
      return args;
    },
    execute(map, { axis, name, datatype }, output) {
      if (Object.hasOwn(map.getAxisCovariateConfig(axis), name) || map.getAxisCovariateOrder(axis).includes(name)) {
        fail("DUPLICATE_COVARIATE", `${UTIL.toTitleCase(axis)} covariate ${name} already exists.`);
      }
      map.addCovariate(axis, name, datatype);
      map.setUnAppliedChanges(true);
      output.write(`Created ${datatype} ${axis} covariate ${name}`);
    },
  });

  covarRoute("move", {
    axis: true, parameters: [nameParam, indexParam], errors: ["UNKNOWN_COVARIATE", "INDEX_OUT_OF_RANGE"],
    sideEffects: editsMap, normalize: normalizeIndex,
    description: "Move a covariate to a zero-based display position; the number of covariates means the end.",
    preconditions: namedCovariate,
    execute(map, { axis, covariateName, index }, output) {
      lookup(map, covariateName, axis);
      const order = map.getAxisCovariateOrder(axis).slice();
      checkPosition(index, order.length);
      const old = order.indexOf(covariateName);
      if (old < 0) fail("UNKNOWN_COVARIATE", `Covariate ${covariateName} is not in the ${axis} display order.`);
      const target = Math.min(index, order.length - 1);
      if (old === target) {
        output.write("the move has no effect");
        return;
      }
      order.splice(old, 1);
      order.splice(target, 0, covariateName);
      map.setAxisCovariateOrder(axis, order);
      output.write(`Reordered ${axis} covariates`);
    },
  });

  // Bounds on indices and thresholds depend on the chosen covariate and are
  // checked at execution time, before changing either colors or data.
  function colorMap(map, axis, name) {
    const [, covariate] = lookup(map, name, axis);
    const colors = covariate.color_map;
    if (!types.includes(colors?.type) || !Array.isArray(colors.thresholds) ||
        !Array.isArray(colors.colors) || colors.thresholds.length !== colors.colors.length) {
      fail("BAD_COLOR_MAP", `Invalid color map for covariate ${name}.`);
    }
    return colors;
  }

  function normalizeBreak(args) {
    args.changePt = normalizeScalar(args.changePt, "breakpoint/category", false);
    if (typeof args.changePt === "string") args.changePt = args.changePt.trim();
    rejectCut(args.changePt, "BAD_BREAK");
    return normalizeColor(normalizeIndex(args));
  }

  function breakpointValue(palette, value) {
    if (palette.type === "discrete") return String(value);
    const number = Number(value);
    if (!Number.isFinite(number)) fail("BAD_BREAK", "Continuous breakpoints must be finite numbers.");
    return number;
  }

  function checkDuplicate(values, value, type, except = -1) {
    if (values.some((item, index) => index !== except && (type === "discrete" ? String(item) : Number(item)) === value)) {
      fail("DUPLICATE_BREAK", `Breakpoint/category ${value} already exists.`);
    }
  }

  covarRoute("add-break", {
    axis: true, parameters: [nameParam, changePoint, colorParam, { ...indexParam, required: false }],
    description: "Insert a continuous breakpoint in numerical order, or insert a discrete category at the given index (append by default).",
    preconditions: validPalette,
    sideEffects: editsMap, errors: [...breakErrors, "CONTINUOUS_INDEX_NOT_ALLOWED"], normalize: normalizeBreak,
    execute(map, { axis, covariateName, changePt, color, index }, output) {
      const palette = colorMap(map, axis, covariateName);
      const value = breakpointValue(palette, changePt);
      const thresholds = palette.thresholds;
      checkDuplicate(thresholds, value, palette.type);
      if (palette.type === "continuous") {
        if (index !== undefined) fail("CONTINUOUS_INDEX_NOT_ALLOWED", "Continuous breakpoints are ordered numerically; do not specify an index.");
        index = thresholds.findIndex(point => Number(point) > value);
        if (index < 0) index = thresholds.length;
      } else {
        index ??= thresholds.length;
        checkPosition(index, thresholds.length);
      }
      thresholds.splice(index, 0, value);
      palette.colors.splice(index, 0, color);
      map.setUnAppliedChanges(true);
      output.write(`Inserted new breakpoint/category ${value} ${color}`);
    },
  });

  covarRoute("change-break", {
    axis: true, parameters: [nameParam, indexParam, changePoint, colorParam],
    description: "Replace a breakpoint/category and color at a zero-based index. Continuous values must stay between their neighbors; renaming a category updates its data values.",
    preconditions: validPalette,
    sideEffects: editsMap, errors: [...breakErrors, "BREAK_TOO_SMALL", "BREAK_TOO_BIG"], normalize: normalizeBreak,
    execute(map, { axis, covariateName, index, changePt, color }, output) {
      const palette = colorMap(map, axis, covariateName);
      const thresholds = palette.thresholds;
      checkPosition(index, thresholds.length - 1);
      rejectCut(thresholds[index], "BAD_BREAK");
      const value = breakpointValue(palette, changePt);
      checkDuplicate(thresholds, value, palette.type, index);
      const discrete = palette.type === "discrete";
      if (!discrete) {
        if (index > 0 && value <= Number(thresholds[index - 1])) fail("BREAK_TOO_SMALL", `Breakpoint ${value} must be greater than ${thresholds[index - 1]}.`);
        if (index + 1 < thresholds.length && value >= Number(thresholds[index + 1])) fail("BREAK_TOO_BIG", `Breakpoint ${value} must be less than ${thresholds[index + 1]}.`);
      }
      const old = discrete ? String(thresholds[index]) : Number(thresholds[index]);
      const changedValue = old !== value;
      const changed = changedValue || palette.colors[index] !== color;
      if (changed) {
        if (discrete && changedValue) {
          const data = map.getAxisCovariateData(axis)[covariateName];
          for (const values of [data.values, data.svalues]) {
            values?.forEach((item, position) => {
              if (item != null && String(item) === old) values[position] = value;
            });
          }
        }
        if (changedValue) thresholds[index] = value;
        palette.colors[index] = color;
        map.setUnAppliedChanges(true);
      }
      output.write(`Breakpoint #${index} ${changed ? "changed to" : "is still"} ${value} ${color}`);
    },
  });

  covarRoute("change-missing", {
    axis: true, parameters: [nameParam, colorParam], errors: ["UNKNOWN_COVARIATE", "BAD_COLOR_MAP"],
    sideEffects: editsMap, normalize: normalizeColor,
    description: "Replace the color for missing covariate data.",
    preconditions: validPalette,
    execute(map, { axis, covariateName, color }, output) {
      const palette = colorMap(map, axis, covariateName);
      if (palette.missing === color) return;
      palette.missing = color;
      map.setUnAppliedChanges(true);
      output.write(`Updated ${axis} ${covariateName} missing color to ${color}`);
    },
  });

  function flag(name, option, description) {
    return { name, option, schema: { type: "boolean" }, description };
  }
  const valueParameters = [
    flag("all", "--all", "Edit all non-gap positions instead of using the viewer's current selection."),
    flag("rowAxis", "--row", "Choose the row covariate."),
    flag("columnAxis", "--column", "Choose the column covariate."),
    { name: "axis", option: "--axis", metavar: "axis", schema: { type: "string", enum: axes }, description: "Choose one axis instead of using --row or --column." },
    nameParam,
    { name: "value", metavar: "value", required: true, schema: scalar, description: "A category or finite number. Only set accepts a missing value." },
  ];
  const operations = {
    set: { description: "Set all or selected covariate values.", apply: (_old, value) => value },
    add: { description: "Add a finite number to all or selected continuous values, leaving missing entries alone.", apply: (old, value) => old + value },
    scale: { description: "Multiply all or selected continuous values by a finite number, leaving missing entries alone.", apply: (old, value) => old * value },
  };

  function isMissing(value) {
    // Continuous data uses the generator's ImportConstants.NA_VALUES vocabulary.
    return value == null || Number.isNaN(value) || (typeof value === "string" && /^(?:NA|N\/A|NAN|NULL|-|\?)?$/i.test(value.trim()));
  }

  for (const [subCommand, { description, apply }] of Object.entries(operations)) {
    const set = subCommand === "set";
    covarRoute(subCommand, {
      parameters: valueParameters, description, sideEffects: editsMap,
      errors: [...axisLookups, "NO_SELECTION", "INDEX_OUT_OF_RANGE", "INVALID_VALUE"],
      preconditions: [
        "The named covariate exists on the selected axis or is unique across axes if no axis is supplied.",
        "Without --all, the viewer has selected indices on the target axis.",
        ...(set ? [] : ["The covariate is continuous."]),
      ],
      normalize(args) {
        if (Number(Boolean(args.axis)) + Number(Boolean(args.rowAxis)) + Number(Boolean(args.columnAxis)) > 1) {
          fail("INVALID_ARGUMENTS", "Use at most one of --axis, --row or --column.");
        }
        normalizeScalar(args.value, "value", set);
        return args;
      },
      execute(map, { axis, rowAxis, columnAxis, all, covariateName, value }) {
        const [target, covariate] = lookup(map, covariateName, axis ?? (rowAxis ? "row" : columnAxis ? "column" : undefined));
        const palette = covariate.color_map;
        const discrete = palette.type === "discrete";
        if (discrete) {
          if (!set) fail("INVALID_VALUE", "Arithmetic requires a continuous covariate.");
          rejectCut(value, "INVALID_VALUE");
          if (value !== "") {
            value = palette.thresholds.find(category => String(category) === String(value));
            if (value === undefined) fail("INVALID_VALUE", "Expected a known discrete category or an empty value.");
          }
        } else if (isMissing(value)) {
          if (!set) fail("INVALID_VALUE", "Arithmetic requires a finite operand.");
          value = "NA";
        } else {
          value = Number(value);
          if (!Number.isFinite(value)) fail("INVALID_VALUE", "Expected a finite continuous value.");
        }
        const data = map.getAxisCovariateData(target)[covariateName];
        const { values, svalues } = data;
        const positions = all ? Array.from(values.keys()) : SRCHSTATE.getAxisSearchResults(target).map(index => index - 1);
        if (!all && !positions.length) fail("NO_SELECTION", `No ${target} labels selected.`);
        // Compute all values before any write so invalid positions or an
        // overflow cannot leave a partially edited covariate.
        const edited = positions.map(index => {
          if (!Number.isInteger(index) || index < 0 || index >= values.length) {
            fail("INDEX_OUT_OF_RANGE", `Selection index ${index} is outside the ${target} covariate.`);
          }
          const old = values[index];
          // A cut marks a structural axis gap, not a missing datum that set can replace.
          if (old === cut) return old;
          if (set) return unchangedNumber(old, value) ? old : value;
          if (isMissing(old)) return old;
          const result = apply(Number(old), value);
          if (!Number.isFinite(result)) fail("INVALID_VALUE", `Arithmetic at index ${index} would produce a non-finite value.`);
          return unchangedNumber(old, result) ? old : result;
        });
        if (!positions.some((index, offset) => !Object.is(values[index], edited[offset]))) return;
        // Finish summary derivation before publishing any part of the edit.
        const nextValues = values.slice();
        positions.forEach((index, offset) => { nextValues[index] = edited[offset]; });
        const nextSummary = svalues == null ? null : map.computeCovariateSummary(target, nextValues, palette.type);
        data.values = nextValues;
        if (nextSummary !== null) data.svalues = nextSummary;
        map.setUnAppliedChanges(true);

        function unchangedNumber(previous, next) {
          // A number already stored as a string need not be rewritten.
          return !discrete && typeof next === "number" && typeof previous === "string" &&
            !isMissing(previous) && Object.is(Number(previous), next);
        }
      },
    });
  }
})();
