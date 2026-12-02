import { readFileSync } from "node:fs";

const { stdin, stdout, stderr } = process;
const upstream = new URL("https://api.openai.com/v1/responses");
const localCoreKey = "host-relay-placeholder";

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const RESERVED_BINDING_NAMES = new Set([
  "true",
  "false",
  "null",
  "undefined",
  "const",
  "let",
  "var",
  "return",
  "await",
  "function",
  "class",
  "new",
  "this",
  "super",
  "import",
  "export",
  "eval",
  "arguments",
]);
const MAX_PARSE_DEPTH = 32;

function cloneStaticValue(value, depth = 0) {
  if (depth > MAX_PARSE_DEPTH) throw new Error("Maximum nesting depth exceeded");
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    return value.map((item) => cloneStaticValue(item, depth + 1));
  }
  const copy = {};
  for (const [key, val] of Object.entries(value)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw new Error(`Forbidden property key: ${key}`);
    }
    Object.defineProperty(copy, key, {
      value: cloneStaticValue(val, depth + 1),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return copy;
}

export function formatWorkspaceParseError(error) {
  const base = "Use text(await workspace({...})) with a single JSON/object request.";
  const raw = error instanceof Error ? error.message : String(error ?? "");
  const sanitized = raw
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[\x00-\x1f\x7f]/g, "")
    .trim()
    .slice(0, 240);
  return sanitized ? `${base} Parse error: ${sanitized}` : base;
}

