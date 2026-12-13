/**********************************************************************************
 * COLOR PALETTE MANAGER:  Manage color palettes.
 **********************************************************************************/
(function () {
  "use strict";
  NgChm.markFile();

  // Define the NgChm Color Palettes namespace.
  const PALETTES = NgChm.createNS("NgChm.PALETTES");
  PALETTES.addPredefinedPalettes = addPredefinedPalettes; // Export this function.

  // Import other namespaces we need.
  const UTIL = NgChm.importNS("NgChm.UTIL");
  const EXEC = NgChm.importNS("NgChm.EXEC");

  const presetPalettes = new Map();

  presetPalettes.set("continuous", [
    new ColorPreset({
      name: "Blue Red",
      colors: ["#0000FF", "#FFFFFF", "#FF0000"],
      missing: "#000000"
    }),
    new ColorPreset({
      name: "Green Red",
      colors: ["#00FF00", "#000000", "#FF0000"],
      missing: "#ffffff"
    }),
    new ColorPreset({
      name: "Rainbow",
      colors: ["#FF0000", "#FF8000", "#FFFF00", "#00FF00", "#0000FF", "#FF00FF"],
      missing: "#000000"
    }),
    new ColorPreset({
      name: "Greyscale",
      colors: ["#FFFFFF", "#000000"],
      missing: "#FF0000"
    }),
    new ColorPreset({
      name: "Heat",
      colors: [
        [0, 100, 100],
        [60, 100, 100],
        [60, 0, 100]
      ].map((hsv) => UTIL.hsvToRgb.apply(null, hsv)),
      missing: "#000000"
    }),
    new ColorPreset({
      name: "Heat 2",
      colors: [
        [0, 100, 0],
        [0, 100, 100],
        [60, 100, 100],
        [60, 0, 100]
      ].map((hsv) => UTIL.hsvToRgb.apply(null, hsv)),
      missing: "#00ffff"
    })
  ]);
  presetPalettes.set("discrete", [
    new ColorPreset({
      name: "Palette 1",
      colors: [
        "#1f77b4",
        "#ff7f0e",
        "#2ca02c",
        "#d62728",
        "#9467bd",
        "#8c564b",
        "#e377c2",
        "#7f7f7f",
        "#bcbd22",
        "#17becf"
      ],
      missing: "#ffffff"
    }),
    new ColorPreset({
      name: "Palette 2",
      colors: [
        "#1f77b4",
        "#aec7e8",
        "#ff7f0e",
        "#ffbb78",
        "#2ca02c",
        "#98df8a",
        "#d62728",
        "#ff9896",
        "#9467bd",
        "#c5b0d5",
        "#8c564b",
        "#c49c94",
        "#e377c2",
        "#f7b6d2",
        "#7f7f7f",
        "#c7c7c7",
        "#bcbd22",
        "#dbdb8d",
        "#17becf",
        "#9edae5"
      ],
      missing: "#ffffff"
    }),
    new ColorPreset({
      name: "Palette 3",
      colors: [
        "#393b79",
        "#637939",
        "#8c6d31",
        "#843c39",
        "#7b4173",
        "#5254a3",
        "#8ca252",
        "#bd9e39",
        "#ad494a",
        "#a55194",
        "#6b6ecf",
        "#b5cf6b",
        "#e7ba52",
        "#d6616b",
        "#ce6dbd",
        "#9c9ede",
        "#cedb9c",
        "#e7cb94",
        "#e7969c",
        "#de9ed6"
      ],
      missing: "#ffffff"
    }),
    new ColorPreset({
      name: "Greyscale",
      colors: [ "#ffffff", "#555555" ],
      missing: "#ff0000",
      interpolation: "ramp"
    }),
    new ColorPreset({
      name: "Cyan Yellow",
      colors: new Array(121).fill(0).map((v, idx) => UTIL.hsvToRgb(180 - idx, 80, 80)),
      missing: "#000000",
      interpolation: "spread"
    }),
    new ColorPreset({
      name: "Green Magenta",
      colors: [
        [100, 100, 100],
        [200, 10, 100],
        [300, 100, 100]
      ].map((hsv) => UTIL.hsvToRgb.apply(null, hsv)),
      missing: "#000000",
      interpolation: "ramp"
    })
  ]);

  function ColorPreset(props) {
    this.name = props.name;
    this.colors = props.colors;
    this.missing = props.missing || "#000000";
    this.interpolation = props.interpolation || "cycle";
  }
  // Return an array of n colors.
  ColorPreset.prototype.getColorArray = function getColorArray(n) {
    const colors = [];
    if (this.interpolation == "spread") {
      // Pick colors evenly from preset.
      for (const idx of UTIL.pick(n, this.colors.length)) {
        colors.push(this.colors[idx]);
      }
    } else if (this.interpolation == "ramp") {
      for (let j = 0; j < n; j++) {
        const posn = (j / (n - 1)) * (this.colors.length - 1);
        const idx = Math.floor(posn);
        if (idx == this.colors.length - 1) {
          colors.push(this.colors[idx]);
        } else {
          const c1 = this.colors[idx];
          const c2 = this.colors[idx + 1];
          colors.push(UTIL.blendTwoColors(c1, c2, posn - idx));
        }
      }
    } else {
      // Pick colors sequentially from preset.
      // If more than the number of predefined colors, we just cycle back (for now).
      for (let j = 0; j < n; j++) {
        colors.push(this.colors[j % this.colors.length]);
      }
    }
    return colors;
  };

  // Add the predefined color schemes put here
  // colorMapAxis: "row" or "col".
  // colorMapType: "discrete" or "continuous".
  function addPredefinedPalettes(prefTable, key, clickHandler, colorMapAxis, colorMapType) {
    prefTable.addRow(["Choose a pre-defined color palette:"], { underline: true });
    prefTable.addBlankSpace();
    prefTable.addIndent();

    // Iterate over the palette definitions.
    // Add rows of at most three palettes per row.
    const presets = [];
    const names = [];
    for (const preset of presetPalettes.get(colorMapType)) {
      presets.push(genPreset(key, clickHandler, preset, colorMapAxis, colorMapType));
      const label = document.createElement("b");
      label.textContent = `\u00a0${preset.name}`;
      names.push(label);
      if (names.length == 3) {
        prefTable.addRow(presets.slice());
        prefTable.addRow(names.slice(), { fontWeight: "bold" });
        presets.length = 0;
        names.length = 0;
      }
    }
    if (names.length > 0) {
      prefTable.addRow(presets.slice());
      prefTable.addRow(names.slice(), { fontWeight: "bold" });
    }
    prefTable.popIndent();
  }

  /* Generate a color scheme preset element.
   * It consists of a gradient bar for the colors in the color scheme
   * followed by a box containing the color for missing values.
   * When clicked, the layer (based on key, axis, and mapType) breaks
   * are set to those of the preset.
   *
   * A unique id is assigned to each new preset to assist automated tests.
   */
  var presetId = 0;
  function genPreset(key, clickHandler, preset, axis, mapType) {
    ++presetId;
    const gradient = "linear-gradient(to right, " + preset.colors.join(", ") + ")";
    const onclick = genHandler(key, preset, axis, mapType);
    const colorsEl = UTIL.newElement(
      "DIV.presetPalette",
      { id: "preset" + presetId, style: { background: gradient } },
      null,
      function (el) {
        el.onclick = onclick;
        return el;
      }
    );
    const missingEl = UTIL.newElement(
      "DIV.presetPaletteMissingColor",
      { style: { background: preset.missing } },
      null,
      function (el) {
        el.onclick = onclick;
        return el;
      }
    );
    return UTIL.newElement("DIV", { style: { display: "flex" } }, [colorsEl, missingEl]);

    // Helper function.
    // Return a clickHandler that has access to the
    // specified parameters.
    function genHandler(key, preset, axis, mapType) {
      return function () {
        clickHandler(key, preset, axis, mapType);
      };
    }

  }

  // The command engine always provides an output facade, even with no sink.
  // Keep palette lookup independent of output, and preserve legacy null on
  // missing getter results while reporting one structured error.
  const readOnly = { readOnly: true, changesViewerState: false, emitsEvents: [] };
  const changesPalettes = { readOnly: false, changesViewerState: true, emitsEvents: [] };
  const types = ["discrete", "continuous"];
  const colorSchema = { type: "string", minLength: 7, maxLength: 7, pattern: "^#[0-9A-Fa-f]{6}$" };
  const colorArray = { type: "array", items: colorSchema };
  const presetFields = [
    {
      name: "datatype", metavar: "datatype", required: true,
      schema: { type: "string", enum: types }, description: "Discrete or continuous (unambiguous prefixes accepted).",
    },
    {
      name: "name", metavar: "name", required: true,
      schema: { type: "string", minLength: 1 }, description: "The exact, non-empty palette preset name.",
    },
  ];

  function presetRoute(subCommand, {
    description, result = null, sideEffects = readOnly, fields = [], requiresPreset = true, examples = [], execute,
  }) {
    const specs = subCommand === "list" ? [] : [...presetFields, ...fields];
    const names = new Set(specs.map(spec => spec.name));
    EXEC.registerRoute("preset", {
      acceptLegacyTokens: true,
      groupDescription: "Inspect or edit the viewer's color palette presets.",
      metadata: {
        description, result, sideEffects, examples,
        arguments: specs.map(spec => spec.name === "datatype" ? EXEC.withPrefixEnum(spec) : spec),
        preconditions: requiresPreset ? ["The named preset exists in the specified datatype."] : [],
        errors: requiresPreset ? ["INVALID_ARGUMENTS", "UNKNOWN_PRESET"] : ["INVALID_ARGUMENTS"],
      },
      parse(tokens) {
        const args = {};
        if (specs.length && tokens[0] === "--") tokens.shift();
        for (const spec of specs) {
          if (!tokens.length) break;
          args[spec.name] = spec.variadic ? tokens.splice(0) : tokens.shift();
        }
        if (tokens.length) invalid("Unexpected preset command arguments.");
        return args;
      },
      middleware: [args => {
        if (Object.keys(args).some(key => !names.has(key))) invalid("Unexpected preset command arguments.");
        for (const name of names) {
          if (!Object.hasOwn(args, name)) invalid(`Missing ${name}.`);
        }
        if (specs.length) {
          if (typeof args.datatype !== "string") invalid("Expected a datatype: discrete or continuous.");
          args.datatype = EXEC.mustMatch(args.datatype, types);
          if (typeof args.name !== "string" || !args.name.length) invalid("Expected a non-empty preset name.");
        }
        if (names.has("color")) validateColor(args.color);
        if (names.has("colors")) {
          if (!Array.isArray(args.colors) || args.colors.length < 2) invalid("At least two colors are required.");
          for (const color of args.colors) validateColor(color);
        }
        return args;
      }],
      execute,
    }, subCommand);
  }

  function invalid(message) {
    throw new EXEC.CommandError("INVALID_ARGUMENTS", message);
  }

  const hexColor = new RegExp(colorSchema.pattern);
  function validateColor(value) {
    if (typeof value !== "string" || value.length !== 7 || !hexColor.test(value)) {
      invalid("Colors must be six-digit hex strings, for example #ff0000.");
    }
  }

  function unknownPreset(datatype, name) {
    return new EXEC.CommandError("UNKNOWN_PRESET", `${UTIL.toTitleCase(datatype)} preset ${name} does not exist.`);
  }

  function findPreset(datatype, name) {
    return presetPalettes.get(datatype).find(preset => preset.name === name);
  }

  function requirePreset(datatype, name) {
    const preset = findPreset(datatype, name);
    if (!preset) throw unknownPreset(datatype, name);
    return preset;
  }

  presetRoute("list", {
    description: "Print the available color presets and their color counts.",
    requiresPreset: false,
    execute(_args, output) {
      for (const datatype of types) {
        output.write(`${UTIL.toTitleCase(datatype)} presets:`);
        output.write();
        output.indent();
        for (const preset of presetPalettes.get(datatype)) output.write(`${preset.name}: ${preset.colors.length} colors.`);
        output.unindent();
        output.write();
      }
    },
  });

  presetRoute("show", {
    description: "Print a preset's colors and missing color.",
    execute({ datatype, name }, output) {
      const preset = requirePreset(datatype, name);
      output.write(`${preset.name} (${preset.colors.length} colors):`);
      output.write(preset.colors.join(", "));
      output.write(`Missing: ${preset.missing}`);
    },
  });

  function getter(readPreset) {
    return ({ datatype, name }, output) => {
      const preset = findPreset(datatype, name);
      if (preset) return readPreset(preset);
      const error = unknownPreset(datatype, name);
      output.error(error.message, error.code);
      return null;
    };
  }

  presetRoute("get-colors", {
    description: "Return a copy of an existing preset's colors.",
    examples: [{
      text: 'preset get-colors continuous "Blue Red"',
      arguments: { datatype: "continuous", name: "Blue Red" },
      precondition: "The built-in Blue Red preset has not been removed.",
    }],
    result: colorArray,
    execute: getter(preset => preset.colors.slice()),
  });

  presetRoute("get-missing", {
    description: "Return an existing preset's missing color.",
    result: colorSchema,
    execute: getter(preset => preset.missing),
  });

  presetRoute("set-colors", {
    description: "Replace a preset's colors or create an in-memory preset with black as its missing color.",
    fields: [{
      name: "colors", metavar: "color", required: true, variadic: true,
      schema: { ...colorArray, minItems: 2 }, description: "At least two six-digit hex colors (e.g. #ff0000).",
    }],
    requiresPreset: false,
    sideEffects: changesPalettes,
    execute({ datatype, name, colors }, output) {
      const preset = findPreset(datatype, name);
      if (preset) {
        preset.colors = colors;
        output.write(`Replaced colors in ${datatype} preset '${name}'`);
      } else {
        presetPalettes.get(datatype).push(new ColorPreset({ name, colors, missing: "#000000" }));
        output.write(`Added ${datatype} preset '${name}'`);
      }
    },
  });

  presetRoute("set-missing", {
    description: "Replace an existing preset's missing color.",
    fields: [{
      name: "color", metavar: "color", required: true,
      schema: colorSchema, description: "A six-digit hex color (e.g. #ff0000).",
    }],
    sideEffects: changesPalettes,
    execute({ datatype, name, color }, output) {
      requirePreset(datatype, name).missing = color;
      output.write(`Replaced missing color in ${datatype} preset '${name}'`);
    },
  });

  presetRoute("remove", {
    description: "Remove a preset. The legacy removal behavior can also remove following presets of the same datatype.",
    sideEffects: changesPalettes,
    execute({ datatype, name }, output) {
      const presets = presetPalettes.get(datatype);
      const index = presets.findIndex(preset => preset.name === name);
      if (index < 0) throw unknownPreset(datatype, name);
      presets.splice(index, index + 1); // Existing multi-delete defect is tracked separately.
      output.write(`Removed ${datatype} preset '${name}'`);
    },
  });
})();
