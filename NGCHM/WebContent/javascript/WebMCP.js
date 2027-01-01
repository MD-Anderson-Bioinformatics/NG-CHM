(function () {
  "use strict";
  NgChm.markFile();

  const EXEC = NgChm.importNS("NgChm.EXEC");
  const PARSER = NgChm.importNS("NgChm.Parser");
  const UTIL = NgChm.importNS("NgChm.UTIL");

  if (window !== window.top || new URLSearchParams(location.search).get("webmcp") !== "1") return;

  // WebMCP has its own exposure policy. Do not publish the complete viewer
  // catalog or dispatch arbitrary commands, even when they claim to be read-only.
  const commandName = "heatmap";
  const leafNames = ["list", "info", "get-label-types", "get-labels"];

  try {
    const context = document.modelContext;
    if (typeof context?.registerTool !== "function") return;

    const routes = UTIL.getCommand(commandName)?.routes;
    const exposed = new Map();
    for (const leaf of leafNames) {
      const route = routes?.get(leaf);
      if (route?.contract?.sideEffects?.readOnly !== true || route.contract.sideEffects.changesViewerState !== false) {
        throw new Error("Expected a read-only built-in heatmap route.");
      }
      exposed.set(leaf, route);
      for (const alias of route.contract.aliases ?? []) exposed.set(alias, route);
    }

    const selector = { type: "string", enum: [...exposed.keys()] };
    const commandSelector = { const: commandName };
    const string = { type: "string" };
    const inputSchema = object({ command: { oneOf: [
      { type: "string", minLength: 1 },
      { type: "array", minItems: 2, prefixItems: [commandSelector, selector], items: string },
      object({ command: commandSelector, arguments: { oneOf: [...exposed].map(([name, route]) => {
        const properties = { subCommand: { const: name } };
        const optional = [];
        for (const argument of route.contract.arguments) {
          properties[argument.name] = { ...argument.schema, description: argument.description };
          if (!argument.required) optional.push(argument.name);
        }
        return object(properties, optional);
      }) } }),
    ] } });
    const outputSchema = { type: "object", oneOf: [
      object({ status: { const: "success" }, result: { anyOf: leafNames.map(name => exposed.get(name).contract.result) } }),
      object({ status: { const: "error" }, error: object({ code: string, message: string }) }),
    ] };

    const pending = Promise.resolve(context.registerTool({
      name: "ng-chm-viewer-command",
      description: `Read the current NG-CHM viewer using heatmap ${leafNames.join(", ")} (show aliases info). Use command text, tokens, or named arguments. No other commands are available through this tool.`,
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      execute(input) {
        return execute(input, exposed);
      },
    })).catch(warnRegistration);
    context.waitForToolsUntil?.(pending);
  } catch {
    warnRegistration();
  }

  function object(properties, optional = []) {
    return { type: "object", properties, required: Object.keys(properties).filter(key => !optional.includes(key)), additionalProperties: false };
  }

  function isRecord(value) {
    if (!value || typeof value !== "object") return false;
    const prototype = Object.getPrototypeOf(value);
    return prototype === null || Object.getPrototypeOf(prototype) === null;
  }

  function failure(code, message) {
    return { status: "error", error: { code, message } };
  }

  function warnRegistration() {
    console.warn("NG-CHM WebMCP: tool registration failed.");
  }

  function execute(input, exposed) {
    const invalid = () => failure("INVALID_ARGUMENTS", "Expected a command as text, a token array, or an object with named arguments.");
    const denied = () => failure("COMMAND_NOT_EXPOSED", "Only the advertised read-only heatmap commands are available through WebMCP.");
    if (!isRecord(input) || !Object.hasOwn(input, "command") || Object.keys(input).length !== 1) return invalid();
    let request = input.command;
    if (typeof request === "string") {
      try {
        request = PARSER.parseCommand(request);
      } catch (error) {
        return failure("PARSE_ERROR", String(error));
      }
    }

    let command, leaf;
    if (Array.isArray(request)) {
      request = [...request];
      if (request.length < 2 || !request.every(token => typeof token === "string")) return invalid();
      [command, leaf] = request;
    } else {
      if (!isRecord(request) || !Object.hasOwn(request, "command") || !Object.hasOwn(request, "arguments") ||
          Object.keys(request).length !== 2 || !isRecord(request.arguments) ||
          !Object.hasOwn(request.arguments, "subCommand") || Object.hasOwn(request.arguments, "tokens") ||
          typeof request.command !== "string" || typeof request.arguments.subCommand !== "string") return invalid();
      command = request.command;
      leaf = request.arguments.subCommand;
    }
    // Gate before entering even the parser/middleware of an unexposed route.
    const route = exposed.get(leaf);
    if (command !== commandName || !route || UTIL.getCommand(command)?.routes?.get(leaf) !== route) return denied();

    // Every exposed route is a heatmap leaf; its arguments follow the leaf token.
    if (Array.isArray(request) && EXEC.requestsRouteHelp(request.slice(1), route, 1, true)) return denied();

    const result = EXEC.execCommand(request);
    return result.status === "success" ? { status: "success", result: result.result } : { status: "error", error: result.error };
  }
})();
