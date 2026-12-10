(function () {
  "use strict";
  NgChm.markFile();

  // Define Namespace for executing commands.
  const EXEC = NgChm.createNS("NgChm.EXEC");

  const UTIL = NgChm.importNS("NgChm.UTIL");
  const PARSER = NgChm.importNS("NgChm.Parser");

  class CommandError extends Error {
    constructor(code, message) {
      super(message);
      this.code = code;
    }
  }
  EXEC.CommandError = CommandError;

  // New-style routes separate input-only middleware from execution. Keep both
  // kinds of command in the same registry so help can see both during migration.
  EXEC.registerRoute = function registerRoute(command, {
    parse = noArguments, middleware = [], execute, help, metadata, acceptLegacyTokens = false,
  }, subCommand = "") {
    if (!isSelector(command) || (subCommand !== "" && !isSelector(subCommand))) {
      throw new TypeError("A route needs a non-empty command name and valid subcommand selector.");
    }
    const contract = metadata === undefined ? undefined : structuredClone(metadata);
    const aliases = contract?.aliases ?? [];
    if (!Array.isArray(aliases) || aliases.some(alias => !subCommand || !isSelector(alias)) ||
        new Set([subCommand, ...aliases]).size !== aliases.length + 1) {
      throw new TypeError("Invalid route aliases.");
    }
    const registered = UTIL.getCommand(command);
    if (registered && (!registered.routes || registered.routes.has("") || !subCommand ||
        [subCommand, ...aliases].some(name => registered.routes.has(name)))) {
      throw new Error(`Duplicate or conflicting command route: ${command} ${subCommand}`.trim());
    }
    const validators = [...middleware];
    if (![parse, execute, ...validators, ...(help === undefined ? [] : [help])].every(isSyncFunction)) {
      throw new TypeError("Route parsing, middleware, execution and help must be synchronous functions.");
    }
    const entry = registered || { routes: new Map() };
    const route = { subCommand, parse, middleware: validators, execute, help, contract };
    for (const name of [subCommand, ...aliases]) entry.routes.set(name, route);
    if (acceptLegacyTokens) entry.acceptLegacyTokens = true;
    if (!registered) UTIL.cmdRegistry.set(command, entry);
  };

  // Discovery for migrated routes only; do not publish a partial global catalog.
  EXEC.getRouteMetadata = function getRouteMetadata(command) {
    const routes = UTIL.getCommand(command)?.routes;
    if (!routes) return undefined;
    const standalone = routes.get("");
    if (standalone) return standalone.contract && { command, ...structuredClone(standalone.contract) };
    const subCommands = Array.from(routes, ([name, route]) =>
      name === route.subCommand && route.contract
        ? { subCommand: name, ...structuredClone(route.contract) }
        : null,
    ).filter(Boolean);
    return subCommands.length ? { command, subCommands } : undefined;
  };

  // Synchronous engine. The envelope is separate from the legacy raw result.
  EXEC.execCommand = function execCommand(input, options = {}) {
    const response = { input: {}, result: undefined, status: "error" };
    let sink = commandOutput(null, response);
    let output, showResult, parseOnly;
    try {
      ({ output, showResult, parseOnly } = executionOptions(options));
      if (!parseOnly && output) sink = commandOutput(output, response);
      let { command, tokens, arguments: inputArgs } = normalizeInput(input);
      let entry = UTIL.getCommand(command);
      if (!entry) throw new CommandError("UNKNOWN_COMMAND", `Unknown command: ${command}`);
      if (entry.acceptLegacyTokens && !tokens && Object.hasOwn(inputArgs, "tokens")) {
        tokens = readLegacyTokens(inputArgs);
      }
      if (entry.routes && tokens) {
        const grouped = !entry.routes.has("");
        const subCommand = grouped && tokens[0] !== "--help" ? tokens[0] : "";
        if (requestsRouteHelp(tokens, entry.routes.get(subCommand), subCommand ? 1 : 0, grouped)) {
          tokens = subCommand ? [command, subCommand] : [command];
          command = "help";
          entry = UTIL.getCommand(command);
        }
      }
      if (entry.routes) {
        const { route, subCommand, args } = prepareRoute(entry.routes, command, tokens, inputArgs);
        const canonicalArgs = structuredClone(args);
        response.input.inputJSON = { command, arguments: subCommand ? { ...canonicalArgs, subCommand } : canonicalArgs };
        if (!parseOnly) response.result = callSynchronous(route.execute, args, sink);
      } else {
        tokens = tokens || readLegacyTokens(inputArgs);
        response.input.inputJSON = { command, arguments: { tokens } };
        if (parseOnly) {
          if (command === "help") resolveHelpTarget(tokens);
          else checkLegacySelector(command, entry.subCommands, tokens);
        } else {
          response.result = executeLegacy(entry, command, tokens, sink);
        }
      }
      if (!parseOnly && output && showResult && response.result !== undefined) writeResult(response.result, sink);
    } catch (error) {
      const failure = commandFailure(error);
      sink.error(failure.message, failure.code);
      if (!parseOnly && output && failure.code === "UNKNOWN_COMMAND") writeKnownCommands(sink);
    } finally {
      if (sink.close() && !response.error) {
        response.error = { code: "OUTPUT_ERROR", message: "Command output failed." };
      }
    }
    response.status = response.error ? "error" : parseOnly ? "parsed" : "success";
    return response;
  };

  function executionOptions(options) {
    if (!isRecord(options)) throw new CommandError("INVALID_OPTIONS", "Expected a command options object.");
    const { output = null, showResult = true, parseOnly = false } = options;
    if (typeof parseOnly !== "boolean" || typeof showResult !== "boolean") {
      throw new CommandError("INVALID_OPTIONS", "parseOnly and showResult must be booleans.");
    }
    if (!parseOnly && output !== null && !["write", "error", "indent", "unindent"].every(key => typeof output?.[key] === "function")) {
      throw new CommandError("INVALID_OPTIONS", "Expected a command output sink.");
    }
    return { output, showResult, parseOnly };
  }

  // Options with a metavar take one value. Skip it even when it looks
  // like help flags or the end-of-options marker.
  function requestsRouteHelp(tokens, route, firstArgument, grouped) {
    const args = route?.contract?.arguments ?? [];
    for (let i = firstArgument; i < tokens.length; i++) {
      const token = tokens[i];
      if (token === "--") return false;
      if (args.some(arg => arg.option === token && arg.metavar)) {
        i++;
      } else if (token === "--help" && (i === tokens.length - 1 || (grouped && i === firstArgument))) {
        return true;
      }
    }
    return false;
  }

  function prepareRoute(routes, command, tokens, inputArgs) {
    const grouped = !routes.has("");
    const subCommand = grouped ? (tokens ? tokens.shift() : inputArgs.subCommand) : "";
    if (grouped && !isSelector(subCommand)) {
      throw new CommandError("INVALID_ARGUMENTS", `${command}: a subcommand is required.`);
    }
    const route = routes.get(subCommand);
    if (!route) throw new CommandError("UNKNOWN_SUBCOMMAND", `${command} ${subCommand}: unknown subcommand.`);
    let args = tokens ? requireArguments(callSynchronous(route.parse, tokens)) : inputArgs;
    if (!tokens && grouped) delete args.subCommand;
    if (route.parse === noArguments && route.middleware.length === 0) noArguments(Object.keys(args));
    for (const validate of route.middleware) args = requireArguments(callSynchronous(validate, args));
    return { route, subCommand: route.subCommand, args };
  }

  // Temporary bridge: unmigrated commands use their existing positional syntax,
  // including the subcommand token. Their middleware may mix validation with
  // execution, so parseOnly checks the selector but never enters that pipeline.
  function readLegacyTokens(args) {
    if (Object.keys(args).length === 0) return [];
    if (Object.keys(args).length !== 1 || !Object.hasOwn(args, "tokens") ||
        !Array.isArray(args.tokens) || ![...args.tokens].every(token => typeof token === "string")) {
      throw new CommandError("INVALID_ARGUMENTS", "Legacy commands expect arguments.tokens to be an array of strings.");
    }
    return args.tokens;
  }

  function checkLegacySelector(command, subCommands, tokens) {
    if (!subCommands || tokens[0] === "--help") return;
    if (!isSelector(tokens[0]) || tokens[0].startsWith("--")) {
      throw new CommandError("INVALID_ARGUMENTS", `${command}: a subcommand is required.`);
    }
    if (!subCommands.has(tokens[0])) {
      throw new CommandError("UNKNOWN_SUBCOMMAND", `${command} ${tokens[0]}: unknown subcommand.`);
    }
  }

  function commandFailure(error) {
    if (error instanceof CommandError) return { code: error.code, message: error.message };
    if (typeof error === "string") return { code: "INVALID_ARGUMENTS", message: error };
    return { code: "EXECUTION_ERROR", message: "Command execution failed." };
  }

  function commandOutput(output, response) {
    let depth = 0;
    let failed = false;

    function notify(method, ...args) {
      try {
        output?.[method](...args);
        return true;
      } catch {
        failed = true;
        return false;
      }
    }

    function unindent() {
      if (depth > 0) {
        depth--;
        notify("unindent");
      }
    }

    return {
      write(text) { notify("write", text); },
      error(text, code = "COMMAND_FAILED") {
        if (!response.error) response.error = { code, message: text };
        notify("error", text);
      },
      indent() { if (notify("indent")) depth++; },
      unindent,
      close() {
        while (depth > 0) unindent();
        return failed;
      },
    };
  }

  function writeKnownCommands(output) {
    output.write();
    UTIL.writeKnownCommands({}, { output });
  }

  function writeResult(result, output) {
    const text = JSON.stringify(result, null, 2);
    if (text === undefined) return;
    output.write("Result:");
    for (const line of text.split("\n")) output.write(line);
  }

  function normalizeInput(input) {
    if (typeof input === "string" || Array.isArray(input)) {
      let tokens;
      try {
        tokens = typeof input === "string" ? PARSER.parseCommand(input) : [...input];
      } catch (error) {
        throw new CommandError("PARSE_ERROR", error instanceof Error ? error.message : String(error));
      }
      const command = requireCommand(tokens.shift());
      if (!tokens.every(token => typeof token === "string")) {
        throw new CommandError("INVALID_ARGUMENTS", "Command tokens must be strings.");
      }
      return { command, tokens };
    }
    const command = requireCommand(isRecord(input) && Object.hasOwn(input, "command") && input.command);
    let args = {};
    if (Object.hasOwn(input, "arguments")) {
      const supplied = requireArguments(input.arguments);
      try {
        args = structuredClone(supplied);
      } catch {
        throw new CommandError("INVALID_ARGUMENTS", "Structured command arguments must be cloneable.");
      }
    }
    return { command, arguments: args };
  }

  function requireCommand(command) {
    if (!isSelector(command)) throw new CommandError("INVALID_COMMAND", "Expected a command name.");
    return command;
  }

  function isSelector(value) {
    return typeof value === "string" && value.length > 0 && !/\s/.test(value);
  }

  function isRecord(value) {
    if (value === null || typeof value !== "object") return false;
    const prototype = Object.getPrototypeOf(value);
    return prototype === null || Object.getPrototypeOf(prototype) === null;
  }

  function requireArguments(args) {
    if (!isRecord(args)) throw new CommandError("INVALID_ARGUMENTS", "Expected an arguments object.");
    return args;
  }

  function noArguments(tokens) {
    if (tokens.length) throw new CommandError("INVALID_ARGUMENTS", "Unexpected command arguments.");
    return {};
  }

  function isSyncFunction(fn) {
    return typeof fn === "function" && Object.prototype.toString.call(fn) === "[object Function]";
  }

  function callSynchronous(fn, ...args) {
    const value = fn(...args);
    if (value != null && typeof value.then === "function") {
      Promise.resolve(value).catch(() => {});
      throw new CommandError("ASYNC_UNSUPPORTED", "Command routes must finish synchronously.");
    }
    return value;
  }

  // Raw-value compatibility for linkouts and callers of the previous text runner.
  EXEC.runCommand = function runCommand(input, output, showResult = true) {
    if ((typeof input === "string" && input.trim() === "") || (Array.isArray(input) && input.length === 0)) return;
    return EXEC.execCommand(input, { output, showResult: Boolean(showResult) }).result;
  };

  function executeLegacy(entry, command, tokens, output) {
    const req = { command, args: [...tokens] };
    const res = { output };
    next(entry.route, 0);
    return res.value;

    function next(middleware, index) {
      if (index === 0) middleware = Array.isArray(middleware) ? middleware.flat(Infinity) : [middleware];
      if (index < middleware.length) {
        callSynchronous(middleware[index], req, res, (replacement) => {
          if (replacement) next(replacement, 0);
          else next(middleware, index + 1);
        });
      }
    }
  }

  EXEC.doSubCommand = function doSubCommand (subCommands, helpFn, req, res, next) {
    try {
      req.subcommand = ""; // For error message in catch.
      if (req.args.length == 0) {
        throw `subcommand expected`;
      }
      if (req.args[0] == "--help") {
        return next (helpFn);
      }
      if (req.args[0].substr(0,2) == "--") {
        throw `unexpected option ${req.args[0]}`;
      }
      req.subcommand = req.args.shift();
      if (!subCommands.has(req.subcommand)) {
        throw new CommandError("UNKNOWN_SUBCOMMAND", "unknown subcommand");
      }
      if (req.args.length > 0) {
        if (req.args[0] == "--help" || req.args[req.args.length-1] == "--help") {
          return next (helpFn);
        }
      }
      return next(subCommands.get(req.subcommand).route);
    } catch (error) {
      if (typeof error !== "string" && !(error instanceof CommandError)) throw error;
      const failure = commandFailure(error);
      res.output.error(`${req.command} ${req.subcommand}: ${failure.message}.`, failure.code);
      return next ([].concat(helpFn).concat(helpOptionHelp));
    }
  };

  EXEC.showOptions = function showOptions (route) {
    return function (req, res, next) {
      res.output.write();
      res.output.write("Options:");
      res.output.write();
      res.output.indent();
      next (route);
      res.output.unindent();
    };
  };

  function helpOptionHelp(req,res,next) {
    res.output.write("");
    res.output.write("Append --help to a subcommand for detailed help.");
    next();
  }

  // Returns a function that processes leading options.
  EXEC.genGetOptions = function genGetOptions (...optionsArray) {
    const options = mergeMaps (optionsArray);
    return function (req, res, next) {
      while (req.args.length > 0 && req.args[0].substr(0,2) == "--") {
        if (req.args[0] == "--help") {
          break;
        }
        const arg = req.args.shift();
        if (arg == "--") {
          break;
        }
        if (!options.has(arg)) {
          throw `option ${arg} is not expected here`;
        }
        const opt = options.get(arg);
        if (req.args.length < opt.args) {
          throw `option ${arg} requires ${opt.args} parameter${opt.args>1?"s":""}`;
        }
        if (opt.args == 0) {
          req[opt.field] = true;
        } else if (opt.args == 1) {
          req[opt.field] = req.args.shift();
        } else {
          req[opt.field] = req.args.splice(0,opt.args);
        }
      }
      next();
    }
    // Helper function.
    // Merges an array of maps into a single map.
    // If the same key exists in multiple maps, the result
    // will contain the entry from the last map containing
    // that key.
    function mergeMaps (mapArray) {
      const union = new Map();
      for (const map of mapArray) {
        for (const [ key, value ] of map) {
          union.set (key, value);
        }
      }
      return union;
    }
  }

  // Returns a middleware that outputs a brief listing of the
  // available subcommands.
  EXEC.genSubCommandHelp = function genSubCommandHelp (subCommands) {
    return function subCommandHelp (req, res, next) {
      const output = res.output;
      output.write("");
      const props = subCommands.get (req.subcommand);
      if (props) {
        output.write(`Usage: ${req.command} ${req.subcommand} ${props.synopsis}`);
        output.write();
        if (props.helpRoute) {
          return next (props.helpRoute);
        } else {
          console.log(`Old style help still on ${req.command} ${req.subcommand}`);
          output.write(props.help);
        }
      } else {
        output.write("Usage:");
        output.indent();
        output.write("");
        for (const [name, props] of subCommands) {
          output.write(`${req.command} ${name} ${props.synopsis}`);
        }
        output.unindent();
      }
      next();
    }
  }

  // Middleware that throws an error if there are any parameters left over.
  EXEC.noMoreParams = function noMoreParams(req, res, next) {
    if (req.args.length != 0) {
      throw `excess parameter(s)`;
    }
    next();
  };

  // Middleware that consumes the next arg and sets req.axis to its
  // canonical value.
  const axisNames = [ "row", "column" ];
  EXEC.reqAxis = function reqAxis(req, res, next) {
    if (req.args.length == 0) {
      throw `missing axis parameter`;
    }
    req.axis = EXEC.mustMatch(req.args.shift(), axisNames);
    next();
  };

  // Function that returns the canonical value of param.
  // param must be a unique abbreviation of a string in allowedValues.
  EXEC.mustMatch = function mustMatch(param, allowedValues) {
    const substrs = allowedValues.map((v) => v.substr(0, param.length));
    const numMatches = substrs.filter((v) => v == param).length;
    if (numMatches != 1) {
      throw `parameter '${param}' is not a unique substring of: ${allowedValues.join(", ")}`;
    }
    return allowedValues[substrs.indexOf(param)];
  };

  // Middleware that consumes the next arg and sets req.color to its value.
  EXEC.reqColor = function reqColor(req, res, next) {
    if (req.args.length == 0) {
      throw `missing color parameter`;
    }
    req.color = validateColor(req.args.shift());
    next();
  };

  EXEC.reqColorArray = function reqColorArray (req, res, next) {
    if (req.args.length == 0) {
      throw `missing color parameters`;
    }
    req.colors = [];
    while (req.args.length > 0) {
      req.colors.push (validateColor(req.args.shift()));
    }
    next();
  };

  function validateColor (color) {
    if (color.length != 7 || !/^#[0-9A-Fa-f]*$/.test(color)) {
      throw `the format of color parameter "${color}" is not recognized`;
    }
    return color;
  }

  const dataTypes = [ "discrete", "continuous" ];
  EXEC.reqDataType = function reqDataType (req, res, next) {
    if (req.args.length == 0) {
      throw `missing data type parameter`;
    }
    req.datatype = EXEC.mustMatch(req.args.shift(), dataTypes);
    next();
  };

  EXEC.genRequired = function (name, emptyOK = false) {
    return function getRequired (req, res, next) {
      if (req.args.length == 0) {
        throw `missing ${name} parameter`;
      }
      req[name] = req.args.shift();
      if (!emptyOK) {
        if (req[name].length == 0) {
          throw `${name} parameter cannot be empty`;
        }
      }
      next();
    };
  };

  EXEC.helpDataType = function (req, res, next) {
    res.output.write();
    res.output.write("Datatype must be discrete or continuous.");
    next();
  };

  EXEC.helpColorValue = function (req, res, next) {
    res.output.write();
    res.output.write("Colors must be hex color strings. e.g. #ff0000.");
    next();
  };

  UTIL.registerCommand ("help", helpCommand, helpCommandHelp);

  function helpCommandHelp(req, res) {
    res.output.write("Usage: help [command [subcommand]]");
  }

  function resolveHelpTarget(tokens) {
    if (!tokens.length) return null;
    const [command, subCommand] = tokens;
    const entry = UTIL.getCommand(command);
    if (!entry) throw new CommandError("UNKNOWN_COMMAND", `Unknown command: ${command}`);
    const name = subCommand ? `${command} ${subCommand}` : command;
    const route = entry.routes?.get(subCommand || "");
    if (entry.routes && subCommand && !route) {
      throw new CommandError("UNKNOWN_SUBCOMMAND", `${name}: unknown subcommand.`);
    }
    return { command, entry, route };
  }

  function helpCommand(req, res, next) {
    const output = res.output;
    const target = resolveHelpTarget(req.args);
    if (target) {
      const { command, entry, route } = target;
      req.command = command;
      if (!entry.routes) {
        next(entry.help);
      } else if (!route) {
        output.write("Usage:");
        for (const [subCommand, registered] of entry.routes) {
          if (subCommand === registered.subCommand) output.write(routeUsage(command, registered));
        }
      } else if (route.help) {
        callSynchronous(route.help, output);
      } else {
        output.write(`Usage: ${routeUsage(command, route)}`);
        const contract = route.contract;
        if (contract) {
          output.write(contract.description);
          if (contract.aliases?.length) output.write(`Aliases: ${contract.aliases.join(", ")}`);
          const options = (contract.arguments ?? []).filter(arg => arg.option);
          if (options.length) {
            output.write("Options:");
            for (const arg of options) output.write(`${argumentSyntax(arg)}: ${arg.description}`);
          }
          for (const arg of (contract.arguments ?? []).filter(arg => !arg.option)) {
            output.write(`${arg.metavar}: ${arg.description}`);
          }
        }
      }
      return;
    }
    output.write();
    output.write(`Append the --help flag to a command for help specific to that command.`);
    output.write();
    next(UTIL.writeKnownCommands);
  }

  function routeUsage(command, route) {
    const args = (route.contract?.arguments ?? []).map(arg => {
      const syntax = argumentSyntax(arg);
      return arg.required ? syntax : `[${syntax}]`;
    });
    return [command, route.subCommand, ...args].filter(Boolean).join(" ");
  }

  function argumentSyntax(arg) {
    return [arg.option, arg.metavar, arg.variadic ? "..." : null].filter(Boolean).join(" ");
  }
})();