function isIdentStart(ch) {
  return (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || ch === "_" || ch === "$";
}

function isIdentPart(ch) {
  return isIdentStart(ch) || (ch >= "0" && ch <= "9");
}

function isWhitespace(ch) {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f" || ch === "\v" || ch === "\uFEFF";
}

export function parseWorkspaceSource(source) {
  if (typeof source !== "string") {
    throw new Error("Workspace source must be a string");
  }
  const len = source.length;

  function skipLineComment(pos) {
    while (pos < len && source[pos] !== "\n" && source[pos] !== "\r") pos++;
    return pos;
  }

  function skipBlockComment(pos) {
    pos += 2;
    while (pos + 1 < len) {
      if (source[pos] === "*" && source[pos + 1] === "/") return pos + 2;
      pos++;
    }
    throw new Error("Unterminated block comment");
  }

  function skipQuotedString(pos) {
    const quote = source[pos++];
    while (pos < len) {
      const ch = source[pos++];
      if (ch === quote) return pos;
      if (ch === "\n" || ch === "\r") throw new Error("Unterminated string literal");
      if (ch === "\\") {
        if (pos >= len) throw new Error("Unterminated string escape");
        if (source[pos] === "\r" && source[pos + 1] === "\n") pos += 2;
        else pos++;
      }
    }
    throw new Error("Unterminated string literal");
  }

  function skipTemplateLiteral(pos) {
    pos++;
    while (pos < len) {
      const ch = source[pos++];
      if (ch === "`") return pos;
      if (ch === "\\") {
        if (pos >= len) throw new Error("Unterminated template escape");
        pos++;
      } else if (ch === "$" && source[pos] === "{") {
        pos++;
        let braceDepth = 1;
        while (pos < len && braceDepth > 0) {
          const inner = source[pos];
          if (inner === '"' || inner === "'") {
            pos = skipQuotedString(pos);
          } else if (inner === "`") {
            pos = skipTemplateLiteral(pos);
          } else if (inner === "/" && source[pos + 1] === "/") {
            pos = skipLineComment(pos + 2);
          } else if (inner === "/" && source[pos + 1] === "*") {
            pos = skipBlockComment(pos);
          } else {
            if (inner === "{") braceDepth++;
            else if (inner === "}") braceDepth--;
            pos++;
          }
        }
        if (braceDepth !== 0) throw new Error("Unterminated template expression");
      }
    }
    throw new Error("Unterminated template literal");
  }

  function skipTrivia(pos) {
    while (pos < len) {
      const ch = source[pos];
      if (isWhitespace(ch)) {
        pos++;
      } else if (ch === "/" && source[pos + 1] === "/") {
        pos = skipLineComment(pos + 2);
      } else if (ch === "/" && source[pos + 1] === "*") {
        pos = skipBlockComment(pos);
      } else {
        break;
      }
    }
    return pos;
  }

  // Pass 1: Scan JS tokens outside strings/comments and locate workspace(...) calls.
  const calls = [];
  let scanPos = 0;
  let prevToken = "";
  while (scanPos < len) {
    const ch = source[scanPos];
    if (isWhitespace(ch)) {
      scanPos++;
      continue;
    }
    if (ch === "/" && source[scanPos + 1] === "/") {
      scanPos = skipLineComment(scanPos + 2);
      continue;
    }
    if (ch === "/" && source[scanPos + 1] === "*") {
      scanPos = skipBlockComment(scanPos);
      continue;
    }
    if (ch === '"' || ch === "'") {
      scanPos = skipQuotedString(scanPos);
      prevToken = "string";
      continue;
    }
    if (ch === "`") {
      scanPos = skipTemplateLiteral(scanPos);
      prevToken = "template";
      continue;
    }
    if (isIdentStart(ch)) {
      const start = scanPos++;
      while (scanPos < len && isIdentPart(source[scanPos])) scanPos++;
      const ident = source.slice(start, scanPos);
      if (ident === "workspace" && prevToken !== "." && prevToken !== "?.") {
        const afterIdent = skipTrivia(scanPos);
        if (afterIdent < len && source[afterIdent] === "(") {
          calls.push({ identStart: start, argStart: afterIdent + 1 });
        }
      }
      prevToken = "ident";
      continue;
    }
    if (ch === "?" && source[scanPos + 1] === ".") {
      prevToken = "?.";
      scanPos += 2;
      continue;
    }
    prevToken = ch;
    scanPos++;
  }

  if (calls.length !== 1) {
    throw new Error(`Expected exactly 1 workspace(...) call, found ${calls.length}`);
  }

  // Pass 2: Recursive-descent zero-eval parser for static bindings and the single workspace() argument.
  const { identStart: callIdentStart, argStart } = calls[0];
  const bindings = Object.create(null);
  let currentlyInitializing = null;
  let i = 0;

  function skipWS() {
    i = skipTrivia(i);
  }

  function resolveBinding(name) {
    if (name === currentlyInitializing) {
      throw new Error(`Circular binding reference is not allowed: ${name}`);
    }
    if (!Object.prototype.hasOwnProperty.call(bindings, name)) {
      throw new Error(`Dynamic identifier value is not allowed: ${name}`);
    }
    return bindings[name];
  }

  function isWorkspaceCallStart(pos) {
    let p = skipTrivia(pos);
    while (p < callIdentStart) {
      if (source[p] === "(") {
        p = skipTrivia(p + 1);
        continue;
      }
      if (isIdentStart(source[p])) {
        const start = p++;
        while (p < len && isIdentPart(source[p])) p++;
        const tok = source.slice(start, p);
        if (tok === "return" || tok === "await") {
          p = skipTrivia(p);
          continue;
        }
        if (tok === "text") {
          p = skipTrivia(p);
          if (p < callIdentStart && source[p] === "(") {
            p = skipTrivia(p + 1);
            continue;
          }
        }
      }
      return false;
    }
    return p === callIdentStart;
  }

  function parseIdentifier() {
    if (i >= len || !isIdentStart(source[i])) {
      throw new Error("Expected identifier");
    }
    const start = i++;
    while (i < len && isIdentPart(source[i])) i++;
    return source.slice(start, i);
  }

  function parseEscape() {
    if (i >= len) throw new Error("Unterminated escape sequence");
    const esc = source[i++];
    switch (esc) {
      case "n": return "\n";
      case "r": return "\r";
      case "t": return "\t";
      case "b": return "\b";
      case "f": return "\f";
      case "v": return "\v";
      case "\\": return "\\";
      case '"': return '"';
      case "'": return "'";
      case "/": return "/";
      case "`": return "`";
      case "$": return "$";
      case "0":
        if (i < len && source[i] >= "0" && source[i] <= "9") {
          throw new Error("Octal escape sequences are not allowed");
        }
        return "\0";
      case "\n":
        return "";
      case "\r":
        if (i < len && source[i] === "\n") i++;
        return "";
      case "x": {
        const hex = source.slice(i, i + 2);
        if (!/^[0-9a-fA-F]{2}$/.test(hex)) {
          throw new Error("Invalid hex escape sequence");
        }
        i += 2;
        return String.fromCharCode(Number.parseInt(hex, 16));
      }
      case "u": {
        if (source[i] === "{") {
          i++;
          const close = source.indexOf("}", i);
          if (close === -1) throw new Error("Unterminated unicode code point escape");
          const hex = source.slice(i, close);
          if (!/^[0-9a-fA-F]+$/.test(hex)) {
            throw new Error("Invalid unicode code point escape");
          }
          const cp = Number.parseInt(hex, 16);
          if (cp > 0x10ffff) throw new Error("Unicode code point out of range");
          i = close + 1;
          return String.fromCodePoint(cp);
        }
        const hex = source.slice(i, i + 4);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
          throw new Error("Invalid unicode escape sequence");
        }
        i += 4;
        return String.fromCharCode(Number.parseInt(hex, 16));
      }
      default:
        return esc;
    }
  }

  function parseQuotedString(quote) {
    i++; // consume opening quote
    let out = "";
    while (i < len) {
      const ch = source[i++];
      if (ch === quote) return out;
      if (ch === "\n" || ch === "\r") throw new Error("Unterminated string literal");
      if (ch === "\\") out += parseEscape();
      else out += ch;
    }
    throw new Error("Unterminated string literal");
  }

  function parseTemplateString() {
    i++; // consume opening backtick
    let out = "";
    while (i < len) {
      const ch = source[i++];
      if (ch === "`") return out;
      if (ch === "\\") {
        out += parseEscape();
      } else if (ch === "$" && source[i] === "{") {
        throw new Error(
          "Template interpolation (${...}) is not allowed; escape \\${...} inside backtick strings or use double-quoted JSON",
        );
      } else if (ch === "\r") {
        if (source[i] === "\n") i++;
        out += "\n";
      } else {
        out += ch;
      }
    }
    throw new Error("Unterminated template literal");
  }

  function parseSingleString() {
    const ch = source[i];
    if (ch === '"' || ch === "'") return parseQuotedString(ch);
    if (ch === "`") return parseTemplateString();
    throw new Error("Expected string literal");
  }

  function parseStringAtom() {
    skipWS();
    if (i >= len) throw new Error("Unexpected end of input");
    const ch = source[i];
    if (ch === '"' || ch === "'" || ch === "`") return parseSingleString();
    if (isIdentStart(ch)) {
      const ident = parseIdentifier();
      const val = resolveBinding(ident);
      if (typeof val !== "string") {
        throw new Error("Only string literals or static string bindings are allowed in '+' concatenation");
      }
      skipWS();
      if (i < len && source[i] === "(") {
        throw new Error(`Function calls are not allowed: ${ident}()`);
      }
      return val;
    }
    throw new Error("Only string literals or static string bindings are allowed in '+' concatenation");
  }

  function parseStringConcatTail(initial) {
    let result = initial;
    while (true) {
      skipWS();
      if (i < len && source[i] === "+") {
        i++;
        result += parseStringAtom();
      } else {
        break;
      }
    }
    return result;
  }

  function parseStaticStringJoin(arr) {
    i++; // consume '.'
    skipWS();
    const method = parseIdentifier();
    if (method !== "join") {
      throw new Error(
        `Method call '.${method}()' is not allowed; only '.join()' on static string arrays is supported`,
      );
    }
    skipWS();
    if (i >= len || source[i] !== "(") {
      throw new Error("Expected '(' after '.join'");
    }
    i++; // consume '('
    if (!Array.isArray(arr) || !arr.every((el) => typeof el === "string")) {
      throw new Error("'.join()' is only allowed on static string arrays");
    }
    skipWS();
    let sep = ",";
    if (i < len && source[i] !== ")") {
      sep = parseStringConcatTail(parseStringAtom());
      skipWS();
    }
    if (i >= len || source[i] !== ")") {
      throw new Error("Expected ')' after '.join()' argument");
    }
    i++; // consume ')'
    return parseStringConcatTail(arr.join(sep));
  }

  function parseNumber() {
    const match = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(source.slice(i));
    if (!match) throw new Error("Invalid number literal");
    i += match[0].length;
    if (i < len && (isIdentPart(source[i]) || source[i] === ".")) {
      throw new Error("Unexpected character after number literal");
    }
    const num = Number(match[0]);
    if (!Number.isFinite(num)) throw new Error("Number literal is not finite");
    return num;
  }

  function finishArray(arr) {
    skipWS();
    if (i < len && source[i] === ".") {
      return parseStaticStringJoin(arr);
    }
    return arr;
  }

  function parseArray(depth) {
    if (depth > MAX_PARSE_DEPTH) throw new Error("Maximum nesting depth exceeded");
    i++; // consume '['
    skipWS();
    const arr = [];
    if (i < len && source[i] === "]") {
      i++;
      return finishArray(arr);
    }
    while (i < len) {
      arr.push(parseValue(depth + 1));
      skipWS();
      if (i < len && source[i] === ",") {
        i++;
        skipWS();
        if (i < len && source[i] === "]") {
          i++;
          return finishArray(arr);
        }
      } else if (i < len && source[i] === "]") {
        i++;
        return finishArray(arr);
      } else {
        throw new Error("Expected ',' or ']' in array literal");
      }
    }
    throw new Error("Unterminated array literal");
  }

  function parseObject(depth) {
    if (depth > MAX_PARSE_DEPTH) throw new Error("Maximum nesting depth exceeded");
    if (source[i] !== "{") throw new Error("Expected '{'");
    i++; // consume '{'
    skipWS();
    const obj = {};
    if (i < len && source[i] === "}") {
      i++;
      return obj;
    }
    while (i < len) {
      let key;
      let isShorthandEligible = false;
      const ch = source[i];
      if (ch === '"' || ch === "'") {
        key = parseQuotedString(ch);
      } else if (isIdentStart(ch)) {
        key = parseIdentifier();
        isShorthandEligible = true;
      } else {
        throw new Error("Expected object property key");
      }
      if (FORBIDDEN_KEYS.has(key)) {
        throw new Error(`Forbidden property key: ${key}`);
      }
      skipWS();
      let value;
      if (i < len && source[i] === ":") {
        i++; // consume ':'
        skipWS();
        value = parseValue(depth + 1);
      } else if (isShorthandEligible && i < len && (source[i] === "," || source[i] === "}")) {
        value = cloneStaticValue(resolveBinding(key), depth + 1);
      } else {
        throw new Error("Expected ':' after property key");
      }
      Object.defineProperty(obj, key, {
        value,
        enumerable: true,
        writable: true,
        configurable: true,
      });
      skipWS();
      if (i < len && source[i] === ",") {
        i++;
        skipWS();
        if (i < len && source[i] === "}") {
          i++;
          return obj;
        }
      } else if (i < len && source[i] === "}") {
        i++;
        return obj;
      } else {
        throw new Error("Expected ',' or '}' in object literal");
      }
    }
    throw new Error("Unterminated object literal");
  }

  function parseValue(depth) {
    skipWS();
    if (i >= len) throw new Error("Unexpected end of input");
    const ch = source[i];
    if (ch === "{") return parseObject(depth);
    if (ch === "[") return parseArray(depth);
    if (ch === '"' || ch === "'" || ch === "`") return parseStringConcatTail(parseSingleString());
    if (ch === "-" || (ch >= "0" && ch <= "9")) return parseNumber();
    if (isIdentStart(ch)) {
      const ident = parseIdentifier();
      if (ident === "true") return true;
      if (ident === "false") return false;
      if (ident === "null") return null;
      const bound = resolveBinding(ident);
      skipWS();
      if (i < len && source[i] === "(") {
        throw new Error(`Function calls are not allowed: ${ident}()`);
      }
      if (i < len && source[i] === ".") {
        return parseStaticStringJoin(bound);
      }
      if (i < len && source[i] === "+") {
        if (typeof bound !== "string") {
          throw new Error("Only string literals or static string bindings are allowed in '+' concatenation");
        }
        return parseStringConcatTail(bound);
      }
      return cloneStaticValue(bound, depth);
    }
    throw new Error(`Unexpected token '${ch}'`);
  }

  // Pass 2a: Parse static top-level const/let/var bindings before the workspace() call.
  while (i < callIdentStart) {
    skipWS();
    if (i >= callIdentStart) break;
    if (source[i] === ";") {
      i++;
      continue;
    }
    if (isWorkspaceCallStart(i)) {
      break;
    }
    if (!isIdentStart(source[i])) {
      throw new Error(`Unexpected token before workspace(): '${source[i]}'`);
    }
    const kw = parseIdentifier();
    if (kw !== "const" && kw !== "let" && kw !== "var") {
      skipWS();
      if (i < len && source[i] === "=") {
        throw new Error(`Reassignment of binding is not allowed: ${kw}`);
      }
      throw new Error(`Unsupported top-level statement before workspace(): ${kw}`);
    }
    let reachedWorkspaceCall = false;
    while (true) {
      skipWS();
      const name = parseIdentifier();
      if (FORBIDDEN_KEYS.has(name) || RESERVED_BINDING_NAMES.has(name)) {
        throw new Error(`Forbidden binding name: ${name}`);
      }
      if (Object.prototype.hasOwnProperty.call(bindings, name)) {
        throw new Error(`Duplicate binding name: ${name}`);
      }
      skipWS();
      if (i >= len || source[i] !== "=") {
        throw new Error(`Expected '=' in declaration of '${name}'`);
      }
      i++; // consume '='
      skipWS();
      if (isWorkspaceCallStart(i)) {
        reachedWorkspaceCall = true;
        break;
      }
      currentlyInitializing = name;
      let value;
      try {
        value = parseValue(0);
      } finally {
        currentlyInitializing = null;
      }
      bindings[name] = value;
      skipWS();
      if (i < len && source[i] === ",") {
        i++;
        continue;
      }
      if (i < len && source[i] === ";") {
        i++;
      }
      break;
    }
    if (reachedWorkspaceCall) break;
  }

  // Pass 2b: Parse the single workspace() argument (object literal or static object binding).
  i = argStart;
  skipWS();
  let result;
  if (i < len && source[i] === "{") {
    result = parseObject(0);
  } else if (i < len && isIdentStart(source[i])) {
    const ident = parseIdentifier();
    const bound = resolveBinding(ident);
    if (!bound || typeof bound !== "object" || Array.isArray(bound)) {
      throw new Error("workspace() argument must be an object literal or static object binding");
    }
    result = cloneStaticValue(bound, 0);
  } else {
    throw new Error("workspace() argument must be an object literal");
  }
  skipWS();
  if (i >= len || source[i] !== ")") {
    throw new Error("Expected ')' after workspace() object literal");
  }
  return result;
}

