(function () {
  "use strict";
  NgChm.markFile();

  const CM = NgChm.importNS("NgChm.CM");
  const EXEC = NgChm.importNS("NgChm.EXEC");
  const UTIL = NgChm.importNS("NgChm.UTIL");
  const name = "*metadata";
  const schemaVersion = 1;
  const execution = "synchronous";

  const commonErrors = {
    INVALID_COMMAND: "No valid command name was supplied.",
    PARSE_ERROR: "Command text could not be tokenized.",
    INVALID_OPTIONS: "Invalid execution options or output sink.",
    UNKNOWN_COMMAND: "The command name was not registered.",
    UNKNOWN_SUBCOMMAND: "The subcommand selector was not registered in that group.",
    INVALID_ARGUMENTS: "The command input or arguments were invalid.",
    EXECUTION_ERROR: "A command callback failed unexpectedly.",
    ASYNC_UNSUPPORTED: "A callback returned a promise instead of finishing synchronously.",
    OUTPUT_ERROR: "An output callback failed; an executed command was not rolled back.",
  };

  const string = { type: "string", minLength: 1 };
  const boolean = { type: "boolean" };
  const array = items => ({ type: "array", items });
  const strings = array(string);
  const object = (properties, optional = []) => ({
    type: "object",
    required: Object.keys(properties).filter(key => !optional.includes(key)),
    properties,
    additionalProperties: false,
  });
  const errorSchema = object({ code: string, message: { type: "string" } });
  const argument = object({
    name: string,
    description: string,
    option: string,
    metavar: string,
    required: boolean,
    variadic: boolean,
    schema: { type: ["object", "boolean"] },
  }, ["option", "metavar", "required", "variadic"]);
  const example = object({
    text: string,
    tokens: { ...array({ type: "string" }), minItems: 1 },
    object: object({ command: string, arguments: { type: "object" } }),
    precondition: string,
  }, ["precondition"]);
  const leaf = {
    description: string,
    usage: string,
    aliases: strings,
    arguments: array(argument),
    // Null describes an undefined raw result, not a JSON null payload.
    result: { type: ["object", "boolean", "null"] },
    errors: strings,
    preconditions: strings,
    sideEffects: object({ readOnly: boolean, changesViewerState: boolean, emitsEvents: strings }),
    examples: array(example),
  };
  const subCommand = object({ subCommand: string, ...leaf }, ["aliases"]);
  const group = object({
    command: string,
    description: string,
    subCommands: { ...array(subCommand), minItems: 1 },
  });
  const standalone = object({ command: string, ...leaf }, ["aliases"]);
  const catalogSchema = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    ...object({
      name: { const: name },
      kind: { const: "command-group" },
      version: string,
      schemaVersion: { const: schemaVersion },
      execution: { const: execution },
      description: string,
      commonErrors: { type: "object", additionalProperties: string },
      errorSchema: { type: "object" },
      commands: { ...array({ oneOf: [group, standalone] }), minItems: 1 },
    }),
  };

  EXEC.registerRoute(name, {
    metadata: {
      description: "Return the viewer's built-in command catalog.",
      arguments: [],
      result: catalogSchema,
      errors: ["INVALID_ARGUMENTS"],
      preconditions: [],
      sideEffects: { readOnly: true, changesViewerState: false, emitsEvents: [] },
      examples: [{ text: name }],
    },
    execute() {
      const commands = [];
      for (const command of UTIL.cmdRegistry.keys()) {
        const descriptor = EXEC.getRouteMetadata(command, builtInRoutes);
        if (descriptor) commands.push(descriptor);
      }
      return {
        name,
        kind: "command-group",
        version: CM.version,
        schemaVersion,
        execution,
        description: "Built-in commands registered by this NG-CHM viewer.",
        commonErrors: { ...commonErrors },
        errorSchema: structuredClone(errorSchema),
        commands,
      };
    },
  });

  // Keep the live registry authoritative, but don't publish routes added by
  // customization, even when they extend a built-in command group.
  const builtInRoutes = new WeakSet();
  for (const { routes } of UTIL.cmdRegistry.values()) {
    if (routes) for (const route of routes.values()) builtInRoutes.add(route);
  }
})();