function send(frame) {
  stdout.write(JSON.stringify(frame) + "\n");
}

function fail(id, code, message) {
  send({ id, error: { code, message } });
}

function camelCase(value) {
  return value.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase());
}

function appServerErrorInfo(info) {
  if (info == null) return null;
  if (typeof info === "string") return camelCase(info);
  // The terminal core error variants with a payload carry an HTTP status.
  const [[kind, details]] = Object.entries(info);
  return { [camelCase(kind)]: { httpStatusCode: details.http_status_code } };
}

function failedTurn(turn, error) {
  if (!error || turn.status !== "completed") return turn;
  return { ...turn, status: "failed", error };
}

async function* inputLines() {
  let pending = "";
  stdin.setEncoding("utf8");
  for await (const chunk of stdin) {
    const lines = (pending + chunk).split("\n");
    pending = lines.pop();
    yield* lines;
  }
  if (pending) yield pending;
}

async function main() {
  const { initSync, BrowserAppServer } = await import("./codex_wasm_harness.js");
  const wasm = readFileSync(new URL("./codex_wasm_harness_bg.wasm", import.meta.url));
  initSync({ module: wasm });
  const app = new BrowserAppServer("");
  const fetch = globalThis.fetch.bind(globalThis);
  const activeTurns = new Map();
  const failedTurns = new Map();
  let configured = false;
  let stopping = false;
  let nextWorkspaceId = 0;
  const workspacePending = new Map();
  let nextResponseId = 0;
  const responses = new Map();

  async function requestResponses(input) {
    if (!(input instanceof Request) || input.method !== "POST" || input.url !== upstream.href) {
      throw new Error("Codex guest only routes POST /v1/responses");
    }
    const body = JSON.parse(new TextDecoder().decode(await input.arrayBuffer()));
    input.signal.throwIfAborted();
    const id = "responses-" + ++nextResponseId;
    return new Promise((resolve, reject) => {
      let controller;
      let started = false;
      const close = () => {
        responses.delete(id);
        input.signal.removeEventListener("abort", abort);
      };
      const failResponse = () => {
        close();
        const error = new Error("Codex host Responses stream closed");
        if (controller) controller.error(error);
        else reject(error);
      };
      const abort = () => {
        send({ method: "guest/responsesAbort", params: { id } });
        failResponse();
      };
      responses.set(id, {
        fail: failResponse,
        receive(method, params) {
          if (method === "guest/responsesStart" && !started) {
            started = true;
            const stream = new ReadableStream({
              start(streamController) { controller = streamController; },
              cancel() {
                close();
                send({ method: "guest/responsesAbort", params: { id } });
              },
            });
            try {
              const result = new Response(stream, {
                status: params.status,
                headers: { "content-type": params.contentType },
              });
              // reqwest's browser client parses Response.url. A constructed
              // Response supplies an empty URL even though the request had one.
              Object.defineProperty(result, "url", { value: input.url });
              resolve(result);
            } catch {
              failResponse();
            }
          } else if (method === "guest/responsesChunk" && controller) {
            controller.enqueue(new TextEncoder().encode(params.text));
          } else if (method === "guest/responsesEnd" && controller) {
            close();
            controller.close();
          } else {
            failResponse();
          }
        },
      });
      input.signal.addEventListener("abort", abort, { once: true });
      send({ method: "guest/responses", params: { id, body } });
    });
  }

  // Codex code mode accepts one structured file operation. The guest never
  // evaluates model-supplied source or uses its private VFS for student files.
  async function executeWorkspace(requestJson) {
    const { source, stored_values = {} } = JSON.parse(requestJson);
    let request;
    try {
      request = parseWorkspaceSource(source);
    } catch (error) {
      return JSON.stringify({
        error_text: formatWorkspaceParseError(error),
        stored_values,
      });
    }

    const id = "workspace-" + ++nextWorkspaceId;
    try {
      const value = new Promise((resolve) => workspacePending.set(id, resolve));
      send({ method: "guest/workspace", params: { id, request } });
      const reply = await value;
      return JSON.stringify(reply.error
        ? { error_text: reply.error, stored_values }
        : { output: JSON.stringify(reply.result), stored_values });
    } finally {
      workspacePending.delete(id);
    }
  }

  try {
    app.setEventHandler((frame) => {
      if (frame.method === "turn/started") {
        activeTurns.set(frame.params.turn.id, null);
      } else if (frame.type === "coreEvent") {
        const { id, msg } = frame.event;
        const info = msg.codex_error_info;
        // The core submission ID is also the turn ID for this harness.
        // Match the app-server's rule for errors that affect turn status.
        if (msg.type === "error" && activeTurns.has(id) &&
            info !== "thread_rollback_failed" && !info?.active_turn_not_steerable) {
          activeTurns.set(id, {
            message: msg.message,
            codexErrorInfo: appServerErrorInfo(info),
            additionalDetails: null,
          });
        }
      } else if (frame.method === "turn/completed") {
        const { turn } = frame.params;
        const error = activeTurns.get(turn.id);
        activeTurns.delete(turn.id);
        const finalTurn = failedTurn(turn, error);
        if (finalTurn !== turn) {
          failedTurns.set(turn.id, error);
          frame.params.turn = finalTurn;
        }
      }
      send(frame);
    });
    app.set_code_executor(executeWorkspace);
    send({ method: "guest/ready", params: { pid: process.pid, protocol: 1 } });
    // Async iteration does not put the Vivari stream in flowing mode. Ref it
    // so a guest waiting for shell input can stay idle between requests.
    stdin.ref?.();
    for await (const line of inputLines()) {
      let request;
      try {
        request = JSON.parse(line);
      } catch {
        fail(null, "invalid_json", "Expected one JSON request per line");
        continue;
      }
      const { id, method, params } = request ?? {};
      if (id === undefined && typeof method === "string" && method.startsWith("guest/responses")) {
        responses.get(params?.id)?.receive(method, params);
        continue;
      }
      if (id === undefined && method === "guest/workspaceResult") {
        workspacePending.get(params?.id)?.(params);
        continue;
      }
      const hasId = typeof id === "string" || Number.isSafeInteger(id);
      if (!hasId || typeof method !== "string") {
        fail(hasId ? id : null, "invalid_request", "Expected an id and a method");
        continue;
      }
      if (method === "guest/shutdown") {
        stopping = true;
        for (const response of responses.values()) response.fail();
        for (const resolve of workspacePending.values()) {
          resolve({ error: "vivari_workspace_guest_closed" });
        }
        await app.shutdown();
        send({ id, result: {} });
        return;
      }
      if (method === "guest/initialize") {
        if (configured || params?.transport !== "stdio-responses-v1") {
          fail(id, "invalid_configuration", "Expected the host Responses transport on first initialization");
          continue;
        }
        app.set_api_key(localCoreKey);
        globalThis.fetch = requestResponses;
        configured = true;
        send({ id, result: {} });
        continue;
      }
      try {
        const result = await app.request(request);
        if (method === "thread/read") {
          result.thread.turns = result.thread.turns.map((turn) => failedTurn(turn, failedTurns.get(turn.id)));
        }
        send({ id, result });
      } catch (error) {
        fail(id, "codex_request_failed", error instanceof Error ? error.message : String(error));
      }
    }
  } finally {
    for (const response of responses.values()) response.fail();
    for (const resolve of workspacePending.values()) {
      resolve({ error: "vivari_workspace_guest_closed" });
    }
    try {
      if (!stopping) await app.shutdown();
    } finally {
      stdin.unref?.();
      globalThis.fetch = fetch;
      app.free();
    }
  }
}

if (process.env.NAIA_CODEX_GUEST_IMPORT_ONLY !== "1") {
  main().catch((error) => {
    stderr.write("Codex guest: " + (error instanceof Error ? error.message : String(error)) + "\n");
    process.exitCode = 1;
  });
}
