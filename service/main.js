// src/service/server.ts
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";

// node_modules/zod/v4/core/util.js
function getEnumValues(entries) {
  const numericValues = Object.values(entries).filter((v) => typeof v === "number");
  const values = Object.entries(entries).filter(([k, _]) => numericValues.indexOf(+k) === -1).map(([_, v]) => v);
  return values;
}
function joinValues(array, separator = "|") {
  return array.map((val) => stringifyPrimitive(val)).join(separator);
}
function jsonStringifyReplacer(_, value) {
  if (typeof value === "bigint")
    return value.toString();
  return value;
}

class Cached {
  constructor(getter) {
    this._getter = getter;
    this._value = undefined;
  }
  get value() {
    const getter = this._getter;
    if (getter !== undefined) {
      this._value = getter();
      this._getter = undefined;
    }
    return this._value;
  }
}
function cached(getter) {
  return new Cached(getter);
}
function nullish(input) {
  return input === null || input === undefined;
}
function cleanRegex(source) {
  const start = source.startsWith("^") ? 1 : 0;
  const end = source.endsWith("$") ? source.length - 1 : source.length;
  return source.slice(start, end);
}
function floatSafeRemainder(val, step) {
  const ratio = val / step;
  const roundedRatio = Math.round(ratio);
  const tolerance = 4 * Number.EPSILON * Math.max(Math.abs(ratio), 1);
  if (Math.abs(ratio - roundedRatio) < tolerance)
    return 0;
  return ratio - roundedRatio;
}
function assignProp(target, prop, value) {
  Object.defineProperty(target, prop, {
    value,
    writable: true,
    enumerable: true,
    configurable: true
  });
}
function rawShape(def) {
  const desc = Object.getOwnPropertyDescriptor(def, "shape");
  return desc?.get ? desc.get.raw : desc?.value;
}
function sourceShape(schema) {
  return rawShape(schema._zod.def) ?? schema._zod.def.shape;
}
function deferProp(target, key, getter) {
  Object.defineProperty(target, key, {
    get() {
      const value = getter();
      assignProp(this, key, value);
      return value;
    },
    enumerable: true,
    configurable: true
  });
}
function putProp(target, key, value) {
  if (key in target)
    assignProp(target, key, value);
  else
    target[key] = value;
}
function mirrorShape(target, source, keys, wrap) {
  const raw = sourceShape(source);
  for (const key of keys) {
    const desc = Object.getOwnPropertyDescriptor(raw, key);
    if (!desc.enumerable)
      continue;
    if (desc.get) {
      deferProp(target, key, () => {
        const value = source._zod.def.shape[key];
        return wrap ? wrap(value, key) : value;
      });
    } else
      putProp(target, key, wrap ? wrap(desc.value, key) : desc.value);
  }
}
function mirrorProps(target, source) {
  for (const key of Reflect.ownKeys(source)) {
    const desc = Object.getOwnPropertyDescriptor(source, key);
    if (!desc.enumerable)
      continue;
    if (desc.get)
      deferProp(target, key, () => source[key]);
    else
      putProp(target, key, desc.value);
  }
}
function mergeDefs(...defs) {
  const mergedDescriptors = {};
  for (const def of defs) {
    const descriptors = Object.getOwnPropertyDescriptors(def);
    Object.assign(mergedDescriptors, descriptors);
  }
  return Object.defineProperties({}, mergedDescriptors);
}
function esc(str) {
  return JSON.stringify(str);
}
function slugify(input) {
  return input.toLowerCase().trim().replace(/[^\w\s-]/g, "").replace(/[\s_-]+/g, "-").replace(/^-+|-+$/g, "");
}
var captureStackTrace = "captureStackTrace" in Error ? Error.captureStackTrace : (..._args) => {};
function isObject(data) {
  return typeof data === "object" && data !== null && !Array.isArray(data);
}
var allowsEval = /* @__PURE__ */ cached(() => {
  if (globalConfig.jitless) {
    return false;
  }
  if (typeof navigator !== "undefined" && navigator?.userAgent?.includes("Cloudflare")) {
    return false;
  }
  try {
    const F = Function;
    new F("");
    return true;
  } catch (_) {
    return false;
  }
});
function isPlainObject(o) {
  if (isObject(o) === false)
    return false;
  const ctor = o.constructor;
  if (ctor === undefined)
    return true;
  if (typeof ctor !== "function")
    return true;
  const prot = ctor.prototype;
  if (isObject(prot) === false)
    return false;
  if (Object.prototype.hasOwnProperty.call(prot, "isPrototypeOf") === false) {
    return false;
  }
  return true;
}
function shallowClone(o) {
  if (isPlainObject(o))
    return { ...o };
  if (Array.isArray(o))
    return [...o];
  if (o instanceof Map)
    return new Map(o);
  if (o instanceof Set)
    return new Set(o);
  return o;
}
var propertyKeyTypes = /* @__PURE__ */ new Set(["string", "number", "symbol"]);
function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
function clone(inst, def, params) {
  const cl = new inst._zod.constr(def ?? inst._zod.def);
  if (!def || params?.parent)
    cl._zod.parent = inst;
  return cl;
}
function normalizeParams(_params) {
  const params = _params;
  if (!params)
    return {};
  if (typeof params === "string")
    return { error: () => params };
  if (params?.message !== undefined) {
    if (params?.error !== undefined)
      throw new Error("Cannot specify both `message` and `error` params");
    params.error = params.message;
  }
  delete params.message;
  if (typeof params.error === "string")
    return { ...params, error: () => params.error };
  return params;
}
function stringifyPrimitive(value) {
  if (typeof value === "bigint")
    return value.toString() + "n";
  if (typeof value === "string")
    return `"${value}"`;
  return `${value}`;
}
function optionalKeys(shape) {
  return Object.keys(shape).filter((k) => {
    return shape[k]._zod.optin !== undefined && shape[k]._zod.optout === "optional";
  });
}
var NUMBER_FORMAT_RANGES = /* @__PURE__ */ (() => ({
  safeint: [Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
  int32: [-2147483648, 2147483647],
  uint32: [0, 4294967295],
  float32: [-3.4028234663852886e38, 3.4028234663852886e38],
  float64: [-Number.MAX_VALUE, Number.MAX_VALUE]
}))();
var BIGINT_FORMAT_RANGES = {
  int64: [/* @__PURE__ */ BigInt("-9223372036854775808"), /* @__PURE__ */ BigInt("9223372036854775807")],
  uint64: [/* @__PURE__ */ BigInt(0), /* @__PURE__ */ BigInt("18446744073709551615")]
};
function pick(schema, mask) {
  const currDef = schema._zod.def;
  const checks = currDef.checks;
  const hasChecks = checks && checks.length > 0;
  if (hasChecks) {
    throw new Error(".pick() cannot be used on object schemas containing refinements");
  }
  const newShape = {};
  mirrorShape(newShape, schema, maskedKeys(schema, mask));
  return clone(schema, mergeDefs(currDef, { shape: newShape, checks: [] }));
}
function maskedKeys(schema, mask) {
  const raw = sourceShape(schema);
  const keys = [];
  for (const key of Reflect.ownKeys(mask)) {
    if (!Object.getOwnPropertyDescriptor(raw, key)?.enumerable) {
      throw new Error(`Unrecognized key: "${String(key)}"`);
    }
    if (mask[key])
      keys.push(key);
  }
  return keys;
}
function omit(schema, mask) {
  const currDef = schema._zod.def;
  const checks = currDef.checks;
  const hasChecks = checks && checks.length > 0;
  if (hasChecks) {
    throw new Error(".omit() cannot be used on object schemas containing refinements");
  }
  const omitted = new Set(maskedKeys(schema, mask));
  const newShape = {};
  mirrorShape(newShape, schema, Reflect.ownKeys(sourceShape(schema)).filter((key) => !omitted.has(key)));
  return clone(schema, mergeDefs(currDef, { shape: newShape, checks: [] }));
}
function extend(schema, shape) {
  if (!isPlainObject(shape)) {
    throw new Error("Invalid input to extend: expected a plain object");
  }
  const checks = schema._zod.def.checks;
  const hasChecks = checks && checks.length > 0;
  if (hasChecks) {
    const existingShape = sourceShape(schema);
    for (const key of Reflect.ownKeys(shape)) {
      if (Object.getOwnPropertyDescriptor(existingShape, key) !== undefined) {
        throw new Error("Cannot overwrite keys on object schemas containing refinements. Use `.safeExtend()` instead.");
      }
    }
  }
  return clone(schema, mergeDefs(schema._zod.def, { shape: extended(schema, shape) }));
}
function extended(schema, shape) {
  const newShape = {};
  mirrorShape(newShape, schema, Reflect.ownKeys(sourceShape(schema)));
  mirrorProps(newShape, shape);
  return newShape;
}
function safeExtend(schema, shape) {
  if (!isPlainObject(shape)) {
    throw new Error("Invalid input to safeExtend: expected a plain object");
  }
  return clone(schema, mergeDefs(schema._zod.def, { shape: extended(schema, shape) }));
}
function merge(a, b) {
  if (!b?._zod?.def) {
    throw new Error("Invalid input to merge: expected an object schema. To merge a plain shape, use `.extend()`.");
  }
  if (a._zod.def.checks?.length) {
    throw new Error(".merge() cannot be used on object schemas containing refinements. Use .safeExtend() instead.");
  }
  const newShape = {};
  mirrorShape(newShape, a, Reflect.ownKeys(sourceShape(a)));
  mirrorShape(newShape, b, Reflect.ownKeys(sourceShape(b)));
  const def = mergeDefs(a._zod.def, {
    shape: newShape,
    get catchall() {
      return b._zod.def.catchall;
    },
    checks: b._zod.def.checks ?? []
  });
  return clone(a, def);
}
function partial(Class, schema, mask, name = "partial") {
  const currDef = schema._zod.def;
  const checks = currDef.checks;
  const hasChecks = checks && checks.length > 0;
  if (hasChecks) {
    throw new Error(`.${name}() cannot be used on object schemas containing refinements`);
  }
  const selected = mask ? new Set(maskedKeys(schema, mask)) : undefined;
  const newShape = {};
  mirrorShape(newShape, schema, Reflect.ownKeys(sourceShape(schema)), Class && ((value, key) => selected && !selected.has(key) ? value : new Class({ type: "optional", innerType: value })));
  return clone(schema, mergeDefs(schema._zod.def, { shape: newShape, checks: [] }));
}
function required(Class, schema, mask) {
  const selected = mask ? new Set(maskedKeys(schema, mask)) : undefined;
  const newShape = {};
  mirrorShape(newShape, schema, Reflect.ownKeys(sourceShape(schema)), (value, key) => selected && !selected.has(key) ? value : new Class({ type: "nonoptional", innerType: value }));
  return clone(schema, mergeDefs(schema._zod.def, { shape: newShape }));
}
function aborted(x, startIndex = 0) {
  if (x.aborted === true)
    return true;
  for (let i = startIndex;i < x.issues.length; i++) {
    if (x.issues[i]?.continue !== true) {
      return true;
    }
  }
  return false;
}
function explicitlyAborted(x, startIndex = 0) {
  if (x.aborted === true)
    return true;
  for (let i = startIndex;i < x.issues.length; i++) {
    if (x.issues[i]?.continue === false) {
      return true;
    }
  }
  return false;
}
function prefixIssues(path, issues) {
  return issues.map((iss) => {
    var _a;
    (_a = iss).path ?? (_a.path = []);
    iss.path.unshift(path);
    return iss;
  });
}
function unwrapMessage(message) {
  return typeof message === "string" ? message : message?.message;
}
function sizeCaps(defChecks) {
  const caps = [];
  for (const ch of defChecks ?? []) {
    const d = ch._zod.def;
    if (!/_(length|size)$|_equals$/.test(d.check))
      break;
    const max = d.maximum ?? d.length ?? d.size;
    if (max >= 0)
      caps.push([max, ch]);
  }
  return caps;
}
function attachSchema(issues, start, inst) {
  var _a;
  for (let i = start;i < issues.length; i++) {
    (_a = issues[i]).schema ?? (_a.schema = inst);
  }
}
function finalizeIssue(iss, ctx, config) {
  var _a;
  const traits = iss.inst?._zod?.traits;
  if (traits?.has("$ZodType")) {
    if (traits.has("$ZodCheck"))
      (_a = iss).schema ?? (_a.schema = iss.inst);
    else
      iss.schema = iss.inst;
  }
  const schemaError = iss.schema !== iss.inst ? iss.schema?._zod.def?.error : undefined;
  const message = iss.message ? iss.message : unwrapMessage(iss.inst?._zod.def?.error?.(iss)) ?? unwrapMessage(schemaError?.(iss)) ?? unwrapMessage(ctx?.error?.(iss)) ?? unwrapMessage(config.customError?.(iss)) ?? unwrapMessage(config.localeError?.(iss)) ?? "Invalid input";
  const full = {};
  for (const k of Object.keys(iss)) {
    if (k === "inst" || k === "schema" || k === "continue" || k === "input" || k === "__proto__")
      continue;
    full[k] = iss[k];
  }
  full.path ?? (full.path = []);
  full.message = message;
  if (ctx?.reportInput) {
    full.input = iss.input;
  }
  return full;
}
var highSurrogate = /[\uD800-\uDBFF]/;
function codePointLength(str) {
  const units = str.length;
  if (!highSurrogate.test(str))
    return units;
  let count = units;
  for (let i = 0;i < units - 1; i++) {
    if ((str.charCodeAt(i) & 64512) === 55296 && (str.charCodeAt(i + 1) & 64512) === 56320) {
      count--;
      i++;
    }
  }
  return count;
}
function getLengthableOrigin(input) {
  if (Array.isArray(input))
    return "array";
  if (typeof input === "string")
    return "string";
  return "unknown";
}
function parsedType(data) {
  const t = typeof data;
  switch (t) {
    case "number": {
      return Number.isNaN(data) ? "nan" : "number";
    }
    case "object": {
      if (data === null) {
        return "null";
      }
      if (Array.isArray(data)) {
        return "array";
      }
      const obj = data;
      if (obj && Object.getPrototypeOf(obj) !== Object.prototype && "constructor" in obj && obj.constructor) {
        return obj.constructor.name;
      }
    }
  }
  return t;
}
function issue(...args) {
  const [iss, input, inst] = args;
  if (typeof iss === "string") {
    return {
      message: iss,
      code: "custom",
      input,
      inst
    };
  }
  return { ...iss };
}
function members(proto, table) {
  for (const key in table) {
    const desc = Object.getOwnPropertyDescriptor(table, key);
    if (desc.get)
      Object.defineProperty(proto, key, { ...desc, enumerable: false });
    else
      defineBound(proto, key, desc.value);
  }
}
function own(inst, key, value, enumerable = true) {
  Object.defineProperty(inst, key, { configurable: true, writable: true, enumerable, value });
  return value;
}
function hide(inst, key, value) {
  return own(inst, key, value, false);
}
// @__NO_SIDE_EFFECTS__
function derived(computes, table) {
  for (const key in computes) {
    const compute = computes[key];
    Object.defineProperty(table, key, {
      configurable: true,
      enumerable: true,
      get() {
        return own(this, key, compute(this));
      },
      set(value) {
        own(this, key, value);
      }
    });
  }
  return table;
}
function defineBound(proto, key, fn) {
  Object.defineProperty(proto, key, {
    configurable: true,
    get() {
      return this == null ? fn : own(this, key, fn.bind(this));
    },
    set(value) {
      own(this, key, value);
    }
  });
}
function claim(inst, sentinel) {
  const proto = Object.getPrototypeOf(inst);
  return sentinel in proto ? undefined : proto;
}
var installing;
var broke = false;
var breaker = {
  configurable: true,
  get() {
    broke = true;
    return;
  }
};
function defineLazyInternal(inst, key, compute) {
  const proto = Object.getPrototypeOf(inst._zod);
  if (key in proto && installing !== inst._zod) {
    installing = undefined;
    return;
  }
  installing = inst._zod;
  Object.defineProperty(proto, key, {
    configurable: true,
    get() {
      Object.defineProperty(this, key, breaker);
      const outer = broke;
      broke = false;
      try {
        const value = compute(this);
        if (broke)
          delete this[key];
        else
          Object.defineProperty(this, key, { configurable: true, writable: true, value });
        broke = broke || outer;
        return value;
      } catch (err) {
        delete this[key];
        broke = broke || outer;
        throw err;
      }
    },
    set(value) {
      Object.defineProperty(this, key, { configurable: true, writable: true, value });
    }
  });
}
function installLazyProp(inst, key, make, enumerable) {
  const proto = claim(inst, key);
  if (!proto)
    return;
  Object.defineProperty(proto, key, {
    configurable: true,
    get() {
      const desc = { configurable: true, writable: true, enumerable, value: undefined };
      Object.defineProperty(this, key, desc);
      desc.value = make(this);
      Object.defineProperty(this, key, desc);
      return desc.value;
    },
    set(value) {
      Object.defineProperty(this, key, { configurable: true, writable: true, enumerable, value });
    }
  });
}
var CONSTANT_CATCH = "~constantCatch";
function constantCatch(value) {
  const fn = () => value;
  fn[CONSTANT_CATCH] = true;
  return fn;
}

// node_modules/zod/v4/core/core.js
var _a;
var _zodDesc = { value: undefined, enumerable: false };
var _E = "captureStackTrace" in Error ? Error : null;
function newError(Definition) {
  const E = _E;
  if (E) {
    const saved = E.stackTraceLimit;
    if (typeof saved === "number") {
      try {
        E.stackTraceLimit = 0;
      } catch {
        _E = null;
        return new Definition;
      }
      try {
        return new Definition;
      } finally {
        E.stackTraceLimit = saved;
      }
    }
  }
  return new Definition;
}
// @__NO_SIDE_EFFECTS__
function $constructor(name, initializer, proto, params) {
  const zodProto = {};
  function Internals(def) {
    this.def = def;
    this.constr = _;
    this.traits = new Set;
  }
  Internals.prototype = zodProto;
  const protoMembers = proto;
  const initialized = protoMembers && new WeakSet;
  function init(inst, def) {
    if (!inst._zod) {
      _zodDesc.value = new Internals(def);
      try {
        Object.defineProperty(inst, "_zod", _zodDesc);
      } finally {
        _zodDesc.value = undefined;
      }
    } else if (inst._zod.traits.has(name)) {
      return;
    }
    inst._zod.traits.add(name);
    initializer(inst, def);
    if (initialized) {
      const own = Object.getPrototypeOf(inst);
      const ctorProto = inst._zod.constr.prototype;
      let up = own;
      while (up && up !== ctorProto)
        up = Object.getPrototypeOf(up);
      const target = up ?? own;
      if (!initialized.has(target)) {
        initialized.add(target);
        members(target, protoMembers);
      }
    }
    const proto = _.prototype;
    for (const k in proto) {
      if (!Object.prototype.hasOwnProperty.call(proto, k))
        continue;
      if (!(k in inst)) {
        inst[k] = proto[k].bind(inst);
      }
    }
  }
  const Parent = params?.Parent ?? Object;

  class Definition extends Parent {
  }
  Object.defineProperty(Definition, "name", { value: name });
  function _(def) {
    const inst = params?.Parent ? newError(Definition) : this;
    init(inst, def);
    const deferred = inst._zod.deferred;
    if (deferred) {
      for (const fn of deferred) {
        fn();
      }
      inst._zod.deferred = undefined;
    }
    const pp = globalThis.__zod_globalConfig?.postProcessor;
    if (pp)
      pp(inst);
    return inst;
  }
  Object.defineProperty(_, "init", { value: init });
  Object.defineProperty(_, Symbol.hasInstance, {
    value: (inst) => {
      if (params?.Parent && inst instanceof params.Parent)
        return true;
      return inst?._zod?.traits?.has(name);
    }
  });
  Object.defineProperty(_, "name", { value: name });
  return _;
}
class $ZodAsyncError extends Error {
  constructor() {
    super(`Encountered Promise during synchronous parse. Use .parseAsync() instead.`);
  }
}

class $ZodEncodeError extends Error {
  constructor(name) {
    super(`Encountered unidirectional transform during encode: ${name}`);
    this.name = "ZodEncodeError";
  }
}
(_a = globalThis).__zod_globalConfig ?? (_a.__zod_globalConfig = {});
var globalConfig = globalThis.__zod_globalConfig;
function config(newConfig) {
  if (newConfig)
    Object.assign(globalConfig, newConfig);
  return globalConfig;
}
// node_modules/zod/v4/core/errors.js
function _getMessage() {
  const internals = this._zod;
  internals.message ?? (internals.message = JSON.stringify(internals.def, jsonStringifyReplacer, 2));
  return internals.message;
}
function _setMessage(value) {
  this._zod.message = value;
}
var _messageDesc = {
  get: _getMessage,
  set: _setMessage,
  enumerable: true,
  configurable: true
};
var _issuesDesc = { value: undefined, enumerable: false };
var _installedToString = /* @__PURE__ */ new WeakSet([Object.prototype, Error.prototype]);
var initializer = (inst, def) => {
  inst.name = "$ZodError";
  _issuesDesc.value = def;
  Object.defineProperty(inst, "issues", _issuesDesc);
  _issuesDesc.value = undefined;
  Object.defineProperty(inst, "message", _messageDesc);
  const proto = Object.getPrototypeOf(inst);
  if (!_installedToString.has(proto)) {
    _installedToString.add(proto);
    Object.defineProperty(proto, "toString", {
      configurable: true,
      enumerable: false,
      get() {
        const value = () => this.message;
        Object.defineProperty(this, "toString", { value, configurable: true, writable: true });
        return value;
      },
      set(value) {
        Object.defineProperty(this, "toString", { value, configurable: true, writable: true });
      }
    });
  }
};
var $ZodError = $constructor("$ZodError", initializer);
var $ZodRealError = $constructor("$ZodError", initializer, undefined, {
  Parent: Error
});
function node(obj, key, make) {
  if (!Object.prototype.hasOwnProperty.call(obj, key)) {
    if (key === "__proto__") {
      Object.defineProperty(obj, key, { value: make(), writable: true, enumerable: true, configurable: true });
    } else {
      obj[key] = make();
    }
  }
  return obj[key];
}
function flattenError(error, mapper = (issue) => issue.message) {
  const fieldErrors = {};
  const formErrors = [];
  for (const sub of error.issues) {
    if (sub.path.length > 0) {
      node(fieldErrors, sub.path[0], () => []).push(mapper(sub));
    } else {
      formErrors.push(mapper(sub));
    }
  }
  return { formErrors, fieldErrors };
}
function formatError(error, mapper = (issue) => issue.message) {
  const fieldErrors = { _errors: [] };
  const processError = (error, path = []) => {
    for (const issue of error.issues) {
      if (issue.code === "invalid_union" && issue.errors.length) {
        issue.errors.map((issues) => processError({ issues }, [...path, ...issue.path]));
      } else if (issue.code === "invalid_key") {
        processError({ issues: issue.issues }, [...path, ...issue.path]);
      } else if (issue.code === "invalid_element") {
        processError({ issues: issue.issues }, [...path, ...issue.path]);
      } else {
        const fullpath = [...path, ...issue.path];
        if (fullpath.length === 0) {
          fieldErrors._errors.push(mapper(issue));
        } else {
          let curr = fieldErrors;
          let i = 0;
          while (i < fullpath.length) {
            const el = fullpath[i];
            const terminal = i === fullpath.length - 1;
            if (el === "_errors") {
              if (terminal)
                curr._errors.push(mapper(issue));
              i++;
              continue;
            }
            if (!Object.prototype.hasOwnProperty.call(curr, el)) {
              Object.defineProperty(curr, el, {
                value: { _errors: [] },
                enumerable: true,
                writable: true,
                configurable: true
              });
            }
            const node = curr[el];
            if (terminal) {
              node._errors.push(mapper(issue));
            }
            curr = node;
            i++;
          }
        }
      }
    }
  };
  processError(error);
  return fieldErrors;
}

// node_modules/zod/v4/core/parse.js
function finalizeParams(callee, params) {
  return { callee: params?.callee ?? callee, Err: params?.Err };
}
var _parse = (_Err) => {
  const fn = (schema, value, _ctx, _params) => {
    const ctx = _ctx ? { ..._ctx, async: false } : { async: false };
    const result = schema._zod.run({ value, issues: [] }, ctx);
    if (result instanceof Promise) {
      throw new $ZodAsyncError;
    }
    if (result.issues.length) {
      const e = new (_params?.Err ?? _Err)(result.issues.map((iss) => finalizeIssue(iss, ctx, config())));
      captureStackTrace(e, _params?.callee ?? fn);
      throw e;
    }
    return result.value;
  };
  return fn;
};
var _parseAsync = (_Err) => {
  const fn = async (schema, value, _ctx, params) => {
    const ctx = _ctx ? { ..._ctx, async: true } : { async: true };
    let result = schema._zod.run({ value, issues: [] }, ctx);
    if (result instanceof Promise)
      result = await result;
    if (result.issues.length) {
      const e = new (params?.Err ?? _Err)(result.issues.map((iss) => finalizeIssue(iss, ctx, config())));
      captureStackTrace(e, params?.callee ?? fn);
      throw e;
    }
    return result.value;
  };
  return fn;
};
var _safeParse = (_Err) => (schema, value, _ctx) => {
  const ctx = _ctx ? { ..._ctx, async: false } : { async: false };
  const result = schema._zod.run({ value, issues: [] }, ctx);
  if (result instanceof Promise) {
    throw new $ZodAsyncError;
  }
  return result.issues.length ? failure(_Err, result.issues, ctx) : { success: true, data: result.value };
};
function failure(Err, issues, ctx) {
  let error;
  return {
    success: false,
    get error() {
      if (!error) {
        error = new Err(issues.map((iss) => finalizeIssue(iss, ctx, config())));
        issues = undefined;
        ctx = undefined;
      }
      return error;
    },
    set error(e) {
      error = e;
      issues = undefined;
      ctx = undefined;
    }
  };
}
var _safeParseAsync = (_Err) => async (schema, value, _ctx) => {
  const ctx = _ctx ? { ..._ctx, async: true } : { async: true };
  let result = schema._zod.run({ value, issues: [] }, ctx);
  if (result instanceof Promise)
    result = await result;
  return result.issues.length ? failure(_Err, result.issues, ctx) : { success: true, data: result.value };
};
var COMPILE_INVALID = /* @__PURE__ */ Symbol.for("zod.compile.invalid");
var COMPILE_FALLBACK = /* @__PURE__ */ Symbol.for("zod.compile.fallback");
var validate = (schema, value, _ctx) => {
  const validator = schema._zod.bag.validator;
  if (validator !== undefined) {
    if (validator(value) !== COMPILE_INVALID)
      return true;
    if (validator.definite === true && _ctx === undefined)
      return false;
  }
  return validateFallback(schema, value, _ctx);
};
function validateFallback(schema, value, _ctx) {
  const ctx = _ctx ? { ..._ctx, async: false, abortEarly: true } : { async: false, abortEarly: true };
  const fallbackRun = schema._zod.bag.fallbackRun;
  let result;
  if (fallbackRun) {
    ctx[COMPILE_FALLBACK] = true;
    result = fallbackRun({ value, issues: [] }, ctx);
  } else {
    result = schema._zod.run({ value, issues: [] }, ctx);
  }
  if (result instanceof Promise) {
    throw new $ZodAsyncError;
  }
  return result.issues.length === 0;
}
var validateAsync = async (schema, value, _ctx) => {
  const ctx = _ctx ? { ..._ctx, async: true, abortEarly: true } : { async: true, abortEarly: true };
  let result = schema._zod.run({ value, issues: [] }, ctx);
  if (result instanceof Promise)
    result = await result;
  return result.issues.length === 0;
};
var _encode = (_Err) => {
  const parse = _parse(_Err);
  const fn = (schema, value, _ctx, _params) => {
    const ctx = _ctx ? { ..._ctx, direction: "backward" } : { direction: "backward" };
    return parse(schema, value, ctx, finalizeParams(fn, _params));
  };
  return fn;
};
var _decode = (_Err) => {
  const parse = _parse(_Err);
  const fn = (schema, value, _ctx, _params) => {
    return parse(schema, value, _ctx, finalizeParams(fn, _params));
  };
  return fn;
};
var _encodeAsync = (_Err) => {
  const parseAsync = _parseAsync(_Err);
  const fn = async (schema, value, _ctx, _params) => {
    const ctx = _ctx ? { ..._ctx, direction: "backward" } : { direction: "backward" };
    return await parseAsync(schema, value, ctx, finalizeParams(fn, _params));
  };
  return fn;
};
var _decodeAsync = (_Err) => {
  const parseAsync = _parseAsync(_Err);
  const fn = async (schema, value, _ctx, _params) => {
    return await parseAsync(schema, value, _ctx, finalizeParams(fn, _params));
  };
  return fn;
};
var _safeEncode = (_Err) => (schema, value, _ctx) => {
  const ctx = _ctx ? { ..._ctx, direction: "backward" } : { direction: "backward" };
  return _safeParse(_Err)(schema, value, ctx);
};
var _safeDecode = (_Err) => (schema, value, _ctx) => {
  return _safeParse(_Err)(schema, value, _ctx);
};
var _safeEncodeAsync = (_Err) => async (schema, value, _ctx) => {
  const ctx = _ctx ? { ..._ctx, direction: "backward" } : { direction: "backward" };
  return _safeParseAsync(_Err)(schema, value, ctx);
};
var _safeDecodeAsync = (_Err) => async (schema, value, _ctx) => {
  return _safeParseAsync(_Err)(schema, value, _ctx);
};
// node_modules/zod/v4/core/regexes.js
var cuid = /^[cC][0-9a-z]{6,}$/;
var cuid2 = /^[0-9a-z]+$/;
var ulid = /^[0-7][0-9A-HJKMNP-TV-Za-hjkmnp-tv-z]{25}$/;
var xid = /^[0-9a-vA-V]{20}$/;
var ksuid = /^[A-Za-z0-9]{27}$/;
var nanoid = /^[a-zA-Z0-9_-]{21}$/;
function nanoidOfLength(length) {
  return new RegExp(`^[a-zA-Z0-9_-]{${length}}$`);
}
var duration = /^P(?:(\d+W)|(?!.*W)(?=\d|T\d)(\d+Y)?(\d+M)?(\d+D)?(T(?=\d)(\d+H)?(\d+M)?(\d+([.,]\d+)?S)?)?)$/;
var guid = /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$/;
var uuid = (version) => {
  if (!version)
    return /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/;
  return new RegExp(`^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-${version}[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12})$`);
};
var email = /^(?:[A-Za-z0-9_'+\-]+\.)*[A-Za-z0-9_'+\-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$/;
var _emoji = `^(?=[\\s\\S]*[\\p{Extended_Pictographic}\\p{Regional_Indicator}\\u20E3])[\\p{Extended_Pictographic}\\p{Emoji_Component}]+$`;
function emoji() {
  return new RegExp(_emoji, "u");
}
var ipv4 = /^(?:(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\.){3}(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])$/;
var ipv6 = /^(([0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,7}:|([0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,5}(:[0-9a-fA-F]{1,4}){1,2}|([0-9a-fA-F]{1,4}:){1,4}(:[0-9a-fA-F]{1,4}){1,3}|([0-9a-fA-F]{1,4}:){1,3}(:[0-9a-fA-F]{1,4}){1,4}|([0-9a-fA-F]{1,4}:){1,2}(:[0-9a-fA-F]{1,4}){1,5}|[0-9a-fA-F]{1,4}:((:[0-9a-fA-F]{1,4}){1,6})|:((:[0-9a-fA-F]{1,4}){1,7}|:))$/;
var cidrv4 = /^((25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\.){3}(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\/([0-9]|[1-2][0-9]|3[0-2])$/;
var cidrv6 = /^(([0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,7}:|([0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,5}(:[0-9a-fA-F]{1,4}){1,2}|([0-9a-fA-F]{1,4}:){1,4}(:[0-9a-fA-F]{1,4}){1,3}|([0-9a-fA-F]{1,4}:){1,3}(:[0-9a-fA-F]{1,4}){1,4}|([0-9a-fA-F]{1,4}:){1,2}(:[0-9a-fA-F]{1,4}){1,5}|[0-9a-fA-F]{1,4}:((:[0-9a-fA-F]{1,4}){1,6})|:((:[0-9a-fA-F]{1,4}){1,7}|:))\/(12[0-8]|1[01][0-9]|[1-9]?[0-9])$/;
var base64 = /^$|^(?:[0-9a-zA-Z+/]{4})*(?:(?:[0-9a-zA-Z+/]{2}==)|(?:[0-9a-zA-Z+/]{3}=))?$/;
var base64url = /^(?:[A-Za-z0-9_-]{4})*(?:[A-Za-z0-9_-]{2,3})?$/;
var httpProtocol = /^https?$/;
var e164 = /^\+[1-9]\d{6,14}$/;
var dateSource = `(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))`;
function anchor(source) {
  return new RegExp(`^${source}$`);
}
var date = /* @__PURE__ */ anchor(dateSource);
function timeSource(args) {
  const hhmm = `(?:[01]\\d|2[0-3]):[0-5]\\d`;
  const regex = typeof args.precision === "number" ? args.precision === -1 ? `${hhmm}` : args.precision === 0 ? `${hhmm}:[0-5]\\d` : `${hhmm}:[0-5]\\d\\.\\d{${args.precision}}` : args.seconds ? `${hhmm}:[0-5]\\d(?:\\.\\d+)?` : `${hhmm}(?::[0-5]\\d(?:\\.\\d+)?)?`;
  return regex;
}
function time(args) {
  return new RegExp(`^${timeSource(args)}$`);
}
function datetime(args) {
  const opts = ["Z"];
  if (args.offset)
    opts.push(`([+-](?:[01]\\d|2[0-3]):[0-5]\\d)`);
  const qualified = `${timeSource({ precision: args.precision, seconds: true })}(?:${opts.join("|")})`;
  const timeRegex = args.local ? `${qualified}|${timeSource({ precision: args.precision })}` : qualified;
  return new RegExp(`^${dateSource}T(?:${timeRegex})$`);
}
var anyString = /^[\s\S]{0,}$/;
var number = /^-?\d+(?:\.\d+)?$/;
var boolean = /^(?:true|false)$/i;
var lowercase = /^[^A-Z]*$/;
var uppercase = /^[^a-z]*$/;

// node_modules/zod/v4/core/checks.js
var $ZodCheck = /* @__PURE__ */ $constructor("$ZodCheck", (inst, def) => {
  var _a;
  inst._zod ?? (inst._zod = {});
  inst._zod.def = def;
  (_a = inst._zod).onattach ?? (_a.onattach = []);
});
var _whenHasLength = (payload) => {
  const val = payload.value;
  return !nullish(val) && val.length !== undefined;
};
var numericOriginMap = {
  number: "number",
  bigint: "bigint",
  object: "date"
};
var $ZodCheckLessThan = /* @__PURE__ */ $constructor("$ZodCheckLessThan", (inst, def) => {
  $ZodCheck.init(inst, def);
  const origin = numericOriginMap[typeof def.value];
  inst._zod.check = (payload) => {
    if (def.inclusive ? payload.value <= def.value : payload.value < def.value) {
      return;
    }
    payload.issues.push({
      origin: numericOriginMap[typeof payload.value] ?? origin,
      code: "too_big",
      maximum: typeof def.value === "object" ? def.value.getTime() : def.value,
      input: payload.value,
      inclusive: def.inclusive,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckGreaterThan = /* @__PURE__ */ $constructor("$ZodCheckGreaterThan", (inst, def) => {
  $ZodCheck.init(inst, def);
  const origin = numericOriginMap[typeof def.value];
  inst._zod.check = (payload) => {
    if (def.inclusive ? payload.value >= def.value : payload.value > def.value) {
      return;
    }
    payload.issues.push({
      origin: numericOriginMap[typeof payload.value] ?? origin,
      code: "too_small",
      minimum: typeof def.value === "object" ? def.value.getTime() : def.value,
      input: payload.value,
      inclusive: def.inclusive,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckMultipleOf = /* @__PURE__ */ $constructor("$ZodCheckMultipleOf", (inst, def) => {
  $ZodCheck.init(inst, def);
  inst._zod.check = (payload) => {
    if (typeof payload.value !== typeof def.value)
      throw new Error("Cannot mix number and bigint in multiple_of check.");
    const isMultiple = typeof payload.value === "bigint" ? def.value !== BigInt(0) && payload.value % def.value === BigInt(0) : floatSafeRemainder(payload.value, def.value) === 0;
    if (isMultiple)
      return;
    payload.issues.push({
      origin: typeof payload.value,
      code: "not_multiple_of",
      divisor: def.value,
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckNumberFormat = /* @__PURE__ */ $constructor("$ZodCheckNumberFormat", (inst, def) => {
  $ZodCheck.init(inst, def);
  def.format = def.format || "float64";
  const isInt = def.format?.includes("int");
  const origin = isInt ? "int" : "number";
  const [minimum, maximum] = NUMBER_FORMAT_RANGES[def.format];
  inst._zod.check = (payload) => {
    const input = payload.value;
    if (isInt) {
      if (!Number.isInteger(input)) {
        payload.issues.push({
          expected: origin,
          format: def.format,
          code: "invalid_type",
          continue: false,
          input,
          inst
        });
        return;
      }
      if (!Number.isSafeInteger(input)) {
        if (input > 0) {
          payload.issues.push({
            input,
            code: "too_big",
            maximum: Number.MAX_SAFE_INTEGER,
            note: "Integers must be within the safe integer range.",
            inst,
            origin,
            inclusive: true,
            continue: !def.abort
          });
        } else {
          payload.issues.push({
            input,
            code: "too_small",
            minimum: Number.MIN_SAFE_INTEGER,
            note: "Integers must be within the safe integer range.",
            inst,
            origin,
            inclusive: true,
            continue: !def.abort
          });
        }
        return;
      }
    }
    if (input < minimum) {
      payload.issues.push({
        origin: "number",
        input,
        code: "too_small",
        minimum,
        inclusive: true,
        inst,
        continue: !def.abort
      });
    }
    if (input > maximum) {
      payload.issues.push({
        origin: "number",
        input,
        code: "too_big",
        maximum,
        inclusive: true,
        inst,
        continue: !def.abort
      });
    }
  };
});
var $ZodCheckMaxLength = /* @__PURE__ */ $constructor("$ZodCheckMaxLength", (inst, def) => {
  var _a;
  $ZodCheck.init(inst, def);
  (_a = inst._zod.def).when ?? (_a.when = _whenHasLength);
  inst._zod.check = (payload) => {
    const input = payload.value;
    const units = input.length;
    const length = typeof input === "string" && units > def.maximum ? codePointLength(input) : units;
    if (length <= def.maximum)
      return;
    const origin = getLengthableOrigin(input);
    payload.issues.push({
      origin,
      code: "too_big",
      maximum: def.maximum,
      inclusive: true,
      input,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckMinLength = /* @__PURE__ */ $constructor("$ZodCheckMinLength", (inst, def) => {
  var _a;
  $ZodCheck.init(inst, def);
  (_a = inst._zod.def).when ?? (_a.when = _whenHasLength);
  inst._zod.check = (payload) => {
    const input = payload.value;
    const units = input.length;
    const length = typeof input === "string" && units >= def.minimum && units < def.minimum * 2 ? codePointLength(input) : units;
    if (length >= def.minimum)
      return;
    const origin = getLengthableOrigin(input);
    payload.issues.push({
      origin,
      code: "too_small",
      minimum: def.minimum,
      inclusive: true,
      input,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckLengthEquals = /* @__PURE__ */ $constructor("$ZodCheckLengthEquals", (inst, def) => {
  var _a;
  $ZodCheck.init(inst, def);
  (_a = inst._zod.def).when ?? (_a.when = _whenHasLength);
  inst._zod.check = (payload) => {
    const input = payload.value;
    const units = input.length;
    const length = typeof input === "string" && units >= def.length && units <= def.length * 2 ? codePointLength(input) : units;
    if (length === def.length)
      return;
    const origin = getLengthableOrigin(input);
    const tooBig = length > def.length;
    payload.issues.push({
      origin,
      ...tooBig ? { code: "too_big", maximum: def.length } : { code: "too_small", minimum: def.length },
      inclusive: true,
      exact: true,
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckStringFormat = /* @__PURE__ */ $constructor("$ZodCheckStringFormat", (inst, def) => {
  var _a, _b;
  $ZodCheck.init(inst, def);
  if (def.pattern)
    (_a = inst._zod).check ?? (_a.check = (payload) => {
      def.pattern.lastIndex = 0;
      if (def.pattern.test(payload.value))
        return;
      payload.issues.push({
        origin: "string",
        code: "invalid_format",
        format: def.format,
        input: payload.value,
        ...def.pattern ? { pattern: def.pattern.toString() } : {},
        inst,
        continue: !def.abort
      });
    });
  else
    (_b = inst._zod).check ?? (_b.check = () => {});
});
var $ZodCheckRegex = /* @__PURE__ */ $constructor("$ZodCheckRegex", (inst, def) => {
  $ZodCheckStringFormat.init(inst, def);
  inst._zod.check = (payload) => {
    def.pattern.lastIndex = 0;
    if (def.pattern.test(payload.value))
      return;
    payload.issues.push({
      origin: "string",
      code: "invalid_format",
      format: "regex",
      input: payload.value,
      pattern: def.pattern.toString(),
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckLowerCase = /* @__PURE__ */ $constructor("$ZodCheckLowerCase", (inst, def) => {
  def.pattern ?? (def.pattern = lowercase);
  $ZodCheckStringFormat.init(inst, def);
});
var $ZodCheckUpperCase = /* @__PURE__ */ $constructor("$ZodCheckUpperCase", (inst, def) => {
  def.pattern ?? (def.pattern = uppercase);
  $ZodCheckStringFormat.init(inst, def);
});
var $ZodCheckIncludes = /* @__PURE__ */ $constructor("$ZodCheckIncludes", (inst, def) => {
  $ZodCheck.init(inst, def);
  const escapedRegex = escapeRegex(def.includes);
  const pattern = new RegExp(typeof def.position === "number" ? `^.{${def.position},}${escapedRegex}` : escapedRegex);
  def.pattern = pattern;
  inst._zod.check = (payload) => {
    if (payload.value.includes(def.includes, def.position))
      return;
    payload.issues.push({
      origin: "string",
      code: "invalid_format",
      format: "includes",
      includes: def.includes,
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckStartsWith = /* @__PURE__ */ $constructor("$ZodCheckStartsWith", (inst, def) => {
  $ZodCheck.init(inst, def);
  const pattern = new RegExp(`^${escapeRegex(def.prefix)}.*`);
  def.pattern ?? (def.pattern = pattern);
  inst._zod.check = (payload) => {
    if (payload.value.startsWith(def.prefix))
      return;
    payload.issues.push({
      origin: "string",
      code: "invalid_format",
      format: "starts_with",
      prefix: def.prefix,
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckEndsWith = /* @__PURE__ */ $constructor("$ZodCheckEndsWith", (inst, def) => {
  $ZodCheck.init(inst, def);
  const pattern = new RegExp(`.*${escapeRegex(def.suffix)}$`);
  def.pattern ?? (def.pattern = pattern);
  inst._zod.check = (payload) => {
    if (payload.value.endsWith(def.suffix))
      return;
    payload.issues.push({
      origin: "string",
      code: "invalid_format",
      format: "ends_with",
      suffix: def.suffix,
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckOverwrite = /* @__PURE__ */ $constructor("$ZodCheckOverwrite", (inst, def) => {
  $ZodCheck.init(inst, def);
  inst._zod.check = (payload) => {
    payload.value = def.tx(payload.value);
  };
});

// node_modules/zod/v4/core/doc.js
class Doc {
  constructor(args = [], closed = {}) {
    this.content = [];
    this.indent = 0;
    this.args = args;
    this.closed = closed;
  }
  indented(fn) {
    this.indent += 1;
    try {
      fn(this);
    } finally {
      this.indent -= 1;
    }
  }
  write(arg) {
    if (typeof arg === "function") {
      arg(this, { execution: "sync" });
      arg(this, { execution: "async" });
      return;
    }
    const content = arg;
    const lines = content.split(`
`).filter((x) => x);
    const minIndent = Math.min(...lines.map((x) => x.length - x.trimStart().length));
    const dedented = lines.map((x) => x.slice(minIndent)).map((x) => " ".repeat(this.indent * 2) + x);
    for (const line of dedented) {
      this.content.push(line);
    }
  }
  compile() {
    const F = Function;
    const content = this?.content ?? [``];
    const factory = new F(...Object.keys(this.closed), `return function (${this.args.join(", ")}) {
${content.join(`
`)}
};`);
    return factory(...Object.values(this.closed));
  }
}

// node_modules/zod/v4/core/versions.js
var version = {
  major: 4,
  minor: 6,
  patch: 7
};

// node_modules/zod/v4/core/schemas.js
var $ZodType = /* @__PURE__ */ $constructor("$ZodType", (inst, def) => {
  var _a;
  inst ?? (inst = {});
  inst._zod.def = def;
  inst._zod.bag = inst._zod.bag || {};
  inst._zod.version = version;
  const defChecks = inst._zod.def.checks;
  const checks = inst._zod.traits.has("$ZodCheck") ? [inst, ...defChecks ?? []] : defChecks?.length ? [...defChecks] : [];
  for (const ch of checks) {
    for (const fn of ch._zod.onattach) {
      fn(inst);
    }
  }
  if (checks.length === 0) {
    (_a = inst._zod).deferred ?? (_a.deferred = []);
    inst._zod.deferred?.push(() => {
      inst._zod.run = inst._zod.parse;
    });
  } else {
    const runChecks = (payload, checks, ctx) => {
      if (payload.memo)
        return payload;
      let isAborted = aborted(payload);
      let asyncResult;
      for (const ch of checks) {
        if (ch._zod.def.when) {
          if (explicitlyAborted(payload))
            continue;
          const shouldRun = ch._zod.def.when(payload);
          if (!shouldRun)
            continue;
        } else if (isAborted) {
          continue;
        }
        const currLen = payload.issues.length;
        const _ = ch._zod.check(payload);
        if (_ instanceof Promise && ctx?.async === false) {
          throw new $ZodAsyncError;
        }
        if (asyncResult || _ instanceof Promise) {
          asyncResult = (asyncResult ?? Promise.resolve()).then(async () => {
            await _;
            const nextLen = payload.issues.length;
            if (nextLen === currLen)
              return;
            attachSchema(payload.issues, currLen, inst);
            if (!isAborted)
              isAborted = aborted(payload, currLen);
          });
        } else {
          const nextLen = payload.issues.length;
          if (nextLen === currLen)
            continue;
          attachSchema(payload.issues, currLen, inst);
          if (!isAborted)
            isAborted = aborted(payload, currLen);
        }
      }
      if (asyncResult) {
        return asyncResult.then(() => {
          return payload;
        });
      }
      return payload;
    };
    const handleCanaryResult = (canary, payload, ctx) => {
      if (aborted(canary)) {
        canary.aborted = true;
        return canary;
      }
      const checkResult = runChecks(payload, checks, ctx);
      if (checkResult instanceof Promise) {
        if (ctx.async === false)
          throw new $ZodAsyncError;
        return checkResult.then((checkResult) => inst._zod.parse(checkResult, ctx));
      }
      return inst._zod.parse(checkResult, ctx);
    };
    inst._zod.run = (payload, ctx) => {
      if (ctx.skipChecks) {
        return inst._zod.parse(payload, ctx);
      }
      if (ctx.direction === "backward") {
        const canary = inst._zod.parse({ value: payload.value, issues: [] }, { ...ctx, skipChecks: true });
        if (canary instanceof Promise) {
          return canary.then((canary) => {
            return handleCanaryResult(canary, payload, ctx);
          });
        }
        return handleCanaryResult(canary, payload, ctx);
      }
      const result = inst._zod.parse(payload, ctx);
      if (result instanceof Promise) {
        if (ctx.async === false)
          throw new $ZodAsyncError;
        return result.then((result) => runChecks(result, checks, ctx));
      }
      return runChecks(result, checks, ctx);
    };
  }
}, {
  get "~standard"() {
    return hide(this, "~standard", standardProps(this));
  },
  set "~standard"(value) {
    own(this, "~standard", value);
  }
});
var toStandardResult = (r, ctx) => r.issues.length ? { issues: r.issues.map((iss) => finalizeIssue(iss, ctx, config())) } : { value: r.value };
async function validateAsync2(inst, value) {
  const ctx = { async: true };
  return toStandardResult(await inst._zod.run({ value, issues: [] }, ctx), ctx);
}
function standardProps(inst) {
  return {
    validate: (value) => {
      const ctx = { async: false };
      try {
        const r = inst._zod.run({ value, issues: [] }, ctx);
        if (!(r instanceof Promise))
          return toStandardResult(r, ctx);
      } catch (_) {}
      return validateAsync2(inst, value);
    },
    vendor: "zod",
    version: 1
  };
}
var $ZodString = /* @__PURE__ */ $constructor("$ZodString", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.pattern = def.pattern ?? anyString;
  inst._zod.parse = (payload, _) => {
    if (def.coerce)
      try {
        payload.value = String(payload.value);
      } catch (_) {}
    if (typeof payload.value === "string")
      return payload;
    payload.issues.push({
      expected: "string",
      code: "invalid_type",
      input: payload.value,
      inst
    });
    return payload;
  };
});
var $ZodStringFormat = /* @__PURE__ */ $constructor("$ZodStringFormat", (inst, def) => {
  $ZodCheckStringFormat.init(inst, def);
  $ZodString.init(inst, def);
});
var $ZodGUID = /* @__PURE__ */ $constructor("$ZodGUID", (inst, def) => {
  def.pattern ?? (def.pattern = guid);
  $ZodStringFormat.init(inst, def);
});
var $ZodUUID = /* @__PURE__ */ $constructor("$ZodUUID", (inst, def) => {
  if (def.version) {
    const versionMap = {
      v1: 1,
      v2: 2,
      v3: 3,
      v4: 4,
      v5: 5,
      v6: 6,
      v7: 7,
      v8: 8
    };
    const v = versionMap[def.version];
    if (v === undefined)
      throw new Error(`Invalid UUID version: "${def.version}"`);
    def.pattern ?? (def.pattern = uuid(v));
  } else
    def.pattern ?? (def.pattern = uuid());
  $ZodStringFormat.init(inst, def);
});
var $ZodEmail = /* @__PURE__ */ $constructor("$ZodEmail", (inst, def) => {
  def.pattern ?? (def.pattern = email);
  $ZodStringFormat.init(inst, def);
});
var URL_BAD_FORMAT = 1;
var URL_UNPARSEABLE = 2;
function canParseURL(input) {
  try {
    if (typeof URL !== "undefined" && typeof URL.canParse === "function")
      return URL.canParse(input);
    new URL(input);
    return true;
  } catch {
    return false;
  }
}
function validateURL(trimmed, def) {
  if (!("normalize" in def) && !("hostname" in def) && !("protocol" in def)) {
    return canParseURL(trimmed) || URL_UNPARSEABLE;
  }
  return parseURLObject(trimmed, def);
}
function parseURLObject(trimmed, def) {
  if (!def.normalize && def.protocol?.source === httpProtocol.source && !/^https?:\/\//i.test(trimmed)) {
    return URL_BAD_FORMAT;
  }
  try {
    if (typeof URL !== "undefined") {
      const URLStatic = URL;
      if (typeof URLStatic.parse === "function")
        return URLStatic.parse(trimmed) ?? URL_UNPARSEABLE;
    }
    return new URL(trimmed);
  } catch {
    return URL_UNPARSEABLE;
  }
}
var asciiTabOrNewline = /[\t\n\r]/g;
function stripTabAndNewline(value) {
  return value.replace(asciiTabOrNewline, "");
}
function urlHostnameOk(url, hostname) {
  hostname.lastIndex = 0;
  return hostname.test(url.hostname);
}
function urlProtocolOk(url, protocol) {
  protocol.lastIndex = 0;
  return protocol.test(url.protocol.endsWith(":") ? url.protocol.slice(0, -1) : url.protocol);
}
var $ZodURL = /* @__PURE__ */ $constructor("$ZodURL", (inst, def) => {
  $ZodStringFormat.init(inst, def);
  inst._zod.check = (payload) => {
    try {
      const trimmed = payload.value.trim();
      const url = validateURL(trimmed, def);
      if (url === URL_BAD_FORMAT) {
        payload.issues.push({
          code: "invalid_format",
          format: "url",
          note: "Invalid URL format",
          input: payload.value,
          inst,
          continue: !def.abort
        });
        return;
      }
      if (url === URL_UNPARSEABLE) {
        payload.issues.push({
          code: "invalid_format",
          format: "url",
          input: payload.value,
          inst,
          continue: !def.abort
        });
        return;
      }
      if (url === true) {
        payload.value = stripTabAndNewline(trimmed);
        return;
      }
      if (def.hostname && !urlHostnameOk(url, def.hostname)) {
        payload.issues.push({
          code: "invalid_format",
          format: "url",
          note: "Invalid hostname",
          pattern: def.hostname.source,
          input: payload.value,
          inst,
          continue: !def.abort
        });
      }
      if (def.protocol && !urlProtocolOk(url, def.protocol)) {
        payload.issues.push({
          code: "invalid_format",
          format: "url",
          note: "Invalid protocol",
          pattern: def.protocol.source,
          input: payload.value,
          inst,
          continue: !def.abort
        });
      }
      payload.value = def.normalize ? url.href : stripTabAndNewline(trimmed);
      return;
    } catch (_) {
      payload.issues.push({
        code: "invalid_format",
        format: "url",
        input: payload.value,
        inst,
        continue: !def.abort
      });
    }
  };
});
var $ZodEmoji = /* @__PURE__ */ $constructor("$ZodEmoji", (inst, def) => {
  def.pattern ?? (def.pattern = emoji());
  $ZodStringFormat.init(inst, def);
});
var $ZodNanoID = /* @__PURE__ */ $constructor("$ZodNanoID", (inst, def) => {
  if (def.length !== undefined && (!Number.isInteger(def.length) || def.length < 1))
    throw new Error(`Invalid nanoid length: ${def.length}`);
  def.pattern ?? (def.pattern = def.length === undefined ? nanoid : nanoidOfLength(def.length));
  $ZodStringFormat.init(inst, def);
});
var $ZodCUID = /* @__PURE__ */ $constructor("$ZodCUID", (inst, def) => {
  def.pattern ?? (def.pattern = cuid);
  $ZodStringFormat.init(inst, def);
});
var $ZodCUID2 = /* @__PURE__ */ $constructor("$ZodCUID2", (inst, def) => {
  def.pattern ?? (def.pattern = cuid2);
  $ZodStringFormat.init(inst, def);
});
var $ZodULID = /* @__PURE__ */ $constructor("$ZodULID", (inst, def) => {
  def.pattern ?? (def.pattern = ulid);
  $ZodStringFormat.init(inst, def);
});
var $ZodXID = /* @__PURE__ */ $constructor("$ZodXID", (inst, def) => {
  def.pattern ?? (def.pattern = xid);
  $ZodStringFormat.init(inst, def);
});
var $ZodKSUID = /* @__PURE__ */ $constructor("$ZodKSUID", (inst, def) => {
  def.pattern ?? (def.pattern = ksuid);
  $ZodStringFormat.init(inst, def);
});
var $ZodISODateTime = /* @__PURE__ */ $constructor("$ZodISODateTime", (inst, def) => {
  def.pattern ?? (def.pattern = datetime(def));
  $ZodStringFormat.init(inst, def);
});
var $ZodISODate = /* @__PURE__ */ $constructor("$ZodISODate", (inst, def) => {
  def.pattern ?? (def.pattern = date);
  $ZodStringFormat.init(inst, def);
});
var $ZodISOTime = /* @__PURE__ */ $constructor("$ZodISOTime", (inst, def) => {
  def.pattern ?? (def.pattern = time(def));
  $ZodStringFormat.init(inst, def);
});
var $ZodISODuration = /* @__PURE__ */ $constructor("$ZodISODuration", (inst, def) => {
  def.pattern ?? (def.pattern = duration);
  $ZodStringFormat.init(inst, def);
});
var $ZodIPv4 = /* @__PURE__ */ $constructor("$ZodIPv4", (inst, def) => {
  def.pattern ?? (def.pattern = ipv4);
  $ZodStringFormat.init(inst, def);
});
var ipv6Alphabet = /^[0-9a-fA-F:.]+$/;
function isValidIPv6(value) {
  if (!ipv6Alphabet.test(value))
    return false;
  return canParseURL(`http://[${value}]`);
}
var $ZodIPv6 = /* @__PURE__ */ $constructor("$ZodIPv6", (inst, def) => {
  def.pattern ?? (def.pattern = ipv6);
  $ZodStringFormat.init(inst, def);
  inst._zod.check = (payload) => {
    if (!isValidIPv6(payload.value)) {
      payload.issues.push({
        code: "invalid_format",
        format: "ipv6",
        input: payload.value,
        inst,
        continue: !def.abort
      });
    }
  };
});
var $ZodCIDRv4 = /* @__PURE__ */ $constructor("$ZodCIDRv4", (inst, def) => {
  def.pattern ?? (def.pattern = cidrv4);
  $ZodStringFormat.init(inst, def);
});
function isValidCIDRv6(value) {
  const parts = value.split("/");
  if (parts.length !== 2)
    return false;
  const [address, prefix] = parts;
  if (!prefix)
    return false;
  const prefixNum = Number(prefix);
  if (`${prefixNum}` !== prefix)
    return false;
  if (prefixNum < 0 || prefixNum > 128)
    return false;
  return isValidIPv6(address);
}
var $ZodCIDRv6 = /* @__PURE__ */ $constructor("$ZodCIDRv6", (inst, def) => {
  def.pattern ?? (def.pattern = cidrv6);
  $ZodStringFormat.init(inst, def);
  inst._zod.check = (payload) => {
    if (!isValidCIDRv6(payload.value)) {
      payload.issues.push({
        code: "invalid_format",
        format: "cidrv6",
        input: payload.value,
        inst,
        continue: !def.abort
      });
    }
  };
});
function isValidBase64(data) {
  if (data === "")
    return true;
  if (/\s/.test(data))
    return false;
  if (data.length % 4 !== 0)
    return false;
  try {
    atob(data);
    return true;
  } catch {
    return false;
  }
}
var base64Charset = /^[0-9a-zA-Z+/]*={0,2}$/;
var $ZodBase64 = /* @__PURE__ */ $constructor("$ZodBase64", (inst, def) => {
  def.pattern ?? (def.pattern = base64Charset);
  $ZodStringFormat.init(inst, def);
  inst._zod.check = (payload) => {
    if (isValidBase64(payload.value))
      return;
    payload.issues.push({
      code: "invalid_format",
      format: "base64",
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var base64urlCharset = /^[A-Za-z0-9_-]*$/;
function isValidBase64URL(data) {
  if (!base64urlCharset.test(data))
    return false;
  const base64 = data.replace(/[-_]/g, (c) => c === "-" ? "+" : "/");
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
  return isValidBase64(padded);
}
var $ZodBase64URL = /* @__PURE__ */ $constructor("$ZodBase64URL", (inst, def) => {
  def.pattern ?? (def.pattern = base64urlCharset);
  $ZodStringFormat.init(inst, def);
  inst._zod.check = (payload) => {
    if (isValidBase64URL(payload.value))
      return;
    payload.issues.push({
      code: "invalid_format",
      format: "base64url",
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodE164 = /* @__PURE__ */ $constructor("$ZodE164", (inst, def) => {
  def.pattern ?? (def.pattern = e164);
  $ZodStringFormat.init(inst, def);
});
function isValidJWT(token, algorithm = null) {
  try {
    const tokensParts = token.split(".");
    if (tokensParts.length !== 3)
      return false;
    const [header] = tokensParts;
    if (!header)
      return false;
    const parsedHeader = JSON.parse(atob(header));
    if ("typ" in parsedHeader && parsedHeader?.typ !== "JWT")
      return false;
    if (!parsedHeader.alg)
      return false;
    if (algorithm && (!("alg" in parsedHeader) || parsedHeader.alg !== algorithm))
      return false;
    return true;
  } catch {
    return false;
  }
}
var $ZodJWT = /* @__PURE__ */ $constructor("$ZodJWT", (inst, def) => {
  $ZodStringFormat.init(inst, def);
  inst._zod.check = (payload) => {
    if (isValidJWT(payload.value, def.alg))
      return;
    payload.issues.push({
      code: "invalid_format",
      format: "jwt",
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodNumber = /* @__PURE__ */ $constructor("$ZodNumber", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.pattern = number;
  inst._zod.parse = (payload, _ctx) => {
    if (def.coerce)
      try {
        payload.value = Number(payload.value);
      } catch (_) {}
    const input = payload.value;
    if (typeof input === "number" && !Number.isNaN(input) && Number.isFinite(input)) {
      return payload;
    }
    const received = typeof input === "number" ? Number.isNaN(input) ? "NaN" : !Number.isFinite(input) ? String(input) : undefined : undefined;
    payload.issues.push({
      expected: "number",
      code: "invalid_type",
      input,
      inst,
      ...received ? { received } : {}
    });
    return payload;
  };
});
var $ZodNumberFormat = /* @__PURE__ */ $constructor("$ZodNumberFormat", (inst, def) => {
  $ZodCheckNumberFormat.init(inst, def);
  $ZodNumber.init(inst, def);
});
var $ZodBoolean = /* @__PURE__ */ $constructor("$ZodBoolean", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.pattern = boolean;
  inst._zod.parse = (payload, _ctx) => {
    if (def.coerce)
      try {
        payload.value = Boolean(payload.value);
      } catch (_) {}
    const input = payload.value;
    if (typeof input === "boolean")
      return payload;
    payload.issues.push({
      expected: "boolean",
      code: "invalid_type",
      input,
      inst
    });
    return payload;
  };
});
var $ZodUnknown = /* @__PURE__ */ $constructor("$ZodUnknown", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.parse = (payload) => payload;
});
var $ZodNever = /* @__PURE__ */ $constructor("$ZodNever", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.parse = (payload, _ctx) => {
    payload.issues.push({
      expected: "never",
      code: "invalid_type",
      input: payload.value,
      inst
    });
    return payload;
  };
});
function capSize(inst, size) {
  const caps = sizeCaps(inst._zod.def.checks);
  if (!caps.length)
    return;
  const cap = Math.min(...caps.map((c) => c[0]));
  const parse = inst._zod.parse;
  inst._zod.parse = (payload, ctx) => {
    const n = size(payload.value);
    if (n > cap && !ctx?.skipChecks && ctx?.direction !== "backward") {
      for (const [max, ch] of sizeCaps(inst._zod.def.checks)) {
        if (n > max && ch._zod.def.when(payload)) {
          const start = payload.issues.length;
          ch._zod.check(payload);
          payload.issues[start].continue = false;
          attachSchema(payload.issues, start, inst);
          return payload;
        }
      }
    }
    return parse(payload, ctx);
  };
}
var arraySize = (input) => Array.isArray(input) ? input.length : -1;
function handleArrayResult(result, final, index) {
  if (result.issues.length) {
    final.issues.push(...prefixIssues(index, result.issues));
  }
  final.value[index] = result.value;
}
var $ZodArray = /* @__PURE__ */ $constructor("$ZodArray", (inst, def) => {
  $ZodType.init(inst, def);
  const memo = globalConfig.memoizer;
  memo?.attach(inst);
  inst._zod.parse = (payload, ctx) => {
    const input = payload.value;
    if (!Array.isArray(input)) {
      payload.issues.push({
        expected: "array",
        code: "invalid_type",
        input,
        inst
      });
      return payload;
    }
    payload.value = memo ? memo.alloc(inst, payload, Array(input.length), ctx) : Array(input.length);
    const proms = [];
    const abortEarly = ctx?.abortEarly;
    for (let i = 0;i < input.length; i++) {
      const item = input[i];
      const result = def.element._zod.run({
        value: item,
        issues: []
      }, ctx);
      if (result instanceof Promise) {
        proms.push(result.then((result) => handleArrayResult(result, payload, i)));
      } else {
        handleArrayResult(result, payload, i);
        if (abortEarly && result.issues.length !== 0 && aborted(result))
          break;
      }
    }
    if (proms.length) {
      return Promise.all(proms).then(() => payload);
    }
    return payload;
  };
  capSize(inst, arraySize);
});
function handlePropertyResult(result, final, key, input, optin, optout) {
  const isPresent = key in input;
  const isOptionalOut = optout === "optional";
  if (!isPresent && isOptionalOut && optin === "optional") {
    return;
  }
  if (result.issues.length) {
    if (optin !== undefined && isOptionalOut && !isPresent) {
      return;
    }
    final.issues.push(...prefixIssues(key, result.issues));
  }
  if (!isPresent && optin === undefined) {
    if (!result.issues.length) {
      final.issues.push({
        code: "invalid_type",
        expected: "nonoptional",
        input: undefined,
        path: [key]
      });
    }
    return;
  }
  if (result.value === undefined) {
    if (isPresent || optin === "defaulted" && !isOptionalOut) {
      final.value[key] = undefined;
    }
  } else {
    final.value[key] = result.value;
  }
}
var NO_SYMBOL_KEYS = [];
function normalizeDef(def) {
  const keys = Object.keys(def.shape);
  const ownSymbols = Object.getOwnPropertySymbols(def.shape);
  const symbolKeys = ownSymbols.length ? ownSymbols : NO_SYMBOL_KEYS;
  const allKeys = symbolKeys.length ? [...keys, ...symbolKeys] : keys;
  for (const k of allKeys) {
    if (!def.shape?.[k]?._zod?.traits?.has("$ZodType")) {
      throw new Error(`Invalid element at key "${String(k)}": expected a Zod schema`);
    }
  }
  const okeys = optionalKeys(def.shape);
  return {
    ...def,
    allKeys,
    symbolKeys,
    keySet: new Set(keys),
    numKeys: keys.length,
    optionalKeys: new Set(okeys)
  };
}
function handleCatchall(proms, input, payload, ctx, def, inst, abortEarly) {
  const unrecognized = [];
  const keySet = def.keySet;
  const _catchall = def.catchall._zod;
  const t = _catchall.def.type;
  const optin = _catchall.optin;
  const optout = _catchall.optout;
  let seen = 0;
  for (const key in input) {
    if (abortEarly && payload.issues.length !== seen) {
      if (aborted(payload, seen))
        break;
      seen = payload.issues.length;
    }
    if (keySet.has(key))
      continue;
    if (key === "__proto__") {
      if (t === "never")
        unrecognized.push(key);
      continue;
    }
    if (t === "never") {
      unrecognized.push(key);
      continue;
    }
    const r = _catchall.run({ value: input[key], issues: [] }, ctx);
    if (r instanceof Promise) {
      proms.push(r.then((r) => handlePropertyResult(r, payload, key, input, optin, optout)));
    } else {
      handlePropertyResult(r, payload, key, input, optin, optout);
    }
  }
  if (unrecognized.length) {
    payload.issues.push({
      code: "unrecognized_keys",
      keys: unrecognized,
      input,
      inst,
      continue: true
    });
  }
  if (!proms.length)
    return payload;
  return Promise.all(proms).then(() => {
    return payload;
  });
}
var $ZodObject = /* @__PURE__ */ $constructor("$ZodObject", (inst, def) => {
  $ZodType.init(inst, def);
  const desc = Object.getOwnPropertyDescriptor(def, "shape");
  const sh = desc?.get ? desc.get.raw : def.shape ?? {};
  if (sh) {
    const get = () => {
      const newSh = { ...sh };
      Object.defineProperty(def, "shape", { value: newSh });
      get.raw = newSh;
      return newSh;
    };
    get.raw = sh;
    Object.defineProperty(def, "shape", { get });
  }
  const _normalized = cached(() => normalizeDef(def));
  defineLazyInternal(inst, "propValues", (zod) => {
    const shape = zod.def.shape;
    const propValues = {};
    for (const key in shape) {
      const field = shape[key]._zod;
      if (field.values) {
        if (!Object.prototype.hasOwnProperty.call(propValues, key)) {
          assignProp(propValues, key, new Set);
        }
        for (const v of field.values)
          propValues[key].add(v);
        if (field.optin !== undefined)
          propValues[key].add(undefined);
      }
    }
    return propValues;
  });
  const isObject2 = isObject;
  const catchall = def.catchall;
  let value;
  const memo = globalConfig.memoizer;
  memo?.attach(inst);
  inst._zod.parse = (payload, ctx) => {
    value ?? (value = _normalized.value);
    const input = payload.value;
    if (!isObject2(input)) {
      payload.issues.push({
        expected: "object",
        code: "invalid_type",
        input,
        inst
      });
      return payload;
    }
    payload.value = memo ? memo.alloc(inst, payload, {}, ctx) : {};
    const proms = [];
    const shape = value.shape;
    const abortEarly = ctx?.abortEarly;
    let seen = payload.issues.length;
    for (const key of value.allKeys) {
      if (abortEarly && payload.issues.length !== seen) {
        if (aborted(payload, seen))
          break;
        seen = payload.issues.length;
      }
      if (key === "__proto__")
        continue;
      const el = shape[key];
      const optin = el._zod.optin;
      const optout = el._zod.optout;
      const r = el._zod.run({ value: input[key], issues: [] }, ctx);
      if (r instanceof Promise) {
        proms.push(r.then((r) => handlePropertyResult(r, payload, key, input, optin, optout)));
      } else {
        handlePropertyResult(r, payload, key, input, optin, optout);
      }
    }
    if (!catchall) {
      return proms.length ? Promise.all(proms).then(() => payload) : payload;
    }
    return handleCatchall(proms, input, payload, ctx, _normalized.value, inst, abortEarly === true);
  };
});
var $ZodObjectJIT = /* @__PURE__ */ $constructor("$ZodObjectJIT", (inst, def) => {
  $ZodObject.init(inst, def);
  const superParse = inst._zod.parse;
  const _normalized = cached(() => normalizeDef(def));
  const memo = globalConfig.memoizer;
  const generateFastpass = (shape) => {
    const normalized = _normalized.value;
    const syms = normalized.symbolKeys;
    const doc = new Doc(["payload", "ctx"], { shape, inst, memo, syms });
    const parseStr = (k) => `shape[${k}]._zod.run({ value: input[${k}], issues: [] }, ctx)`;
    const prefixStr = (id, k) => `
          let ${id}_ab = false;
          for (let i = 0; i < ${id}.issues.length; i++) {
            const iss = ${id}.issues[i];
            iss.path = iss.path ? [${k}, ...iss.path] : [${k}];
            payload.issues.push(iss);
            if (iss.continue !== true) ${id}_ab = true;
          }
          if (${id}_ab && ctx && ctx.abortEarly) {
            payload.value = newResult;
            return payload;
          }`;
    doc.write(`const input = payload.value;`);
    const ids = Object.create(null);
    let counter = 0;
    for (const key of normalized.allKeys) {
      ids[key] = `key_${counter++}`;
    }
    doc.write(memo ? `const newResult = memo.alloc(inst, payload, {}, ctx);` : `const newResult = {};`);
    for (const key of normalized.allKeys) {
      if (key === "__proto__")
        continue;
      const id = ids[key];
      const k = typeof key === "symbol" ? `syms[${syms.indexOf(key)}]` : esc(key);
      const isPresent = `${k} in input`;
      const schema = shape[key];
      const optin = schema?._zod?.optin;
      const isOptionalIn = optin !== undefined;
      const isOptionalOut = schema?._zod?.optout === "optional";
      doc.write(`const ${id} = ${parseStr(k)};`);
      if (isOptionalIn && isOptionalOut) {
        const assign = optin === "optional" ? `${id}_present` : `${id}.value !== undefined || ${id}_present`;
        doc.write(`
        const ${id}_present = ${isPresent};
        if (!${id}.issues.length || ${id}_present) {
          if (${id}.issues.length) {${prefixStr(id, k)}
          }

          if (${assign}) {
            newResult[${k}] = ${id}.value;
          }
        }

      `);
      } else if (!isOptionalIn) {
        doc.write(`
        const ${id}_present = ${isPresent};
        if (${id}.issues.length) {${prefixStr(id, k)}
        }
        if (!${id}_present && !${id}.issues.length) {
          payload.issues.push({
            code: "invalid_type",
            expected: "nonoptional",
            input: undefined,
            path: [${k}]
          });
          if (ctx && ctx.abortEarly) {
            payload.value = newResult;
            return payload;
          }
        }

        if (${id}_present) {
          newResult[${k}] = ${id}.value;
        }

      `);
      } else {
        doc.write(`
        if (${id}.issues.length) {${prefixStr(id, k)}
        }
      `);
        if (optin === "defaulted") {
          doc.write(`newResult[${k}] = ${id}.value;`);
        } else {
          doc.write(`
        if (${id}.value !== undefined || ${isPresent}) {
          newResult[${k}] = ${id}.value;
        }
      `);
        }
      }
    }
    doc.write(`payload.value = newResult;`);
    doc.write(`return payload;`);
    return doc.compile();
  };
  let fastpass;
  const isObject2 = isObject;
  const jit = !globalConfig.jitless;
  const allowsEval2 = allowsEval;
  const fastEnabled = jit && allowsEval2.value;
  const catchall = def.catchall;
  let value;
  inst._zod.parse = (payload, ctx) => {
    value ?? (value = _normalized.value);
    const input = payload.value;
    if (!isObject2(input)) {
      payload.issues.push({
        expected: "object",
        code: "invalid_type",
        input,
        inst
      });
      return payload;
    }
    if (jit && fastEnabled && ctx?.async === false && ctx.jitless !== true) {
      if (!fastpass)
        fastpass = generateFastpass(def.shape);
      payload = fastpass(payload, ctx);
      if (!catchall)
        return payload;
      return handleCatchall([], input, payload, ctx, value, inst, ctx?.abortEarly === true);
    }
    return superParse(payload, ctx);
  };
});
function handleUnionResults(results, final, inst, ctx) {
  for (const result of results) {
    if (result.issues.length === 0) {
      final.value = result.value;
      return final;
    }
  }
  const nonaborted = results.filter((r) => !aborted(r));
  if (nonaborted.length === 1) {
    final.value = nonaborted[0].value;
    return nonaborted[0];
  }
  final.issues.push({
    code: "invalid_union",
    input: final.value,
    inst,
    errors: results.map((result) => result.issues.map((iss) => finalizeIssue(iss, ctx, config())))
  });
  return final;
}
var $ZodUnion = /* @__PURE__ */ $constructor("$ZodUnion", (inst, def) => {
  $ZodType.init(inst, def);
  defineLazyInternal(inst, "optin", (zod) => zod.def.options.some((o) => o._zod.optin === "defaulted") ? "defaulted" : zod.def.options.some((o) => o._zod.optin !== undefined) ? "optional" : undefined);
  defineLazyInternal(inst, "optout", (zod) => zod.def.options.some((o) => o._zod.optout === "optional") ? "optional" : undefined);
  defineLazyInternal(inst, "values", (zod) => {
    if (zod.def.options.every((o) => o._zod.values)) {
      return new Set(zod.def.options.flatMap((option) => Array.from(option._zod.values)));
    }
    return;
  });
  defineLazyInternal(inst, "pattern", (zod) => {
    if (zod.def.options.every((o) => o._zod.pattern)) {
      const patterns = zod.def.options.map((o) => o._zod.pattern);
      return new RegExp(`^(${patterns.map((p) => cleanRegex(p.source)).join("|")})$`);
    }
    return;
  });
  const first = def.options.length === 1 ? def.options[0]._zod.run : null;
  inst._zod.parse = (payload, ctx) => {
    if (first) {
      return first(payload, ctx);
    }
    let async = false;
    const results = [];
    for (const option of def.options) {
      const result = option._zod.run({
        value: payload.value,
        issues: []
      }, ctx);
      if (result instanceof Promise) {
        results.push(result);
        async = true;
      } else {
        if (result.issues.length === 0)
          return result;
        results.push(result);
      }
    }
    if (!async)
      return handleUnionResults(results, payload, inst, ctx);
    return Promise.all(results).then((results) => {
      return handleUnionResults(results, payload, inst, ctx);
    });
  };
});
function discriminatorMap(def) {
  const map = new Map;
  for (const option of def.options) {
    const values = option._zod.propValues?.[def.discriminator];
    if (!values || values.size === 0)
      throw new Error(`Invalid discriminated union option at index "${def.options.indexOf(option)}"`);
    for (const value of values) {
      if (map.has(value)) {
        if (value !== undefined)
          throw new Error(`Duplicate discriminator value "${String(value)}"`);
        map.set(value, null);
      } else {
        map.set(value, option);
      }
    }
  }
  return map;
}
var $ZodDiscriminatedUnion = /* @__PURE__ */ $constructor("$ZodDiscriminatedUnion", (inst, def) => {
  def.inclusive = false;
  $ZodUnion.init(inst, def);
  const _super = inst._zod.parse;
  defineLazyInternal(inst, "propValues", (zod) => {
    const propValues = {};
    let undefinedCount = 0;
    for (const option of zod.def.options) {
      const pv = option._zod.propValues;
      if (!pv || Object.keys(pv).length === 0)
        throw new Error(`Invalid discriminated union option at index "${zod.def.options.indexOf(option)}"`);
      if (pv[zod.def.discriminator]?.has(undefined))
        undefinedCount++;
      for (const [k, v] of Object.entries(pv)) {
        if (!Object.prototype.hasOwnProperty.call(propValues, k)) {
          assignProp(propValues, k, new Set);
        }
        for (const val of v) {
          propValues[k].add(val);
        }
      }
    }
    if (!zod.def.unionFallback && undefinedCount > 1)
      propValues[zod.def.discriminator]?.delete(undefined);
    return propValues;
  });
  def.options.forEach((option, i) => {
    const propShape = rawShape(option._zod.def);
    if (propShape && !Object.prototype.hasOwnProperty.call(propShape, def.discriminator)) {
      throw new Error(`Invalid discriminated union option at index "${i}"`);
    }
  });
  const disc = cached(() => discriminatorMap(def));
  inst._zod.parse = (payload, ctx) => {
    const input = payload.value;
    if (!isObject(input)) {
      payload.issues.push({
        code: "invalid_type",
        expected: "object",
        input,
        inst
      });
      return payload;
    }
    const value = input?.[def.discriminator];
    const opt = disc.value.get(value);
    if (opt && (value !== undefined || ctx.direction !== "backward")) {
      return opt._zod.run(payload, ctx);
    }
    if (def.unionFallback || ctx.direction === "backward") {
      return _super(payload, ctx);
    }
    payload.issues.push({
      code: "invalid_union",
      errors: [],
      note: "No matching discriminator",
      discriminator: def.discriminator,
      options: Array.from(disc.value.keys()).filter((value) => disc.value.get(value) !== null),
      input,
      path: [def.discriminator],
      inst
    });
    return payload;
  };
});
var $ZodIntersection = /* @__PURE__ */ $constructor("$ZodIntersection", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.parse = (payload, ctx) => {
    const input = payload.value;
    const left = def.left._zod.run({ value: input, issues: [] }, ctx);
    const right = def.right._zod.run({ value: input, issues: [] }, ctx);
    const async = left instanceof Promise || right instanceof Promise;
    if (async) {
      return Promise.all([left, right]).then(([left, right]) => {
        return handleIntersectionResults(payload, left, right);
      });
    }
    return handleIntersectionResults(payload, left, right);
  };
});
function mergeValues(a, b) {
  if (a === b) {
    return { valid: true, data: a };
  }
  if (a instanceof Date && b instanceof Date && +a === +b) {
    return { valid: true, data: a };
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const bKeys = Object.keys(b);
    const sharedKeys = Object.keys(a).filter((key) => bKeys.indexOf(key) !== -1);
    const newObj = { ...a, ...b };
    if (Object.prototype.hasOwnProperty.call(newObj, "__proto__"))
      delete newObj.__proto__;
    for (const key of sharedKeys) {
      if (key === "__proto__")
        continue;
      const sharedValue = mergeValues(a[key], b[key]);
      if (!sharedValue.valid) {
        return {
          valid: false,
          mergeErrorPath: [key, ...sharedValue.mergeErrorPath]
        };
      }
      newObj[key] = sharedValue.data;
    }
    return { valid: true, data: newObj };
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) {
      return { valid: false, mergeErrorPath: [] };
    }
    const newArray = [];
    for (let index = 0;index < a.length; index++) {
      const itemA = a[index];
      const itemB = b[index];
      const sharedValue = mergeValues(itemA, itemB);
      if (!sharedValue.valid) {
        return {
          valid: false,
          mergeErrorPath: [index, ...sharedValue.mergeErrorPath]
        };
      }
      newArray.push(sharedValue.data);
    }
    return { valid: true, data: newArray };
  }
  return { valid: false, mergeErrorPath: [] };
}
function handleIntersectionResults(result, left, right) {
  const unrecKeys = new Map;
  let unrecIssue;
  const keyIssues = new Map;
  const collect = (iss, side) => {
    let keys;
    if (iss.code === "unrecognized_keys" && !iss.path?.length) {
      unrecIssue ?? (unrecIssue = iss);
      keys = iss.keys;
    } else if (iss.code === "invalid_key" && iss.origin === "record" && iss.path?.length === 1) {
      const k = String(iss.path[0]);
      if (!keyIssues.has(k))
        keyIssues.set(k, iss);
      keys = [k];
    } else {
      return false;
    }
    for (const k of keys) {
      if (!unrecKeys.has(k))
        unrecKeys.set(k, {});
      unrecKeys.get(k)[side] = true;
    }
    return true;
  };
  for (const iss of left.issues) {
    if (!collect(iss, "l"))
      result.issues.push(iss);
  }
  for (const iss of right.issues) {
    if (!collect(iss, "r"))
      result.issues.push(iss);
  }
  const bothKeys = [...unrecKeys].filter(([, f]) => f.l && f.r).map(([k]) => k);
  if (bothKeys.length) {
    const aggregated = unrecIssue ? bothKeys.filter((k) => unrecIssue.keys.includes(k)) : [];
    if (aggregated.length)
      result.issues.push({ ...unrecIssue, keys: aggregated });
    for (const k of bothKeys) {
      if (!aggregated.includes(k) && keyIssues.has(k))
        result.issues.push(keyIssues.get(k));
    }
  }
  const merged = mergeValues(left.value, right.value);
  if (!merged.valid) {
    if (aborted(result))
      return result;
    throw new Error(`Unmergable intersection. Error path: ` + `${JSON.stringify(merged.mergeErrorPath)}`);
  }
  result.value = merged.data;
  return result;
}
var $ZodEnum = /* @__PURE__ */ $constructor("$ZodEnum", (inst, def) => {
  $ZodType.init(inst, def);
  const values = getEnumValues(def.entries);
  const valuesSet = new Set(values);
  inst._zod.values = valuesSet;
  defineLazyInternal(inst, "pattern", (zod) => {
    const patternValues = getEnumValues(zod.def.entries).filter((k) => propertyKeyTypes.has(typeof k));
    return new RegExp(patternValues.length ? `^(${patternValues.map((o) => escapeRegex(o.toString())).join("|")})$` : "^[^\\s\\S]$");
  });
  inst._zod.parse = (payload, _ctx) => {
    const input = payload.value;
    if (valuesSet.has(input)) {
      return payload;
    }
    payload.issues.push({
      code: "invalid_value",
      values,
      input,
      inst
    });
    return payload;
  };
});
var $ZodLiteral = /* @__PURE__ */ $constructor("$ZodLiteral", (inst, def) => {
  $ZodType.init(inst, def);
  const values = new Set(def.values);
  inst._zod.values = values;
  defineLazyInternal(inst, "pattern", (zod) => {
    const vals = zod.def.values;
    return new RegExp(vals.length ? `^(${vals.map((o) => typeof o === "string" ? escapeRegex(o) : o ? escapeRegex(o.toString()) : String(o)).join("|")})$` : "^[^\\s\\S]$");
  });
  inst._zod.parse = (payload, _ctx) => {
    const input = payload.value;
    if (values.has(input)) {
      return payload;
    }
    payload.issues.push({
      code: "invalid_value",
      values: def.values,
      input,
      inst
    });
    return payload;
  };
});
var $ZodTransform = /* @__PURE__ */ $constructor("$ZodTransform", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.optin = "optional";
  globalConfig.memoizer?.guard(inst);
  inst._zod.parse = (payload, ctx) => {
    if (ctx.direction === "backward") {
      throw new $ZodEncodeError(inst.constructor.name);
    }
    const _out = def.transform(payload.value, payload);
    if (ctx.async) {
      const output = _out instanceof Promise ? _out : Promise.resolve(_out);
      return output.then((output) => {
        payload.value = output;
        return payload;
      });
    }
    if (_out instanceof Promise) {
      throw new $ZodAsyncError;
    }
    payload.value = _out;
    return payload;
  };
});
function handleOptionalResult(payload, result) {
  payload.value = result.issues.length ? undefined : result.value;
  return payload;
}
var $ZodOptional = /* @__PURE__ */ $constructor("$ZodOptional", (inst, def) => {
  $ZodType.init(inst, def);
  defineLazyInternal(inst, "optin", (zod) => zod.def.innerType._zod.optin === "defaulted" ? "defaulted" : "optional");
  inst._zod.optout = "optional";
  defineLazyInternal(inst, "values", (zod) => {
    const values = zod.def.innerType._zod.values;
    return values ? new Set([...values, undefined]) : undefined;
  });
  defineLazyInternal(inst, "pattern", (zod) => {
    const pattern = zod.def.innerType._zod.pattern;
    return pattern ? new RegExp(`^(${cleanRegex(pattern.source)})?$`) : undefined;
  });
  inst._zod.parse = (payload, ctx) => {
    if (payload.value === undefined) {
      if (def.innerType._zod.optin !== "defaulted")
        return payload;
      const result = def.innerType._zod.run({ value: payload.value, issues: [] }, ctx);
      if (result instanceof Promise)
        return result.then((result) => handleOptionalResult(payload, result));
      return handleOptionalResult(payload, result);
    }
    return def.innerType._zod.run(payload, ctx);
  };
});
var $ZodExactOptional = /* @__PURE__ */ $constructor("$ZodExactOptional", (inst, def) => {
  $ZodOptional.init(inst, def);
  defineLazyInternal(inst, "values", (zod) => zod.def.innerType._zod.values);
  defineLazyInternal(inst, "pattern", (zod) => zod.def.innerType._zod.pattern);
  inst._zod.parse = (payload, ctx) => {
    return def.innerType._zod.run(payload, ctx);
  };
});
var $ZodNullable = /* @__PURE__ */ $constructor("$ZodNullable", (inst, def) => {
  $ZodType.init(inst, def);
  defineLazyInternal(inst, "optin", (zod) => zod.def.innerType._zod.optin);
  defineLazyInternal(inst, "optout", (zod) => zod.def.innerType._zod.optout);
  defineLazyInternal(inst, "pattern", (zod) => {
    const pattern = zod.def.innerType._zod.pattern;
    return pattern ? new RegExp(`^(${cleanRegex(pattern.source)}|null)$`) : undefined;
  });
  defineLazyInternal(inst, "values", (zod) => {
    return zod.def.innerType._zod.values ? new Set([...zod.def.innerType._zod.values, null]) : undefined;
  });
  inst._zod.parse = (payload, ctx) => {
    if (payload.value === null)
      return payload;
    return def.innerType._zod.run(payload, ctx);
  };
});
var $ZodDefault = /* @__PURE__ */ $constructor("$ZodDefault", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.optin = "defaulted";
  defineLazyInternal(inst, "values", (zod) => zod.def.innerType._zod.values);
  inst._zod.parse = (payload, ctx) => {
    if (ctx.direction === "backward") {
      return def.innerType._zod.run(payload, ctx);
    }
    if (payload.value === undefined) {
      payload.value = def.defaultValue;
      return payload;
    }
    const result = def.innerType._zod.run(payload, ctx);
    if (result instanceof Promise) {
      return result.then((result) => handleDefaultResult(result, def));
    }
    return handleDefaultResult(result, def);
  };
});
function handleDefaultResult(payload, def) {
  if (payload.value === undefined) {
    payload.value = def.defaultValue;
  }
  return payload;
}
var $ZodPrefault = /* @__PURE__ */ $constructor("$ZodPrefault", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.optin = "defaulted";
  defineLazyInternal(inst, "values", (zod) => zod.def.innerType._zod.values);
  inst._zod.parse = (payload, ctx) => {
    if (ctx.direction === "backward") {
      return def.innerType._zod.run(payload, ctx);
    }
    if (payload.value === undefined) {
      payload.value = def.defaultValue;
    }
    return def.innerType._zod.run(payload, ctx);
  };
});
var $ZodNonOptional = /* @__PURE__ */ $constructor("$ZodNonOptional", (inst, def) => {
  $ZodType.init(inst, def);
  defineLazyInternal(inst, "values", (zod) => {
    const v = zod.def.innerType._zod.values;
    return v ? new Set([...v].filter((x) => x !== undefined)) : undefined;
  });
  inst._zod.parse = (payload, ctx) => {
    const result = def.innerType._zod.run(payload, ctx);
    if (result instanceof Promise) {
      return result.then((result) => handleNonOptionalResult(result, inst));
    }
    return handleNonOptionalResult(result, inst);
  };
});
function handleNonOptionalResult(payload, inst) {
  if (!payload.issues.length && payload.value === undefined) {
    payload.issues.push({
      code: "invalid_type",
      expected: "nonoptional",
      input: payload.value,
      inst
    });
  }
  return payload;
}
function handleCatchResult(payload, result, def, ctx) {
  if (!result.issues.length) {
    payload.value = result.value;
    if (result.memo)
      payload.memo = true;
    return payload;
  }
  payload.value = def.catchValue({
    ...result,
    value: payload.value,
    error: {
      issues: result.issues.map((iss) => finalizeIssue(iss, ctx, config()))
    },
    input: payload.value
  });
  return payload;
}
var $ZodCatch = /* @__PURE__ */ $constructor("$ZodCatch", (inst, def) => {
  $ZodType.init(inst, def);
  defineLazyInternal(inst, "optin", (zod) => zod.def.innerType._zod.optin === "defaulted" ? "defaulted" : "optional");
  defineLazyInternal(inst, "optout", (zod) => zod.def.innerType._zod.optout);
  defineLazyInternal(inst, "values", (zod) => zod.def.innerType._zod.values);
  inst._zod.parse = (payload, ctx) => {
    if (ctx.direction === "backward") {
      return def.innerType._zod.run(payload, ctx);
    }
    const result = def.innerType._zod.run({ value: payload.value, issues: [] }, ctx);
    if (result instanceof Promise) {
      return result.then((result) => handleCatchResult(payload, result, def, ctx));
    }
    return handleCatchResult(payload, result, def, ctx);
  };
});
var $ZodPipe = /* @__PURE__ */ $constructor("$ZodPipe", (inst, def) => {
  $ZodType.init(inst, def);
  defineLazyInternal(inst, "values", (zod) => zod.def.in._zod.values);
  defineLazyInternal(inst, "optin", (zod) => zod.def.in._zod.optin);
  defineLazyInternal(inst, "optout", (zod) => zod.def.out._zod.optout);
  defineLazyInternal(inst, "propValues", (zod) => zod.def.in._zod.propValues);
  inst._zod.parse = (payload, ctx) => {
    if (ctx.direction === "backward") {
      const right = def.out._zod.run(payload, ctx);
      if (right instanceof Promise) {
        return right.then((right) => handlePipeResult(right, def.in, ctx));
      }
      return handlePipeResult(right, def.in, ctx);
    }
    const left = def.in._zod.run(payload, ctx);
    if (left instanceof Promise) {
      return left.then((left) => handlePipeResult(left, def.out, ctx));
    }
    return handlePipeResult(left, def.out, ctx);
  };
});
function handlePipeResult(left, next, ctx) {
  if (left.issues.some((iss) => iss.code !== "unrecognized_keys")) {
    left.aborted = true;
    return left;
  }
  return next._zod.run({ value: left.value, issues: left.issues }, ctx);
}
var $ZodReadonly = /* @__PURE__ */ $constructor("$ZodReadonly", (inst, def) => {
  $ZodType.init(inst, def);
  defineLazyInternal(inst, "propValues", (zod) => zod.def.innerType._zod.propValues);
  defineLazyInternal(inst, "values", (zod) => zod.def.innerType._zod.values);
  defineLazyInternal(inst, "optin", (zod) => zod.def.innerType?._zod?.optin);
  defineLazyInternal(inst, "optout", (zod) => zod.def.innerType?._zod?.optout);
  inst._zod.parse = (payload, ctx) => {
    if (ctx.direction === "backward") {
      return def.innerType._zod.run(payload, ctx);
    }
    const result = def.innerType._zod.run(payload, ctx);
    if (result instanceof Promise) {
      return result.then(handleReadonlyResult);
    }
    return handleReadonlyResult(result);
  };
});
function handleReadonlyResult(payload) {
  if (!payload.memo)
    payload.value = Object.freeze(payload.value);
  return payload;
}
var $ZodCustom = /* @__PURE__ */ $constructor("$ZodCustom", (inst, def) => {
  $ZodCheck.init(inst, def);
  $ZodType.init(inst, def);
  inst._zod.parse = (payload, _) => {
    return payload;
  };
  inst._zod.check = (payload) => {
    const input = payload.value;
    const r = def.fn(input);
    if (r instanceof Promise) {
      return r.then((r) => handleRefineResult(r, payload, input, inst));
    }
    handleRefineResult(r, payload, input, inst);
    return;
  };
});
function handleRefineResult(result, payload, input, inst) {
  if (!result) {
    const _iss = {
      code: "custom",
      input,
      inst,
      path: [...inst._zod.def.path ?? []],
      continue: !inst._zod.def.abort
    };
    if (inst._zod.def.params)
      _iss.params = inst._zod.def.params;
    payload.issues.push(issue(_iss));
  }
}
// node_modules/zod/v4/core/memoizer.js
class $ZodCyclicError extends Error {
  constructor() {
    super(`Cannot parse a reference cycle that closes through a transform`);
    this.name = "ZodCyclicError";
  }
}
var STATE = "~memo";
var NO_ISSUES = [];
function isRef(value) {
  return value !== null && typeof value === "object";
}
function cloneIssues(issues) {
  return issues.map((iss) => iss.path ? { ...iss, path: iss.path.slice() } : { ...iss });
}
var recursive = /* @__PURE__ */ new WeakMap;
var NONE = 0;
var ASSUMED = 1;
var PROVEN = 2;
function isRecursive(inst, stack, resolve) {
  const cached = recursive.get(inst);
  if (cached !== undefined)
    return cached ? PROVEN : NONE;
  if (stack.has(inst))
    return PROVEN;
  stack.add(inst);
  let result = NONE;
  const check = (child) => {
    if (result !== PROVEN && child?._zod) {
      const answer = isRecursive(child, stack, resolve);
      if (answer > result)
        result = answer;
    }
  };
  const shape = (sh, spread) => {
    let answer = NONE;
    for (const key of Reflect.ownKeys(sh)) {
      const desc = Object.getOwnPropertyDescriptor(sh, key);
      if (spread && !desc.enumerable)
        continue;
      const child = desc.get ? ASSUMED : desc.value?._zod ? isRecursive(desc.value, stack, resolve) : NONE;
      if (child > answer)
        answer = child;
    }
    return answer;
  };
  const merge = (answer) => {
    if (answer > result)
      result = answer;
  };
  const def = inst._zod.def;
  const kind = def.type;
  switch (kind) {
    case "object": {
      const raw = rawShape(def);
      merge(raw ? shape(raw, true) : ASSUMED);
      check(def.catchall);
      break;
    }
    case "array":
      check(def.element);
      break;
    case "tuple":
      for (const el of def.items)
        check(el);
      check(def.rest);
      break;
    case "record":
    case "map":
      check(def.keyType);
      check(def.valueType);
      break;
    case "set":
      check(def.valueType);
      break;
    case "union":
      for (const el of def.options)
        check(el);
      break;
    case "intersection":
      check(def.left);
      check(def.right);
      break;
    case "optional":
    case "nullable":
    case "default":
    case "prefault":
    case "catch":
    case "readonly":
    case "nonoptional":
    case "promise":
    case "success":
      check(def.innerType);
      break;
    case "pipe":
      check(def.in);
      check(def.out);
      break;
    case "function":
      check(def.input);
      check(def.output);
      break;
    case "lazy": {
      const inner = def._cachedInner ?? (resolve ? inst._zod.innerType : undefined);
      merge(inner ? isRecursive(inner, stack, false) : ASSUMED);
      break;
    }
    case "template_literal":
    case "string":
    case "number":
    case "int":
    case "boolean":
    case "bigint":
    case "symbol":
    case "undefined":
    case "null":
    case "void":
    case "never":
    case "any":
    case "unknown":
    case "date":
    case "nan":
    case "enum":
    case "literal":
    case "file":
    case "transform":
    case "custom":
      break;
    default: {
      for (const key in def) {
        const desc = Object.getOwnPropertyDescriptor(def, key);
        if (!desc || desc.get)
          continue;
        const value = desc.value;
        if (!value || typeof value !== "object")
          continue;
        if (value._zod)
          check(value);
        else if (Array.isArray(value))
          for (const el of value)
            check(el);
      }
    }
  }
  stack.delete(inst);
  return settle(inst, result);
}
function settle(inst, answer) {
  if (answer !== ASSUMED)
    recursive.set(inst, answer === PROVEN);
  return answer;
}
function bucketFor(state, inst) {
  let bucket = state.buckets.get(inst);
  if (!bucket) {
    bucket = new WeakMap;
    state.buckets.set(inst, bucket);
  }
  return bucket;
}
var handoff;
var open = [];
var memo = {
  alloc(_inst, payload, empty) {
    const bucket = handoff;
    if (!bucket)
      return empty;
    handoff = undefined;
    const entry = { value: empty, issues: null };
    bucket.set(payload.value, entry);
    open.push(entry);
    return empty;
  },
  guard(inst) {
    var _a;
    (_a = inst._zod).deferred ?? (_a.deferred = []);
    inst._zod.deferred.push(() => {
      const base = inst._zod.parse;
      const wrapped = (payload, ctx) => {
        if (ctx.direction !== "backward" && isBackEdge(ctx, payload.value))
          throw new $ZodCyclicError;
        return base(payload, ctx);
      };
      inst._zod.parse = wrapped;
      if (inst._zod.run === base)
        inst._zod.run = wrapped;
    });
  },
  attach(inst) {
    var _a;
    let isRecursiveInst;
    let rechecked = false;
    let lastCtx;
    let lastBucket;
    (_a = inst._zod).deferred ?? (_a.deferred = []);
    inst._zod.deferred.push(() => {
      const base = inst._zod.parse;
      const wrapped = (payload, ctx) => {
        if (isRecursiveInst === undefined) {
          const walked = isRecursive(inst, new Set, false);
          if (walked === NONE) {
            inst._zod.parse = base;
            if (inst._zod.run === wrapped)
              inst._zod.run = base;
            return base(payload, ctx);
          }
          if (walked === PROVEN || rechecked)
            isRecursiveInst = true;
          else
            rechecked = true;
        }
        const input = payload.value;
        if (!isRef(input))
          return base(payload, ctx);
        let state = ctx[STATE];
        if (!state) {
          state = { buckets: new WeakMap, backEdges: undefined };
          ctx[STATE] = state;
        }
        let bucket;
        if (lastCtx === ctx) {
          bucket = lastBucket;
        } else {
          bucket = bucketFor(state, inst);
          lastCtx = ctx;
          lastBucket = bucket;
        }
        const hit = bucket.get(input);
        if (hit) {
          payload.value = hit.value;
          if (hit.issues) {
            if (hit.issues.length)
              payload.issues.push(...cloneIssues(hit.issues));
          } else {
            payload.memo = true;
            state.backEdges ?? (state.backEdges = new WeakSet);
            state.backEdges.add(hit.value);
          }
          return payload;
        }
        handoff = bucket;
        const depth = open.length;
        const result = base(payload, ctx);
        handoff = undefined;
        const entry = open.length > depth ? open.pop() : undefined;
        if (result instanceof Promise) {
          return result.then((r) => {
            if (entry)
              entry.issues = r.issues.length ? cloneIssues(r.issues) : NO_ISSUES;
            return r;
          });
        }
        if (entry)
          entry.issues = result.issues.length ? cloneIssues(result.issues) : NO_ISSUES;
        return result;
      };
      inst._zod.parse = wrapped;
      if (inst._zod.run === base)
        inst._zod.run = wrapped;
    });
  }
};
function memoizer() {
  return memo;
}
function isBackEdge(ctx, value) {
  const backEdges = ctx[STATE]?.backEdges;
  return backEdges !== undefined && isRef(value) && backEdges.has(value);
}
// node_modules/zod/v4/locales/en.js
var error = () => {
  const Sizable = {
    string: { unit: "characters", verb: "to have" },
    file: { unit: "bytes", verb: "to have" },
    array: { unit: "items", verb: "to have" },
    set: { unit: "items", verb: "to have" },
    map: { unit: "entries", verb: "to have" }
  };
  function getSizing(origin) {
    return Sizable[origin] ?? null;
  }
  const FormatDictionary = {
    regex: "input",
    email: "email address",
    url: "URL",
    emoji: "emoji",
    uuid: "UUID",
    uuidv4: "UUIDv4",
    uuidv6: "UUIDv6",
    nanoid: "nanoid",
    guid: "GUID",
    cuid: "cuid",
    cuid2: "cuid2",
    ulid: "ULID",
    xid: "XID",
    ksuid: "KSUID",
    datetime: "ISO datetime",
    date: "ISO date",
    time: "ISO time",
    duration: "ISO duration",
    ipv4: "IPv4 address",
    ipv6: "IPv6 address",
    mac: "MAC address",
    cidrv4: "IPv4 range",
    cidrv6: "IPv6 range",
    base64: "base64-encoded string",
    base64url: "base64url-encoded string",
    json_string: "JSON string",
    e164: "E.164 number",
    currency_code: "currency code",
    credit_card: "credit card number",
    iban: "IBAN",
    jwt: "JWT",
    template_literal: "input"
  };
  const TypeDictionary = {
    nan: "NaN"
  };
  function getTypeName(type, input) {
    if (type === "number" && typeof input === "number" && !Number.isFinite(input)) {
      return String(input);
    }
    return TypeDictionary[type] ?? type;
  }
  return (issue) => {
    switch (issue.code) {
      case "invalid_type": {
        const expected = getTypeName(issue.expected);
        const receivedType = parsedType(issue.input);
        const received = getTypeName(receivedType, issue.input);
        return `Invalid input: expected ${expected}, received ${received}`;
      }
      case "invalid_value":
        if (issue.values.length === 1)
          return `Invalid input: expected ${stringifyPrimitive(issue.values[0])}`;
        return `Invalid option: expected one of ${joinValues(issue.values, "|")}`;
      case "too_big": {
        const adj = issue.exact ? "exactly " : issue.inclusive ? "<=" : "<";
        const sizing = getSizing(issue.origin);
        if (sizing)
          return `Too big: expected ${issue.origin ?? "value"} to have ${adj}${issue.maximum.toString()} ${sizing.unit ?? "elements"}`;
        return `Too big: expected ${issue.origin ?? "value"} to be ${adj}${issue.maximum.toString()}`;
      }
      case "too_small": {
        const adj = issue.exact ? "exactly " : issue.inclusive ? ">=" : ">";
        const sizing = getSizing(issue.origin);
        if (sizing) {
          return `Too small: expected ${issue.origin} to have ${adj}${issue.minimum.toString()} ${sizing.unit}`;
        }
        return `Too small: expected ${issue.origin} to be ${adj}${issue.minimum.toString()}`;
      }
      case "invalid_format": {
        const _issue = issue;
        if (_issue.format === "starts_with") {
          return `Invalid string: must start with "${_issue.prefix}"`;
        }
        if (_issue.format === "ends_with")
          return `Invalid string: must end with "${_issue.suffix}"`;
        if (_issue.format === "includes")
          return `Invalid string: must include "${_issue.includes}"`;
        if (_issue.format === "regex")
          return `Invalid string: must match pattern ${_issue.pattern}`;
        return `Invalid ${FormatDictionary[_issue.format] ?? issue.format}`;
      }
      case "not_multiple_of":
        return `Invalid number: must be a multiple of ${issue.divisor}`;
      case "unrecognized_keys":
        return `Unrecognized key${issue.keys.length > 1 ? "s" : ""}: ${joinValues(issue.keys, ", ")}`;
      case "invalid_key":
        return `Invalid key in ${issue.origin}`;
      case "invalid_union":
        if (issue.options && Array.isArray(issue.options) && issue.options.length > 0) {
          const opts = issue.options.map((o) => `'${o}'`).join(" | ");
          return `Invalid discriminator value. Expected ${opts}`;
        }
        if (issue.inclusive === false) {
          return "Invalid input: more than one option matched";
        }
        return "Invalid input";
      case "invalid_element":
        return `Invalid value in ${issue.origin}`;
      default:
        return `Invalid input`;
    }
  };
};
function en_default() {
  return {
    localeError: error()
  };
}
// node_modules/zod/v4/core/registries.js
var _a2;
class $ZodRegistry {
  constructor() {
    this._map = new WeakMap;
    this._idmap = new Map;
  }
  add(schema, ..._meta) {
    const meta = _meta[0];
    this._map.set(schema, meta);
    if (meta && typeof meta === "object" && "id" in meta) {
      this._idmap.set(meta.id, schema);
    }
    return this;
  }
  clear() {
    this._map = new WeakMap;
    this._idmap = new Map;
    return this;
  }
  remove(schema) {
    const meta = this._map.get(schema);
    if (meta && typeof meta === "object" && "id" in meta) {
      this._idmap.delete(meta.id);
    }
    this._map.delete(schema);
    return this;
  }
  get(schema) {
    const p = schema._zod.parent;
    if (p) {
      const pm = { ...this.get(p) ?? {} };
      delete pm.id;
      const f = { ...pm, ...this._map.get(schema) };
      return Object.keys(f).length ? f : undefined;
    }
    return this._map.get(schema);
  }
  has(schema) {
    return this._map.has(schema);
  }
}
function registry() {
  return new $ZodRegistry;
}
(_a2 = globalThis).__zod_globalRegistry ?? (_a2.__zod_globalRegistry = registry());
var globalRegistry = globalThis.__zod_globalRegistry;
// node_modules/zod/v4/core/api.js
function snapshotChecks(def) {
  if (def.checks)
    def.checks = [...def.checks];
  return def;
}
// @__NO_SIDE_EFFECTS__
function _string(Class, params) {
  return new Class(snapshotChecks({ type: "string", ...normalizeParams(params) }));
}
// @__NO_SIDE_EFFECTS__
function _email(Class, params) {
  return new Class({
    type: "string",
    format: "email",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _guid(Class, params) {
  return new Class({
    type: "string",
    format: "guid",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _uuid(Class, params) {
  return new Class({
    type: "string",
    format: "uuid",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _uuidv4(Class, params) {
  return new Class({
    type: "string",
    format: "uuid",
    check: "string_format",
    abort: false,
    version: "v4",
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _uuidv6(Class, params) {
  return new Class({
    type: "string",
    format: "uuid",
    check: "string_format",
    abort: false,
    version: "v6",
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _uuidv7(Class, params) {
  return new Class({
    type: "string",
    format: "uuid",
    check: "string_format",
    abort: false,
    version: "v7",
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _url(Class, params) {
  return new Class({
    type: "string",
    format: "url",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _emoji2(Class, params) {
  return new Class({
    type: "string",
    format: "emoji",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _nanoid(Class, params) {
  return new Class({
    type: "string",
    format: "nanoid",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _cuid(Class, params) {
  return new Class({
    type: "string",
    format: "cuid",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _cuid2(Class, params) {
  return new Class({
    type: "string",
    format: "cuid2",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _ulid(Class, params) {
  return new Class({
    type: "string",
    format: "ulid",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _xid(Class, params) {
  return new Class({
    type: "string",
    format: "xid",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _ksuid(Class, params) {
  return new Class({
    type: "string",
    format: "ksuid",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _ipv4(Class, params) {
  return new Class({
    type: "string",
    format: "ipv4",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _ipv6(Class, params) {
  return new Class({
    type: "string",
    format: "ipv6",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _cidrv4(Class, params) {
  return new Class({
    type: "string",
    format: "cidrv4",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _cidrv6(Class, params) {
  return new Class({
    type: "string",
    format: "cidrv6",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _base64(Class, params) {
  return new Class({
    type: "string",
    format: "base64",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _base64url(Class, params) {
  return new Class({
    type: "string",
    format: "base64url",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _e164(Class, params) {
  return new Class({
    type: "string",
    format: "e164",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _jwt(Class, params) {
  return new Class({
    type: "string",
    format: "jwt",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _isoDateTime(Class, params) {
  return new Class({
    type: "string",
    format: "datetime",
    check: "string_format",
    offset: false,
    local: false,
    precision: null,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _isoDate(Class, params) {
  return new Class({
    type: "string",
    format: "date",
    check: "string_format",
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _isoTime(Class, params) {
  return new Class({
    type: "string",
    format: "time",
    check: "string_format",
    precision: null,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _isoDuration(Class, params) {
  return new Class({
    type: "string",
    format: "duration",
    check: "string_format",
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _number(Class, params) {
  return new Class(snapshotChecks({ type: "number", checks: [], ...normalizeParams(params) }));
}
// @__NO_SIDE_EFFECTS__
function _int(Class, params) {
  return new Class({
    type: "number",
    check: "number_format",
    abort: false,
    format: "safeint",
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _boolean(Class, params) {
  return new Class({
    type: "boolean",
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _unknown(Class) {
  return new Class({
    type: "unknown"
  });
}
// @__NO_SIDE_EFFECTS__
function _never(Class, params) {
  return new Class({
    type: "never",
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _lt(value, params) {
  return new $ZodCheckLessThan({
    check: "less_than",
    ...normalizeParams(params),
    value,
    inclusive: false
  });
}
// @__NO_SIDE_EFFECTS__
function _lte(value, params) {
  return new $ZodCheckLessThan({
    check: "less_than",
    ...normalizeParams(params),
    value,
    inclusive: true
  });
}
// @__NO_SIDE_EFFECTS__
function _gt(value, params) {
  return new $ZodCheckGreaterThan({
    check: "greater_than",
    ...normalizeParams(params),
    value,
    inclusive: false
  });
}
// @__NO_SIDE_EFFECTS__
function _gte(value, params) {
  return new $ZodCheckGreaterThan({
    check: "greater_than",
    ...normalizeParams(params),
    value,
    inclusive: true
  });
}
// @__NO_SIDE_EFFECTS__
function _multipleOf(value, params) {
  return new $ZodCheckMultipleOf({
    check: "multiple_of",
    ...normalizeParams(params),
    value
  });
}
// @__NO_SIDE_EFFECTS__
function _maxLength(maximum, params) {
  const ch = new $ZodCheckMaxLength({
    check: "max_length",
    ...normalizeParams(params),
    maximum
  });
  return ch;
}
// @__NO_SIDE_EFFECTS__
function _minLength(minimum, params) {
  return new $ZodCheckMinLength({
    check: "min_length",
    ...normalizeParams(params),
    minimum
  });
}
// @__NO_SIDE_EFFECTS__
function _length(length, params) {
  return new $ZodCheckLengthEquals({
    check: "length_equals",
    ...normalizeParams(params),
    length
  });
}
// @__NO_SIDE_EFFECTS__
function _regex(pattern, params) {
  return new $ZodCheckRegex({
    check: "string_format",
    format: "regex",
    ...normalizeParams(params),
    pattern
  });
}
// @__NO_SIDE_EFFECTS__
function _lowercase(params) {
  return new $ZodCheckLowerCase({
    check: "string_format",
    format: "lowercase",
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _uppercase(params) {
  return new $ZodCheckUpperCase({
    check: "string_format",
    format: "uppercase",
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _includes(includes, params) {
  return new $ZodCheckIncludes({
    check: "string_format",
    format: "includes",
    ...normalizeParams(params),
    includes
  });
}
// @__NO_SIDE_EFFECTS__
function _startsWith(prefix, params) {
  return new $ZodCheckStartsWith({
    check: "string_format",
    format: "starts_with",
    ...normalizeParams(params),
    prefix
  });
}
// @__NO_SIDE_EFFECTS__
function _endsWith(suffix, params) {
  return new $ZodCheckEndsWith({
    check: "string_format",
    format: "ends_with",
    ...normalizeParams(params),
    suffix
  });
}
// @__NO_SIDE_EFFECTS__
function _overwrite(tx) {
  return new $ZodCheckOverwrite({
    check: "overwrite",
    tx
  });
}
// @__NO_SIDE_EFFECTS__
function _normalize(form) {
  return _overwrite((input) => input.normalize(form));
}
// @__NO_SIDE_EFFECTS__
function _trim() {
  return _overwrite((input) => input.trim());
}
// @__NO_SIDE_EFFECTS__
function _toLowerCase() {
  return _overwrite((input) => input.toLowerCase());
}
// @__NO_SIDE_EFFECTS__
function _toUpperCase() {
  return _overwrite((input) => input.toUpperCase());
}
// @__NO_SIDE_EFFECTS__
function _slugify() {
  return _overwrite((input) => slugify(input));
}
// @__NO_SIDE_EFFECTS__
function _array(Class, element, params) {
  return new Class({
    type: "array",
    element,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _refine(Class, fn, _params) {
  const schema = new Class({
    type: "custom",
    check: "custom",
    fn,
    ...normalizeParams(_params)
  });
  return schema;
}
// @__NO_SIDE_EFFECTS__
function _superRefine(fn, params) {
  const ch = _check((payload) => {
    payload.addIssue = (issue2) => {
      if (typeof issue2 === "string") {
        payload.issues.push(issue(issue2, payload.value, ch._zod.def));
      } else {
        const _issue = issue2;
        if (_issue.fatal)
          _issue.continue = false;
        _issue.code ?? (_issue.code = "custom");
        if (!("input" in _issue))
          _issue.input = payload.value;
        _issue.inst ?? (_issue.inst = ch);
        _issue.continue ?? (_issue.continue = !ch._zod.def.abort);
        payload.issues.push(issue(_issue));
      }
    };
    return fn(payload.value, payload);
  }, params);
  return ch;
}
// @__NO_SIDE_EFFECTS__
function _check(fn, params) {
  const ch = new $ZodCheck({
    check: "custom",
    ...normalizeParams(params)
  });
  ch._zod.check = fn;
  return ch;
}
// node_modules/zod/v4/core/to-json-schema.js
function assignProps(target, ...sources) {
  for (const source of sources) {
    for (const key of Reflect.ownKeys(source)) {
      if (Object.prototype.propertyIsEnumerable.call(source, key)) {
        assignProp(target, key, source[key]);
      }
    }
  }
  return target;
}
function initializeContext(params) {
  let target = params?.target ?? "draft-2020-12";
  if (target === "draft-4")
    target = "draft-04";
  if (target === "draft-7")
    target = "draft-07";
  return {
    processors: params.processors ?? {},
    metadataRegistry: params?.metadata ?? globalRegistry,
    target,
    unrepresentable: params?.unrepresentable ?? "throw",
    override: params?.override ?? (() => {}),
    io: params?.io ?? "output",
    counter: 0,
    seen: new Map,
    sharedDefsExtractedFor: undefined,
    sharedEmitDoneFor: undefined,
    cycles: params?.cycles ?? "ref",
    reused: params?.reused ?? "inline",
    intersections: [],
    deferred: [],
    external: params?.external ?? undefined
  };
}
function handleUnrepresentable(schema, ctx, json, params, message) {
  const result = typeof ctx.unrepresentable === "function" ? ctx.unrepresentable({ zodSchema: schema, path: params.path, message }) : ctx.unrepresentable;
  if (result === "any")
    return false;
  if (result === undefined || result === "throw")
    throw new Error(message);
  Object.assign(json, result);
  return true;
}
function processSchema(schema, ctx, _params = { path: [], schemaPath: [] }) {
  var _a;
  const def = schema._zod.def;
  const seen = ctx.seen.get(schema);
  if (seen) {
    seen.count++;
    const isCycle = _params.schemaPath.includes(schema);
    if (isCycle) {
      seen.cycle = _params.path;
    }
    return seen.schema;
  }
  const result = { schema: {}, count: 1, cycle: undefined, path: _params.path };
  ctx.seen.set(schema, result);
  ctx.sharedDefsExtractedFor = undefined;
  ctx.sharedEmitDoneFor = undefined;
  const overrideSchema = schema._zod.toJSONSchema?.();
  if (overrideSchema) {
    result.schema = overrideSchema;
  } else {
    const params = {
      ..._params,
      schemaPath: [..._params.schemaPath, schema],
      path: _params.path
    };
    if (schema._zod.processJSONSchema) {
      schema._zod.processJSONSchema(ctx, result.schema, params);
    } else {
      const _json = result.schema;
      const processor = ctx.processors[def.type];
      if (!processor) {
        throw new Error(`[toJSONSchema]: Non-representable type encountered: ${def.type}`);
      }
      processor(schema, ctx, _json, params);
    }
    const parent = schema._zod.parent;
    if (parent) {
      if (!result.ref)
        result.ref = parent;
      processSchema(parent, ctx, params);
      ctx.seen.get(parent).isParent = true;
    }
  }
  const meta = ctx.metadataRegistry.get(schema);
  if (meta)
    assignProps(result.schema, meta);
  if (ctx.io === "input" && isTransforming(schema)) {
    delete result.schema.examples;
    delete result.schema.default;
  }
  if (ctx.io === "input" && "_prefault" in result.schema)
    (_a = result.schema).default ?? (_a.default = result.schema._prefault);
  delete result.schema._prefault;
  const _result = ctx.seen.get(schema);
  return _result.schema;
}
function encodeJSONPointerSegment(segment) {
  return segment.replace(/~/g, "~0").replace(/\//g, "~1");
}
function extractDefs(ctx, schema) {
  const root = ctx.seen.get(schema);
  if (!root)
    throw new Error("Unprocessed schema. This is a bug in Zod.");
  if (ctx.external && ctx.sharedDefsExtractedFor === ctx.external)
    return;
  const idToSchema = new Map;
  for (const entry of ctx.seen.entries()) {
    const id = ctx.metadataRegistry.get(entry[0])?.id;
    if (id) {
      const existing = idToSchema.get(id);
      if (existing && existing !== entry[0]) {
        throw new Error(`Duplicate schema id "${id}" detected during JSON Schema conversion. Two different schemas cannot share the same id when converted together.`);
      }
      idToSchema.set(id, entry[0]);
    }
  }
  const makeURI = (entry) => {
    const defsSegment = ctx.target === "draft-2020-12" ? "$defs" : "definitions";
    if (ctx.external) {
      const externalId = ctx.external.registry.get(entry[0])?.id;
      const uriGenerator = ctx.external.uri ?? ((id) => id);
      if (externalId) {
        return { ref: uriGenerator(externalId) };
      }
      const id = entry[1].defId ?? entry[1].schema.id ?? `schema${ctx.counter++}`;
      entry[1].defId = id;
      return { defId: id, ref: `${uriGenerator("__shared")}#/${defsSegment}/${encodeJSONPointerSegment(id)}` };
    }
    const uriPrefix = `#`;
    const defUriPrefix = `${uriPrefix}/${defsSegment}/`;
    if (entry[1] === root && !entry[1].schema.id) {
      return { ref: uriPrefix };
    }
    const defId = entry[1].schema.id ?? `__schema${ctx.counter++}`;
    return { defId, ref: defUriPrefix + encodeJSONPointerSegment(defId) };
  };
  const extractToDef = (entry) => {
    if (entry[1].schema.$ref) {
      return;
    }
    const seen = entry[1];
    const { ref, defId } = makeURI(entry);
    seen.def = { ...seen.schema };
    if (defId)
      seen.defId = defId;
    const schema = seen.schema;
    for (const key in schema) {
      delete schema[key];
    }
    schema.$ref = ref;
  };
  if (ctx.cycles === "throw") {
    for (const entry of ctx.seen.entries()) {
      const seen = entry[1];
      if (seen.cycle) {
        throw new Error("Cycle detected: " + `#/${seen.cycle?.join("/")}/<root>` + '\n\nSet the `cycles` parameter to `"ref"` to resolve cyclical schemas with defs.');
      }
    }
  }
  for (const entry of ctx.seen.entries()) {
    const seen = entry[1];
    if (schema === entry[0]) {
      extractToDef(entry);
      continue;
    }
    if (ctx.external) {
      const ext = ctx.external.registry.get(entry[0])?.id;
      if (schema !== entry[0] && ext) {
        extractToDef(entry);
        continue;
      }
    }
    const id = ctx.metadataRegistry.get(entry[0])?.id;
    if (id) {
      extractToDef(entry);
      continue;
    }
    if (seen.cycle) {
      extractToDef(entry);
      continue;
    }
    if (seen.count > 1) {
      if (ctx.reused === "ref") {
        extractToDef(entry);
      }
    }
  }
  if (ctx.external)
    ctx.sharedDefsExtractedFor = ctx.external;
}
function compactTypeUnion(schema) {
  const options = schema.anyOf;
  if (!Array.isArray(options) || options.length === 0 || schema.type !== undefined)
    return;
  const types = [];
  for (const option of options) {
    if (!option || typeof option !== "object")
      return;
    compactTypeUnion(option);
    const keys = Object.keys(option);
    if (keys.length !== 1 || keys[0] !== "type")
      return;
    const type = option.type;
    for (const member of Array.isArray(type) ? type : [type]) {
      if (typeof member !== "string")
        return;
      if (!types.includes(member))
        types.push(member);
    }
  }
  delete schema.anyOf;
  schema.type = types.length === 1 ? types[0] : types;
}
var FOLDABLE_KEYS = new Set(["type", "properties", "required", "additionalProperties"]);
var UNION_KEYS = ["oneOf", "anyOf"];
function undeclaredConstraint(member) {
  const extra = member.additionalProperties;
  if (extra === undefined || extra === false || typeof extra !== "object" || extra === null)
    return null;
  return Object.keys(extra).length ? extra : null;
}
function foldObjects(members) {
  const objects = [];
  for (const member of members) {
    if (typeof member !== "object" || member.type !== "object")
      return null;
    for (const key in member) {
      if (!FOLDABLE_KEYS.has(key))
        return null;
    }
    objects.push(member);
  }
  const properties = {};
  const required = new Set;
  for (const object of objects) {
    for (const key in object.properties) {
      if (Object.prototype.hasOwnProperty.call(properties, key))
        continue;
      const parts = [];
      for (const other of objects) {
        const part = other.properties?.[key] ?? undeclaredConstraint(other);
        if (part === null || part === undefined)
          continue;
        if (!parts.some((seen) => JSON.stringify(seen) === JSON.stringify(part)))
          parts.push(part);
      }
      const merged = parts.length === 1 ? parts[0] : foldObjects(parts) ?? { allOf: parts };
      assignProp(properties, key, merged);
    }
    for (const key of object.required ?? [])
      required.add(key);
  }
  const folded = { type: "object", properties };
  if (required.size)
    folded.required = [...required];
  if (objects.every((object) => object.additionalProperties === false)) {
    folded.additionalProperties = false;
  } else {
    const constraints = [];
    for (const object of objects) {
      const constraint = undeclaredConstraint(object);
      if (constraint && !constraints.some((seen) => JSON.stringify(seen) === JSON.stringify(constraint)))
        constraints.push(constraint);
    }
    if (constraints.length === 1)
      folded.additionalProperties = constraints[0];
    else if (constraints.length > 1)
      folded.additionalProperties = { allOf: constraints };
  }
  return folded;
}
function foldIntersection(json) {
  const allOf = json.allOf;
  if (!Array.isArray(allOf) || allOf.length < 2)
    return;
  for (const key of FOLDABLE_KEYS)
    if (key in json)
      return;
  const unions = allOf.filter((m) => UNION_KEYS.some((k) => Array.isArray(m[k])));
  let folded = null;
  if (!unions.length) {
    folded = foldObjects(allOf);
  } else {
    const union = unions[0];
    const keyword = UNION_KEYS.find((k) => Array.isArray(union[k]));
    if (Object.keys(union).length !== 1)
      return;
    const rest = allOf.filter((m) => m !== union);
    const branches = union[keyword].map((branch) => foldObjects([...rest, branch]));
    if (branches.some((b) => !b))
      return;
    folded = { [keyword]: branches };
  }
  if (!folded)
    return;
  delete json.allOf;
  assignProps(json, folded);
}
function finalize(ctx, schema) {
  const root = ctx.seen.get(schema);
  if (!root)
    throw new Error("Unprocessed schema. This is a bug in Zod.");
  const flattenRef = (zodSchema) => {
    const seen = ctx.seen.get(zodSchema);
    if (seen.ref === null)
      return;
    const schema = seen.def ?? seen.schema;
    const _cached = { ...schema };
    const ref = seen.ref;
    seen.ref = null;
    if (ref) {
      flattenRef(ref);
      const refSeen = ctx.seen.get(ref);
      const refSchema = refSeen.schema;
      if (refSchema.$ref && (ctx.target === "draft-07" || ctx.target === "draft-04" || ctx.target === "openapi-3.0")) {
        schema.allOf = schema.allOf ?? [];
        schema.allOf.push(refSchema);
      } else {
        assignProps(schema, refSchema);
      }
      assignProps(schema, _cached);
      const isParentRef = zodSchema._zod.parent === ref;
      if (isParentRef) {
        for (const key in schema) {
          if (key === "$ref" || key === "allOf")
            continue;
          if (!(key in _cached)) {
            delete schema[key];
          }
        }
      }
      if (refSchema.$ref && refSeen.def) {
        for (const key in schema) {
          if (key === "$ref" || key === "allOf")
            continue;
          if (key in refSeen.def && JSON.stringify(schema[key]) === JSON.stringify(refSeen.def[key])) {
            delete schema[key];
          }
        }
      }
    }
    const parent = zodSchema._zod.parent;
    if (parent && parent !== ref) {
      flattenRef(parent);
      const parentSeen = ctx.seen.get(parent);
      if (parentSeen?.schema.$ref) {
        schema.$ref = parentSeen.schema.$ref;
        if (parentSeen.def) {
          for (const key in schema) {
            if (key === "$ref" || key === "allOf")
              continue;
            if (key in parentSeen.def && JSON.stringify(schema[key]) === JSON.stringify(parentSeen.def[key])) {
              delete schema[key];
            }
          }
        }
      }
    }
    ctx.override({
      zodSchema,
      jsonSchema: schema,
      path: seen.path ?? []
    });
  };
  if (!ctx.external || ctx.sharedEmitDoneFor !== ctx.external) {
    for (const entry of [...ctx.seen.entries()].reverse()) {
      flattenRef(entry[0]);
    }
    if (ctx.target !== "openapi-3.0") {
      for (const entry of ctx.seen.entries()) {
        compactTypeUnion(entry[1].def ?? entry[1].schema);
      }
    }
    for (const rewrite of ctx.deferred)
      rewrite();
    if (ctx.intersections.length) {
      const carriers = new Map;
      for (const seen of ctx.seen.values()) {
        for (const json of [seen.schema, seen.def]) {
          const allOf = json?.allOf;
          if (!Array.isArray(allOf))
            continue;
          const existing = carriers.get(allOf);
          if (existing)
            existing.push(json);
          else
            carriers.set(allOf, [json]);
        }
      }
      for (const allOf of ctx.intersections) {
        for (const json of carriers.get(allOf) ?? [])
          foldIntersection(json);
      }
    }
  }
  const result = {};
  if (ctx.target === "draft-2020-12") {
    result.$schema = "https://json-schema.org/draft/2020-12/schema";
  } else if (ctx.target === "draft-07") {
    result.$schema = "http://json-schema.org/draft-07/schema#";
  } else if (ctx.target === "draft-04") {
    result.$schema = "http://json-schema.org/draft-04/schema#";
  } else if (ctx.target === "openapi-3.0") {}
  if (ctx.external?.uri) {
    const id = ctx.external.registry.get(schema)?.id;
    if (!id)
      throw new Error("Schema is missing an `id` property");
    result.$id = ctx.external.uri(id);
  }
  assignProps(result, root.defId ? root.schema : root.def ?? root.schema);
  const rootMetaId = ctx.metadataRegistry.get(schema)?.id;
  if (rootMetaId !== undefined && result.id === rootMetaId)
    delete result.id;
  const defs = ctx.external?.defs ?? {};
  if (!ctx.external || ctx.sharedEmitDoneFor !== ctx.external) {
    for (const entry of ctx.seen.entries()) {
      const seen = entry[1];
      if (seen.def && seen.defId) {
        if (seen.def.id === seen.defId)
          delete seen.def.id;
        assignProp(defs, seen.defId, seen.def);
      }
    }
  }
  if (ctx.external)
    ctx.sharedEmitDoneFor = ctx.external;
  if (ctx.external) {} else {
    if (Object.keys(defs).length > 0) {
      if (ctx.target === "draft-2020-12") {
        result.$defs = defs;
      } else {
        result.definitions = defs;
      }
    }
  }
  try {
    const finalized = JSON.parse(JSON.stringify(result));
    Object.defineProperty(finalized, "~standard", {
      value: {
        ...schema["~standard"],
        jsonSchema: {
          input: createStandardJSONSchemaMethod(schema, "input", ctx.processors),
          output: createStandardJSONSchemaMethod(schema, "output", ctx.processors)
        }
      },
      enumerable: false,
      writable: false
    });
    return finalized;
  } catch (_err) {
    throw new Error("Error converting schema to JSON.");
  }
}
function isTransforming(_schema, _ctx) {
  const ctx = _ctx ?? { seen: new Set };
  if (ctx.seen.has(_schema))
    return false;
  ctx.seen.add(_schema);
  const def = _schema._zod.def;
  if (def.type === "transform")
    return true;
  if (def.type === "array")
    return isTransforming(def.element, ctx);
  if (def.type === "set")
    return isTransforming(def.valueType, ctx);
  if (def.type === "lazy")
    return isTransforming(def.getter(), ctx);
  if (def.type === "promise" || def.type === "optional" || def.type === "nonoptional" || def.type === "nullable" || def.type === "readonly" || def.type === "default" || def.type === "prefault" || def.type === "catch") {
    return isTransforming(def.innerType, ctx);
  }
  if (def.type === "intersection") {
    return isTransforming(def.left, ctx) || isTransforming(def.right, ctx);
  }
  if (def.type === "record" || def.type === "map") {
    return isTransforming(def.keyType, ctx) || isTransforming(def.valueType, ctx);
  }
  if (def.type === "pipe") {
    if (_schema._zod.traits.has("$ZodCodec"))
      return true;
    return isTransforming(def.in, ctx) || isTransforming(def.out, ctx);
  }
  if (def.type === "object") {
    for (const key in def.shape) {
      if (isTransforming(def.shape[key], ctx))
        return true;
    }
    return false;
  }
  if (def.type === "union") {
    for (const option of def.options) {
      if (isTransforming(option, ctx))
        return true;
    }
    return false;
  }
  if (def.type === "tuple") {
    for (const item of def.items) {
      if (isTransforming(item, ctx))
        return true;
    }
    if (def.rest && isTransforming(def.rest, ctx))
      return true;
    return false;
  }
  return false;
}
var createToJSONSchemaMethod = (schema, processors = {}) => (params) => {
  const ctx = initializeContext({ ...params, processors });
  processSchema(schema, ctx);
  extractDefs(ctx, schema);
  return finalize(ctx, schema);
};
var createStandardJSONSchemaMethod = (schema, io, processors = {}) => (params) => {
  const { libraryOptions, target } = params ?? {};
  const ctx = initializeContext({ ...libraryOptions ?? {}, target, io, processors });
  processSchema(schema, ctx);
  extractDefs(ctx, schema);
  return finalize(ctx, schema);
};
// node_modules/zod/v4/core/json-schema-processors.js
var narrowMin = (agg, key, value) => {
  if (agg[key] === undefined || value > agg[key])
    agg[key] = value;
};
var narrowMax = (agg, key, value) => {
  if (agg[key] === undefined || value < agg[key])
    agg[key] = value;
};
var narrowBoth = (agg, value) => {
  narrowMin(agg, "minimum", value);
  narrowMax(agg, "maximum", value);
};
var addDivisor = (agg, value) => {
  agg.multipleOf ?? (agg.multipleOf = []);
  if (!agg.multipleOf.includes(value))
    agg.multipleOf.push(value);
};
var addPattern = (agg, pattern) => {
  agg.patterns ?? (agg.patterns = new Set);
  agg.patterns.add(pattern);
};
var intersectMime = (agg, mime) => {
  agg.mime = agg.mime ? agg.mime.filter((m) => mime.includes(m)) : [...mime];
};
var setFormat = (agg, format) => {
  agg.format = format;
  if (format.includes("int"))
    agg.isInt = true;
};
var minContributor = (agg, def) => narrowMin(agg, "minimum", def.minimum);
var maxContributor = (agg, def) => narrowMax(agg, "maximum", def.maximum);
var formatContributor = (ranges) => (agg, def) => {
  setFormat(agg, def.format);
  const [minimum, maximum] = ranges[def.format];
  narrowMin(agg, "minimum", minimum);
  narrowMax(agg, "maximum", maximum);
};
var contributors = {
  greater_than: (agg, def) => narrowMin(agg, def.inclusive ? "minimum" : "exclusiveMinimum", def.value),
  less_than: (agg, def) => narrowMax(agg, def.inclusive ? "maximum" : "exclusiveMaximum", def.value),
  multiple_of: (agg, def) => addDivisor(agg, def.value),
  number_format: formatContributor(NUMBER_FORMAT_RANGES),
  bigint_format: formatContributor(BIGINT_FORMAT_RANGES),
  min_length: minContributor,
  max_length: maxContributor,
  length_equals: (agg, def) => narrowBoth(agg, def.length),
  min_size: minContributor,
  max_size: maxContributor,
  size_equals: (agg, def) => narrowBoth(agg, def.size),
  string_format: (agg, def) => {
    setFormat(agg, def.format);
    if (def.pattern)
      addPattern(agg, def.pattern);
    if (def.format === "base64" || def.format === "base64url")
      agg.contentEncoding = def.format;
    if (def.local || def.precision === -1)
      agg.laxFormat = true;
  },
  mime_type: (agg, def) => intersectMime(agg, def.mime)
};
function aggregateChecks(schema) {
  const agg = {};
  const def = schema._zod.def;
  const list = schema._zod.traits.has("$ZodCheck") ? [schema, ...def.checks ?? []] : def.checks ?? [];
  for (const ch of list)
    contributors[ch._zod.def.check]?.(agg, ch._zod.def);
  const bag = schema._zod.bag;
  if (bag.minimum !== undefined)
    narrowMin(agg, "minimum", bag.minimum);
  if (bag.exclusiveMinimum !== undefined)
    narrowMin(agg, "exclusiveMinimum", bag.exclusiveMinimum);
  if (bag.maximum !== undefined)
    narrowMax(agg, "maximum", bag.maximum);
  if (bag.exclusiveMaximum !== undefined)
    narrowMax(agg, "exclusiveMaximum", bag.exclusiveMaximum);
  if (bag.multipleOf !== undefined)
    addDivisor(agg, bag.multipleOf);
  if (bag.format !== undefined) {
    agg.format ?? (agg.format = bag.format);
    if (bag.format.includes("int"))
      agg.isInt = true;
  }
  if (bag.mime)
    intersectMime(agg, bag.mime);
  for (const pattern of bag.patterns ?? [])
    addPattern(agg, pattern);
  return agg;
}
var formatMap = {
  guid: "uuid",
  url: "uri",
  datetime: "date-time",
  json_string: "json-string",
  regex: ""
};
var exactPatterns = new Map([
  [base64Charset, base64],
  [base64urlCharset, base64url]
]);
var exactPattern = (p) => exactPatterns.get(p) ?? p;
var stringProcessor = (schema, ctx, _json, _params) => {
  const json = _json;
  json.type = "string";
  const { minimum, maximum, format, patterns, contentEncoding, laxFormat } = aggregateChecks(schema);
  if (typeof minimum === "number")
    json.minLength = minimum;
  if (typeof maximum === "number")
    json.maxLength = maximum;
  if (format) {
    json.format = formatMap[format] ?? format;
    if (json.format === "")
      delete json.format;
    if (format === "time" || laxFormat) {
      delete json.format;
    }
  }
  if (contentEncoding)
    json.contentEncoding = contentEncoding;
  if (patterns && patterns.size > 0) {
    const patternList = [...patterns].map(exactPattern);
    if (patternList.length === 1)
      json.pattern = patternList[0].source;
    else if (patternList.length > 1) {
      json.allOf = [
        ...patternList.map((regex) => ({
          ...ctx.target === "draft-07" || ctx.target === "draft-04" || ctx.target === "openapi-3.0" ? { type: "string" } : {},
          pattern: regex.source
        }))
      ];
    }
  }
};
var numberProcessor = (schema, ctx, _json, params) => {
  const json = _json;
  const { minimum, maximum, multipleOf, exclusiveMaximum, exclusiveMinimum, isInt } = aggregateChecks(schema);
  json.type = isInt ? "integer" : "number";
  const exMin = typeof exclusiveMinimum === "number" && exclusiveMinimum >= (minimum ?? Number.NEGATIVE_INFINITY);
  const exMax = typeof exclusiveMaximum === "number" && exclusiveMaximum <= (maximum ?? Number.POSITIVE_INFINITY);
  const legacy = ctx.target === "draft-04" || ctx.target === "openapi-3.0";
  if (exMin) {
    if (legacy) {
      json.minimum = exclusiveMinimum;
      json.exclusiveMinimum = true;
    } else {
      json.exclusiveMinimum = exclusiveMinimum;
    }
  } else if (typeof minimum === "number") {
    json.minimum = minimum;
  }
  if (exMax) {
    if (legacy) {
      json.maximum = exclusiveMaximum;
      json.exclusiveMaximum = true;
    } else {
      json.exclusiveMaximum = exclusiveMaximum;
    }
  } else if (typeof maximum === "number") {
    json.maximum = maximum;
  }
  if (multipleOf) {
    const divisors = new Set;
    for (const divisor of multipleOf) {
      if (Number.isFinite(divisor) && divisor !== 0)
        divisors.add(Math.abs(divisor));
      else
        handleUnrepresentable(schema, ctx, json, params, `A multipleOf divisor of ${divisor} cannot be represented in JSON Schema`);
    }
    const [first, ...rest] = divisors;
    if (first !== undefined)
      json.multipleOf = first;
    if (rest.length)
      json.allOf = [...json.allOf ?? [], ...rest.map((m) => ({ multipleOf: m }))];
  }
};
var booleanProcessor = (_schema, _ctx, json, _params) => {
  json.type = "boolean";
};
var neverProcessor = (_schema, _ctx, json, _params) => {
  json.not = {};
};
var unknownProcessor = (_schema, _ctx, _json, _params) => {};
var enumProcessor = (schema, _ctx, json, _params) => {
  const def = schema._zod.def;
  const values = getEnumValues(def.entries);
  if (values.length === 0) {
    json.not = {};
    return;
  }
  if (values.every((v) => typeof v === "number"))
    json.type = "number";
  if (values.every((v) => typeof v === "string"))
    json.type = "string";
  json.enum = values;
};
var literalProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  if (def.values.length === 0) {
    json.not = {};
    return;
  }
  const vals = [];
  for (const val of def.values) {
    if (val === undefined) {
      if (handleUnrepresentable(schema, ctx, json, params, "Literal `undefined` cannot be represented in JSON Schema"))
        return;
    } else if (typeof val === "bigint") {
      if (handleUnrepresentable(schema, ctx, json, params, "BigInt literals cannot be represented in JSON Schema"))
        return;
      vals.push(Number(val));
    } else {
      vals.push(val);
    }
  }
  if (vals.length === 0) {} else if (vals.length === 1) {
    const val = vals[0];
    json.type = val === null ? "null" : typeof val;
    if (ctx.target === "draft-04" || ctx.target === "openapi-3.0") {
      json.enum = [val];
    } else {
      json.const = val;
    }
  } else {
    if (vals.every((v) => typeof v === "number"))
      json.type = "number";
    if (vals.every((v) => typeof v === "string"))
      json.type = "string";
    if (vals.every((v) => typeof v === "boolean"))
      json.type = "boolean";
    if (vals.every((v) => v === null))
      json.type = "null";
    json.enum = vals;
  }
};
var customProcessor = (schema, ctx, json, params) => {
  handleUnrepresentable(schema, ctx, json, params, "Custom types cannot be represented in JSON Schema");
};
var transformProcessor = (schema, ctx, json, params) => {
  handleUnrepresentable(schema, ctx, json, params, "Transforms cannot be represented in JSON Schema");
};
var arrayProcessor = (schema, ctx, _json, params) => {
  const json = _json;
  const def = schema._zod.def;
  const { minimum, maximum } = aggregateChecks(schema);
  if (typeof minimum === "number")
    json.minItems = minimum;
  if (typeof maximum === "number")
    json.maxItems = maximum;
  json.type = "array";
  json.items = processSchema(def.element, ctx, {
    ...params,
    path: [...params.path, "items"]
  });
};
function inputOptin(schema) {
  const def = schema._zod.def;
  if (def.type === "pipe" && def.in._zod.traits.has("$ZodTransform")) {
    return inputOptin(def.out);
  }
  if (def.type === "catch") {
    return inputOptin(def.innerType);
  }
  return schema._zod.optin;
}
var objectProcessor = (schema, ctx, _json, params) => {
  const json = _json;
  const def = schema._zod.def;
  const shape = def.shape;
  const symbolKeys = Object.getOwnPropertySymbols(shape);
  if (symbolKeys.length && handleUnrepresentable(schema, ctx, json, params, "Symbol keys cannot be represented in JSON Schema")) {
    return;
  }
  json.type = "object";
  json.properties = {};
  for (const key in shape) {
    assignProp(json.properties, key, processSchema(shape[key], ctx, {
      ...params,
      path: [...params.path, "properties", key]
    }));
  }
  const requiredKeys = [];
  for (const key of Object.keys(shape)) {
    const field = def.shape[key];
    if (ctx.io === "input" ? inputOptin(field) === undefined : field._zod.optout === undefined) {
      requiredKeys.push(key);
    }
  }
  if (requiredKeys.length > 0) {
    json.required = requiredKeys;
  }
  if (def.catchall?._zod.def.type === "never") {
    json.additionalProperties = false;
  } else if (!def.catchall) {
    if (ctx.io === "output")
      json.additionalProperties = false;
  } else if (def.catchall) {
    json.additionalProperties = processSchema(def.catchall, ctx, {
      ...params,
      path: [...params.path, "additionalProperties"]
    });
  }
};
var unionProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  const isExclusive = def.inclusive === false;
  const options = def.options.map((x, i) => processSchema(x, ctx, {
    ...params,
    path: [...params.path, isExclusive ? "oneOf" : "anyOf", i]
  }));
  if (isExclusive) {
    json.oneOf = options;
  } else {
    json.anyOf = options;
  }
};
var intersectionProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  const a = processSchema(def.left, ctx, {
    ...params,
    path: [...params.path, "allOf", 0]
  });
  const b = processSchema(def.right, ctx, {
    ...params,
    path: [...params.path, "allOf", 1]
  });
  const isSimpleIntersection = (val) => "allOf" in val && Object.keys(val).length === 1;
  const allOf = [
    ...isSimpleIntersection(a) ? a.allOf : [a],
    ...isSimpleIntersection(b) ? b.allOf : [b]
  ];
  json.allOf = allOf;
  ctx.intersections.push(allOf);
};
var pendingRecords = new WeakMap;
var nullableProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  const inner = processSchema(def.innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  if (ctx.target === "openapi-3.0") {
    seen.ref = def.innerType;
    json.nullable = true;
  } else {
    json.anyOf = [inner, { type: "null" }];
  }
};
var nonoptionalProcessor = (schema, ctx, _json, params) => {
  const def = schema._zod.def;
  processSchema(def.innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  seen.ref = def.innerType;
};
var UNREPRESENTABLE_DEFAULT = /* @__PURE__ */ Symbol();
function serializeDefaultValue(value, schema, ctx, json, params) {
  let unrepresentable = false;
  const serialized = JSON.stringify(value, (_, val) => {
    if (typeof val !== "bigint")
      return val;
    unrepresentable = true;
    return null;
  });
  if (!unrepresentable)
    return JSON.parse(serialized);
  handleUnrepresentable(schema, ctx, json, params, "BigInt defaults cannot be represented in JSON Schema");
  return UNREPRESENTABLE_DEFAULT;
}
var defaultProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  processSchema(def.innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  seen.ref = def.innerType;
  const value = serializeDefaultValue(def.defaultValue, schema, ctx, json, params);
  if (value !== UNREPRESENTABLE_DEFAULT)
    json.default = value;
};
var prefaultProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  processSchema(def.innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  seen.ref = def.innerType;
  if (ctx.io !== "input")
    return;
  const value = serializeDefaultValue(def.defaultValue, schema, ctx, json, params);
  if (value !== UNREPRESENTABLE_DEFAULT)
    json._prefault = value;
};
var catchProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  processSchema(def.innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  seen.ref = def.innerType;
  let catchValue;
  try {
    catchValue = def.catchValue(undefined);
  } catch {
    handleUnrepresentable(schema, ctx, json, params, "Dynamic catch values are not supported in JSON Schema");
    return;
  }
  json.default = catchValue;
};
var pipeProcessor = (schema, ctx, _json, params) => {
  const def = schema._zod.def;
  const inIsTransform = def.in._zod.traits.has("$ZodTransform");
  const innerType = ctx.io === "input" ? inIsTransform ? def.out : def.in : def.out;
  processSchema(innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  seen.ref = innerType;
};
var readonlyProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  processSchema(def.innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  seen.ref = def.innerType;
  json.readOnly = true;
};
var optionalProcessor = (schema, ctx, _json, params) => {
  const def = schema._zod.def;
  processSchema(def.innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  seen.ref = def.innerType;
};
// node_modules/zod/v4/classic/errors.js
var _installedErrorProtos = /* @__PURE__ */ new WeakSet([Object.prototype, Error.prototype]);
function _lazyMethod(proto, key, make) {
  Object.defineProperty(proto, key, {
    configurable: true,
    enumerable: false,
    get() {
      const value = make(this);
      Object.defineProperty(this, key, { value, configurable: true, writable: true });
      return value;
    },
    set(value) {
      Object.defineProperty(this, key, { value, configurable: true, writable: true });
    }
  });
}
var initializer2 = (inst, issues) => {
  $ZodError.init(inst, issues);
  inst.name = "ZodError";
  const proto = Object.getPrototypeOf(inst);
  if (_installedErrorProtos.has(proto))
    return;
  _installedErrorProtos.add(proto);
  _lazyMethod(proto, "format", (self) => (mapper) => formatError(self, mapper));
  _lazyMethod(proto, "flatten", (self) => (mapper) => flattenError(self, mapper));
  _lazyMethod(proto, "addIssue", (self) => (issue) => {
    self.issues.push(issue);
    self.message = JSON.stringify(self.issues, jsonStringifyReplacer, 2);
  });
  _lazyMethod(proto, "addIssues", (self) => (issues) => {
    self.issues.push(...issues);
    self.message = JSON.stringify(self.issues, jsonStringifyReplacer, 2);
  });
  Object.defineProperty(proto, "isEmpty", {
    configurable: true,
    enumerable: false,
    get() {
      return this.issues.length === 0;
    }
  });
};
var ZodError = /* @__PURE__ */ $constructor("ZodError", initializer2);
var ZodRealError = /* @__PURE__ */ $constructor("ZodError", initializer2, undefined, {
  Parent: Error
});

// node_modules/zod/v4/classic/parse.js
var parse2 = /* @__PURE__ */ _parse(ZodRealError);
var parseAsync = /* @__PURE__ */ _parseAsync(ZodRealError);
var safeParse = /* @__PURE__ */ _safeParse(ZodRealError);
var safeParseAsync = /* @__PURE__ */ _safeParseAsync(ZodRealError);
var encode = /* @__PURE__ */ _encode(ZodRealError);
var decode = /* @__PURE__ */ _decode(ZodRealError);
var encodeAsync = /* @__PURE__ */ _encodeAsync(ZodRealError);
var decodeAsync = /* @__PURE__ */ _decodeAsync(ZodRealError);
var safeEncode = /* @__PURE__ */ _safeEncode(ZodRealError);
var safeDecode = /* @__PURE__ */ _safeDecode(ZodRealError);
var safeEncodeAsync = /* @__PURE__ */ _safeEncodeAsync(ZodRealError);
var safeDecodeAsync = /* @__PURE__ */ _safeDecodeAsync(ZodRealError);

// node_modules/zod/v4/classic/schemas.js
function _ensureDefaultLocale() {
  if (!globalConfig.localeError)
    config(en_default());
}
function _ensureDefaultMemoizer() {
  if (!globalConfig.memoizer)
    config({ memoizer: memoizer() });
}
var ZodType = /* @__PURE__ */ $constructor("ZodType", (inst, def) => {
  _ensureDefaultLocale();
  $ZodType.init(inst, def);
  inst.def = def;
  inst.type = def.type;
  return inst;
}, {
  check(...chks) {
    const def = this.def;
    return this.clone(mergeDefs(def, {
      checks: [
        ...def.checks ?? [],
        ...chks.map((ch) => typeof ch === "function" ? { _zod: { check: ch, def: { check: "custom" }, onattach: [] } } : ch)
      ]
    }), { parent: true });
  },
  with(...chks) {
    return this.check(...chks);
  },
  clone(def, params) {
    return clone(this, def, params);
  },
  brand() {
    return this;
  },
  register(reg, meta) {
    reg.add(this, meta);
    return this;
  },
  refine(check, params) {
    return this.check(refine(check, params));
  },
  superRefine(refinement, params) {
    return this.check(superRefine(refinement, params));
  },
  overwrite(fn) {
    return this.check(_overwrite(fn));
  },
  optional() {
    return optional(this);
  },
  exactOptional() {
    return exactOptional(this);
  },
  nullable() {
    return nullable(this);
  },
  nullish() {
    return optional(nullable(this));
  },
  nonoptional(params) {
    return nonoptional(this, params);
  },
  array() {
    return array(this);
  },
  or(arg) {
    return union([this, arg]);
  },
  and(arg) {
    return intersection(this, arg);
  },
  transform(tx) {
    return pipe(this, transform(tx));
  },
  default(d) {
    return _default(this, d);
  },
  prefault(d) {
    return prefault(this, d);
  },
  catch(params) {
    return _catch(this, params);
  },
  pipe(target) {
    return pipe(this, target);
  },
  readonly() {
    return readonly(this);
  },
  describe(description) {
    const cl = this.clone();
    globalRegistry.add(cl, { description });
    return cl;
  },
  meta(...args) {
    if (args.length === 0)
      return globalRegistry.get(this);
    const cl = this.clone();
    globalRegistry.add(cl, args[0]);
    return cl;
  },
  isOptional() {
    return this.safeParse(undefined).success;
  },
  isNullable() {
    return this.safeParse(null).success;
  },
  apply(fn, ...args) {
    return args.length === 0 ? fn(this) : fn(this, ...args);
  },
  get "~standard"() {
    return hide(this, "~standard", {
      ...standardProps(this),
      jsonSchema: {
        input: createStandardJSONSchemaMethod(this, "input"),
        output: createStandardJSONSchemaMethod(this, "output")
      }
    });
  },
  set "~standard"(value) {
    own(this, "~standard", value);
  },
  parse: function _parse(data, params) {
    return parse2(this, data, params, { callee: _parse });
  },
  parseAsync: async function _parseAsync(data, params) {
    return await parseAsync(this, data, params, { callee: _parseAsync });
  },
  safeParse(data, params) {
    return safeParse(this, data, params);
  },
  async safeParseAsync(data, params) {
    return safeParseAsync(this, data, params);
  },
  get spa() {
    return this?.safeParseAsync;
  },
  set spa(value) {
    own(this, "spa", value);
  },
  validate(data, params) {
    return validate(this, data, params);
  },
  validateAsync(data, params) {
    return validateAsync(this, data, params);
  },
  encode: function _encode(data, params) {
    return encode(this, data, params, { callee: _encode });
  },
  decode: function _decode(data, params) {
    return decode(this, data, params, { callee: _decode });
  },
  encodeAsync: async function _encodeAsync(data, params) {
    return await encodeAsync(this, data, params, { callee: _encodeAsync });
  },
  decodeAsync: async function _decodeAsync(data, params) {
    return await decodeAsync(this, data, params, { callee: _decodeAsync });
  },
  safeEncode(data, params) {
    return safeEncode(this, data, params);
  },
  safeDecode(data, params) {
    return safeDecode(this, data, params);
  },
  async safeEncodeAsync(data, params) {
    return safeEncodeAsync(this, data, params);
  },
  async safeDecodeAsync(data, params) {
    return safeDecodeAsync(this, data, params);
  },
  toJSONSchema(params) {
    return createToJSONSchemaMethod(this, {})(params);
  },
  get description() {
    return globalRegistry.get(this)?.description;
  },
  get _def() {
    return this._zod.def;
  }
});
var _ZodString = /* @__PURE__ */ $constructor("_ZodString", (inst, def) => {
  $ZodString.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => stringProcessor(inst, ctx, json, params);
}, /* @__PURE__ */ derived({
  format: (inst) => aggregateChecks(inst).format ?? null,
  minLength: (inst) => aggregateChecks(inst).minimum ?? null,
  maxLength: (inst) => aggregateChecks(inst).maximum ?? null
}, {
  regex(...args) {
    return this.check(_regex(...args));
  },
  includes(...args) {
    return this.check(_includes(...args));
  },
  startsWith(...args) {
    return this.check(_startsWith(...args));
  },
  endsWith(...args) {
    return this.check(_endsWith(...args));
  },
  min(...args) {
    return this.check(_minLength(...args));
  },
  max(...args) {
    return this.check(_maxLength(...args));
  },
  length(...args) {
    return this.check(_length(...args));
  },
  nonempty(...args) {
    return this.check(_minLength(1, ...args));
  },
  lowercase(params) {
    return this.check(_lowercase(params));
  },
  uppercase(params) {
    return this.check(_uppercase(params));
  },
  trim() {
    return this.check(_trim());
  },
  normalize(...args) {
    return this.check(_normalize(...args));
  },
  toLowerCase() {
    return this.check(_toLowerCase());
  },
  toUpperCase() {
    return this.check(_toUpperCase());
  },
  slugify() {
    return this.check(_slugify());
  }
}));
var ZodString = /* @__PURE__ */ $constructor("ZodString", (inst, def) => {
  $ZodString.init(inst, def);
  _ZodString.init(inst, def);
}, {
  email(params) {
    return this.check(_email(ZodEmail, params));
  },
  url(params) {
    return this.check(_url(ZodURL, params));
  },
  jwt(params) {
    return this.check(_jwt(ZodJWT, params));
  },
  emoji(params) {
    return this.check(_emoji2(ZodEmoji, params));
  },
  guid(params) {
    return this.check(_guid(ZodGUID, params));
  },
  uuid(params) {
    return this.check(_uuid(ZodUUID, params));
  },
  uuidv4(params) {
    return this.check(_uuidv4(ZodUUID, params));
  },
  uuidv6(params) {
    return this.check(_uuidv6(ZodUUID, params));
  },
  uuidv7(params) {
    return this.check(_uuidv7(ZodUUID, params));
  },
  nanoid(params) {
    return this.check(_nanoid(ZodNanoID, params));
  },
  cuid(params) {
    return this.check(_cuid(ZodCUID, params));
  },
  cuid2(params) {
    return this.check(_cuid2(ZodCUID2, params));
  },
  ulid(params) {
    return this.check(_ulid(ZodULID, params));
  },
  base64(params) {
    return this.check(_base64(ZodBase64, params));
  },
  base64url(params) {
    return this.check(_base64url(ZodBase64URL, params));
  },
  xid(params) {
    return this.check(_xid(ZodXID, params));
  },
  ksuid(params) {
    return this.check(_ksuid(ZodKSUID, params));
  },
  ipv4(params) {
    return this.check(_ipv4(ZodIPv4, params));
  },
  ipv6(params) {
    return this.check(_ipv6(ZodIPv6, params));
  },
  cidrv4(params) {
    return this.check(_cidrv4(ZodCIDRv4, params));
  },
  cidrv6(params) {
    return this.check(_cidrv6(ZodCIDRv6, params));
  },
  e164(params) {
    return this.check(_e164(ZodE164, params));
  },
  datetime(params) {
    return this.check(_isoDateTime(ZodISODateTime, params));
  },
  date(params) {
    return this.check(_isoDate(ZodISODate, params));
  },
  time(params) {
    return this.check(_isoTime(ZodISOTime, params));
  },
  duration(params) {
    return this.check(_isoDuration(ZodISODuration, params));
  }
});
function string2(params) {
  return _string(ZodString, params);
}
var ZodStringFormat = /* @__PURE__ */ $constructor("ZodStringFormat", (inst, def) => {
  $ZodStringFormat.init(inst, def);
  _ZodString.init(inst, def);
});
var ZodISODateTime = /* @__PURE__ */ $constructor("ZodISODateTime", (inst, def) => {
  $ZodISODateTime.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodISODate = /* @__PURE__ */ $constructor("ZodISODate", (inst, def) => {
  $ZodISODate.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodISOTime = /* @__PURE__ */ $constructor("ZodISOTime", (inst, def) => {
  $ZodISOTime.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodISODuration = /* @__PURE__ */ $constructor("ZodISODuration", (inst, def) => {
  $ZodISODuration.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodEmail = /* @__PURE__ */ $constructor("ZodEmail", (inst, def) => {
  $ZodEmail.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodGUID = /* @__PURE__ */ $constructor("ZodGUID", (inst, def) => {
  $ZodGUID.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodUUID = /* @__PURE__ */ $constructor("ZodUUID", (inst, def) => {
  $ZodUUID.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodURL = /* @__PURE__ */ $constructor("ZodURL", (inst, def) => {
  $ZodURL.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodEmoji = /* @__PURE__ */ $constructor("ZodEmoji", (inst, def) => {
  $ZodEmoji.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodNanoID = /* @__PURE__ */ $constructor("ZodNanoID", (inst, def) => {
  $ZodNanoID.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodCUID = /* @__PURE__ */ $constructor("ZodCUID", (inst, def) => {
  $ZodCUID.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodCUID2 = /* @__PURE__ */ $constructor("ZodCUID2", (inst, def) => {
  $ZodCUID2.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodULID = /* @__PURE__ */ $constructor("ZodULID", (inst, def) => {
  $ZodULID.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodXID = /* @__PURE__ */ $constructor("ZodXID", (inst, def) => {
  $ZodXID.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodKSUID = /* @__PURE__ */ $constructor("ZodKSUID", (inst, def) => {
  $ZodKSUID.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodIPv4 = /* @__PURE__ */ $constructor("ZodIPv4", (inst, def) => {
  $ZodIPv4.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodIPv6 = /* @__PURE__ */ $constructor("ZodIPv6", (inst, def) => {
  $ZodIPv6.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodCIDRv4 = /* @__PURE__ */ $constructor("ZodCIDRv4", (inst, def) => {
  $ZodCIDRv4.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodCIDRv6 = /* @__PURE__ */ $constructor("ZodCIDRv6", (inst, def) => {
  $ZodCIDRv6.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodBase64 = /* @__PURE__ */ $constructor("ZodBase64", (inst, def) => {
  $ZodBase64.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodBase64URL = /* @__PURE__ */ $constructor("ZodBase64URL", (inst, def) => {
  $ZodBase64URL.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodE164 = /* @__PURE__ */ $constructor("ZodE164", (inst, def) => {
  $ZodE164.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodJWT = /* @__PURE__ */ $constructor("ZodJWT", (inst, def) => {
  $ZodJWT.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodNumber = /* @__PURE__ */ $constructor("ZodNumber", (inst, def) => {
  $ZodNumber.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => numberProcessor(inst, ctx, json, params);
  inst.isFinite = true;
}, /* @__PURE__ */ derived({
  minValue: (inst) => {
    const { minimum, exclusiveMinimum } = aggregateChecks(inst);
    return Math.max(minimum ?? Number.NEGATIVE_INFINITY, exclusiveMinimum ?? Number.NEGATIVE_INFINITY);
  },
  maxValue: (inst) => {
    const { maximum, exclusiveMaximum } = aggregateChecks(inst);
    return Math.min(maximum ?? Number.POSITIVE_INFINITY, exclusiveMaximum ?? Number.POSITIVE_INFINITY);
  },
  isInt: (inst) => {
    const { isInt, multipleOf } = aggregateChecks(inst);
    return !!isInt || !!multipleOf?.some(Number.isSafeInteger);
  },
  format: (inst) => aggregateChecks(inst).format ?? null
}, {
  gt(value, params) {
    return this.check(_gt(value, params));
  },
  gte(value, params) {
    return this.check(_gte(value, params));
  },
  min(value, params) {
    return this.check(_gte(value, params));
  },
  lt(value, params) {
    return this.check(_lt(value, params));
  },
  lte(value, params) {
    return this.check(_lte(value, params));
  },
  max(value, params) {
    return this.check(_lte(value, params));
  },
  int(params) {
    return this.check(int(params));
  },
  safe(params) {
    return this.check(int(params));
  },
  positive(params) {
    return this.check(_gt(0, params));
  },
  nonnegative(params) {
    return this.check(_gte(0, params));
  },
  negative(params) {
    return this.check(_lt(0, params));
  },
  nonpositive(params) {
    return this.check(_lte(0, params));
  },
  multipleOf(value, params) {
    return this.check(_multipleOf(value, params));
  },
  step(value, params) {
    return this.check(_multipleOf(value, params));
  },
  finite() {
    return this;
  }
}));
function number2(params) {
  return _number(ZodNumber, params);
}
var ZodNumberFormat = /* @__PURE__ */ $constructor("ZodNumberFormat", (inst, def) => {
  $ZodNumberFormat.init(inst, def);
  ZodNumber.init(inst, def);
});
function int(params) {
  return _int(ZodNumberFormat, params);
}
var ZodBoolean = /* @__PURE__ */ $constructor("ZodBoolean", (inst, def) => {
  $ZodBoolean.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => booleanProcessor(inst, ctx, json, params);
});
function boolean2(params) {
  return _boolean(ZodBoolean, params);
}
var ZodUnknown = /* @__PURE__ */ $constructor("ZodUnknown", (inst, def) => {
  $ZodUnknown.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => unknownProcessor(inst, ctx, json, params);
});
function unknown() {
  return _unknown(ZodUnknown);
}
var ZodNever = /* @__PURE__ */ $constructor("ZodNever", (inst, def) => {
  $ZodNever.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => neverProcessor(inst, ctx, json, params);
});
function never(params) {
  return _never(ZodNever, params);
}
var ZodArray = /* @__PURE__ */ $constructor("ZodArray", (inst, def) => {
  _ensureDefaultMemoizer();
  $ZodArray.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => arrayProcessor(inst, ctx, json, params);
  inst.element = def.element;
}, {
  min(n, params) {
    return this.check(_minLength(n, params));
  },
  nonempty(params) {
    return this.check(_minLength(1, params));
  },
  max(n, params) {
    return this.check(_maxLength(n, params));
  },
  length(n, params) {
    return this.check(_length(n, params));
  },
  unwrap() {
    return this.element;
  }
});
function array(element, params) {
  return _array(ZodArray, element, params);
}
var ZodObject = /* @__PURE__ */ $constructor("ZodObject", (inst, def) => {
  _ensureDefaultMemoizer();
  $ZodObjectJIT.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => objectProcessor(inst, ctx, json, params);
  installLazyProp(inst, "shape", (self) => self._zod.def.shape, false);
}, {
  keyof() {
    return _enum(Object.keys(this._zod.def.shape));
  },
  catchall(catchall) {
    return this.clone(mergeDefs(this._zod.def, { catchall }));
  },
  passthrough() {
    return this.clone(mergeDefs(this._zod.def, { catchall: unknown() }));
  },
  loose() {
    return this.clone(mergeDefs(this._zod.def, { catchall: unknown() }));
  },
  strict() {
    return this.clone(mergeDefs(this._zod.def, { catchall: never() }));
  },
  strip() {
    return this.clone(mergeDefs(this._zod.def, { catchall: undefined }));
  },
  extend(incoming) {
    return extend(this, incoming);
  },
  safeExtend(incoming) {
    return safeExtend(this, incoming);
  },
  merge(other) {
    return merge(this, other);
  },
  pick(mask) {
    return pick(this, mask);
  },
  omit(mask) {
    return omit(this, mask);
  },
  partial(...args) {
    return partial(ZodOptional, this, args[0]);
  },
  exactPartial(...args) {
    return partial(ZodExactOptional, this, args[0], "exactPartial");
  },
  required(...args) {
    return required(ZodNonOptional, this, args[0]);
  }
});
function object(shape, params) {
  const def = {
    type: "object",
    shape: shape ?? {},
    ...normalizeParams(params)
  };
  return new ZodObject(def);
}
var ZodUnion = /* @__PURE__ */ $constructor("ZodUnion", (inst, def) => {
  $ZodUnion.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => unionProcessor(inst, ctx, json, params);
  inst.options = def.options;
});
function union(options, params) {
  return new ZodUnion({
    type: "union",
    options,
    ...normalizeParams(params)
  });
}
var ZodDiscriminatedUnion = /* @__PURE__ */ $constructor("ZodDiscriminatedUnion", (inst, def) => {
  ZodUnion.init(inst, def);
  $ZodDiscriminatedUnion.init(inst, def);
});
function discriminatedUnion(discriminator, options, params) {
  return new ZodDiscriminatedUnion({
    type: "union",
    options,
    discriminator,
    ...normalizeParams(params)
  });
}
var ZodIntersection = /* @__PURE__ */ $constructor("ZodIntersection", (inst, def) => {
  $ZodIntersection.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => intersectionProcessor(inst, ctx, json, params);
});
function intersection(left, right) {
  return new ZodIntersection({
    type: "intersection",
    left,
    right
  });
}
var ZodEnum = /* @__PURE__ */ $constructor("ZodEnum", (inst, def) => {
  $ZodEnum.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => enumProcessor(inst, ctx, json, params);
  inst.enum = def.entries;
  inst.options = [...inst._zod.values];
  const keys = new Set(Object.keys(def.entries));
  inst.extract = (values, params) => {
    const newEntries = {};
    for (const value of values) {
      if (keys.has(value)) {
        newEntries[value] = def.entries[value];
      } else
        throw new Error(`Key ${value} not found in enum`);
    }
    return new ZodEnum({
      ...def,
      checks: [],
      ...normalizeParams(params),
      entries: newEntries
    });
  };
  inst.exclude = (values, params) => {
    const newEntries = { ...def.entries };
    for (const value of values) {
      if (keys.has(value)) {
        delete newEntries[value];
      } else
        throw new Error(`Key ${value} not found in enum`);
    }
    return new ZodEnum({
      ...def,
      checks: [],
      ...normalizeParams(params),
      entries: newEntries
    });
  };
});
function _enum(values, params) {
  const entries = Array.isArray(values) ? Object.fromEntries(values.map((v) => [v, v])) : values;
  return new ZodEnum({
    type: "enum",
    entries,
    ...normalizeParams(params)
  });
}
var ZodLiteral = /* @__PURE__ */ $constructor("ZodLiteral", (inst, def) => {
  $ZodLiteral.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => literalProcessor(inst, ctx, json, params);
  inst.values = new Set(def.values);
  Object.defineProperty(inst, "value", {
    get() {
      if (def.values.length > 1) {
        throw new Error("This schema contains multiple valid literal values. Use `.values` instead.");
      }
      return def.values[0];
    }
  });
});
function literal(value, params) {
  return new ZodLiteral({
    type: "literal",
    values: Array.isArray(value) ? value : [value],
    ...normalizeParams(params)
  });
}
var ZodTransform = /* @__PURE__ */ $constructor("ZodTransform", (inst, def) => {
  _ensureDefaultMemoizer();
  $ZodTransform.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => transformProcessor(inst, ctx, json, params);
  inst._zod.parse = (payload, _ctx) => {
    if (_ctx.direction === "backward") {
      throw new $ZodEncodeError(inst.constructor.name);
    }
    payload.addIssue = (issue2) => {
      if (typeof issue2 === "string") {
        payload.issues.push(issue(issue2, payload.value, def));
      } else {
        const _issue = issue2;
        if (_issue.fatal)
          _issue.continue = false;
        _issue.code ?? (_issue.code = "custom");
        if (!("input" in _issue))
          _issue.input = payload.value;
        _issue.inst ?? (_issue.inst = inst);
        payload.issues.push(issue(_issue));
      }
    };
    const output = def.transform(payload.value, payload);
    if (output instanceof Promise) {
      return output.then((output) => {
        payload.value = output;
        return payload;
      });
    }
    payload.value = output;
    return payload;
  };
});
function transform(fn) {
  return new ZodTransform({
    type: "transform",
    transform: fn
  });
}
var ZodOptional = /* @__PURE__ */ $constructor("ZodOptional", (inst, def) => {
  $ZodOptional.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => optionalProcessor(inst, ctx, json, params);
  inst.unwrap = () => inst._zod.def.innerType;
});
function optional(innerType) {
  return new ZodOptional({
    type: "optional",
    innerType
  });
}
var ZodExactOptional = /* @__PURE__ */ $constructor("ZodExactOptional", (inst, def) => {
  $ZodExactOptional.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => optionalProcessor(inst, ctx, json, params);
  inst.unwrap = () => inst._zod.def.innerType;
});
function exactOptional(innerType) {
  return new ZodExactOptional({
    type: "optional",
    innerType
  });
}
var ZodNullable = /* @__PURE__ */ $constructor("ZodNullable", (inst, def) => {
  $ZodNullable.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => nullableProcessor(inst, ctx, json, params);
  inst.unwrap = () => inst._zod.def.innerType;
});
function nullable(innerType) {
  return new ZodNullable({
    type: "nullable",
    innerType
  });
}
var ZodDefault = /* @__PURE__ */ $constructor("ZodDefault", (inst, def) => {
  $ZodDefault.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => defaultProcessor(inst, ctx, json, params);
  inst.unwrap = () => inst._zod.def.innerType;
  inst.removeDefault = inst.unwrap;
});
function _default(innerType, defaultValue) {
  return new ZodDefault({
    type: "default",
    innerType,
    get defaultValue() {
      return typeof defaultValue === "function" ? defaultValue() : shallowClone(defaultValue);
    }
  });
}
var ZodPrefault = /* @__PURE__ */ $constructor("ZodPrefault", (inst, def) => {
  $ZodPrefault.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => prefaultProcessor(inst, ctx, json, params);
  inst.unwrap = () => inst._zod.def.innerType;
});
function prefault(innerType, defaultValue) {
  return new ZodPrefault({
    type: "prefault",
    innerType,
    get defaultValue() {
      return typeof defaultValue === "function" ? defaultValue() : shallowClone(defaultValue);
    }
  });
}
var ZodNonOptional = /* @__PURE__ */ $constructor("ZodNonOptional", (inst, def) => {
  $ZodNonOptional.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => nonoptionalProcessor(inst, ctx, json, params);
  inst.unwrap = () => inst._zod.def.innerType;
});
function nonoptional(innerType, params) {
  return new ZodNonOptional({
    type: "nonoptional",
    innerType,
    ...normalizeParams(params)
  });
}
var ZodCatch = /* @__PURE__ */ $constructor("ZodCatch", (inst, def) => {
  $ZodCatch.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => catchProcessor(inst, ctx, json, params);
  inst.unwrap = () => inst._zod.def.innerType;
  inst.removeCatch = inst.unwrap;
});
function _catch(innerType, catchValue) {
  return new ZodCatch({
    type: "catch",
    innerType,
    catchValue: typeof catchValue === "function" ? catchValue : constantCatch(catchValue)
  });
}
var ZodPipe = /* @__PURE__ */ $constructor("ZodPipe", (inst, def) => {
  $ZodPipe.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => pipeProcessor(inst, ctx, json, params);
  inst.in = def.in;
  inst.out = def.out;
});
function pipe(in_, out) {
  return new ZodPipe({
    type: "pipe",
    in: in_,
    out
  });
}
var ZodReadonly = /* @__PURE__ */ $constructor("ZodReadonly", (inst, def) => {
  $ZodReadonly.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => readonlyProcessor(inst, ctx, json, params);
  inst.unwrap = () => inst._zod.def.innerType;
});
function readonly(innerType) {
  return new ZodReadonly({
    type: "readonly",
    innerType
  });
}
var ZodCustom = /* @__PURE__ */ $constructor("ZodCustom", (inst, def) => {
  $ZodCustom.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => customProcessor(inst, ctx, json, params);
});
function refine(fn, _params = {}) {
  return _refine(ZodCustom, fn, _params);
}
function superRefine(fn, params) {
  return _superRefine(fn, params);
}

// src/contract.ts
import { isAbsolute } from "node:path";
var folder = string2().min(1);
var oid = string2().regex(/^[0-9a-f]{40,64}$/);
var repoPath = string2().min(1).refine((path) => !isAbsolute(path) && !path.split(process.platform === "win32" ? /[\\/]/ : "/").includes(".."), {
  message: "must be a path inside the repository"
});
var viewId = string2().min(1);
var stateRequest = object({ repo: folder, viewId });
var diffRequest = object({
  repo: folder,
  path: repoPath,
  origPath: repoPath.optional(),
  group: _enum(["staged", "unstaged"]),
  force: boolean2().optional(),
  ignoreWhitespace: boolean2().optional()
});
var initRequest = object({ folder, confirmed: boolean2().optional() });
var worktreeDeleteRequest = object({ repo: folder, path: folder });
var pathsRequest = object({ repo: folder, paths: array(repoPath).min(1) });
var lineCount = number2().int().min(0);
var blockRequest = object({
  repo: folder,
  path: repoPath,
  group: _enum(["staged", "unstaged"]),
  action: _enum(["stage", "unstage", "discard"]),
  version: object({ old: string2(), new: string2() }),
  block: object({ oldStart: lineCount, oldCount: lineCount, newStart: lineCount, newCount: lineCount }),
  lines: object({ old: array(lineCount), new: array(lineCount) }).optional(),
  viewId
});
var undoRequest = object({ repo: folder, id: string2().min(1) });
var ignoreRequest = object({ repo: folder, path: repoPath });
var repoRequest = object({ repo: folder });
var autoFetchRequest = object({ repo: folder, isResumed: boolean2().optional() });
var commitRequest = object({
  repo: folder,
  jobId: string2().min(1),
  message: string2().trim().min(1),
  amend: boolean2(),
  noVerify: boolean2(),
  expectedHead: string2().nullable()
});
var refName = string2().min(1);
var jobId = string2().min(1);
var newBranchRequest = object({
  repo: folder,
  jobId,
  base: refName,
  expectedHead: oid,
  branch: refName,
  remote: refName,
  message: string2().trim().min(1),
  noVerify: boolean2()
});
var syncRequest = discriminatedUnion("action", [
  object({ repo: folder, jobId, action: literal("fetch") }),
  object({ repo: folder, jobId, action: literal("unshallow") }),
  object({ repo: folder, jobId, action: literal("pull"), branch: refName }),
  object({ repo: folder, jobId, action: literal("pull-rebase"), branch: refName }),
  object({ repo: folder, jobId, action: literal("update"), branch: refName, remote: refName, upstream: refName }),
  object({ repo: folder, jobId, action: literal("push"), branch: refName, remote: refName, target: refName, confirmed: boolean2().optional() }),
  object({ repo: folder, jobId, action: literal("publish"), branch: refName, remote: refName }),
  object({ repo: folder, jobId, action: literal("preview"), branch: refName, remote: refName, target: refName }),
  object({ repo: folder, jobId, action: literal("force"), oid, remote: refName, target: refName, remoteOid: oid }),
  object({ repo: folder, jobId, action: literal("delete-remote"), remote: refName, target: refName, remoteOid: oid })
]);
var branchRequest = discriminatedUnion("action", [
  object({ repo: folder, action: literal("create"), name: refName, from: refName.optional() }),
  object({ repo: folder, action: literal("switch"), name: refName, remote: refName.optional(), stash: boolean2().optional() }),
  object({ repo: folder, action: literal("detach"), oid, stash: boolean2().optional() }),
  object({ repo: folder, action: literal("rename"), name: refName, to: refName }),
  object({ repo: folder, action: literal("delete"), name: refName, confirmed: boolean2().optional() })
]);
var remoteRequest = object({ repo: folder, name: refName, url: string2().trim().min(1) });
var webRequest = object({ repo: folder, remote: refName });
var stashRequest = discriminatedUnion("action", [
  object({
    repo: folder,
    action: literal("push"),
    message: string2().optional(),
    includeUntracked: boolean2(),
    paths: array(repoPath).min(1).optional()
  }),
  object({ repo: folder, action: _enum(["apply", "pop", "drop"]), oid })
]);
var stashFilesRequest = object({ repo: folder, oid });
var stashDiffRequest = object({
  repo: folder,
  oid,
  path: repoPath,
  origPath: repoPath.optional(),
  isUntracked: boolean2(),
  force: boolean2().optional(),
  ignoreWhitespace: boolean2().optional()
});
var operationRequest = discriminatedUnion("action", [
  object({ repo: folder, jobId, action: literal("abort") }),
  object({ repo: folder, jobId, action: literal("skip"), id: string2() }),
  object({
    repo: folder,
    jobId,
    action: literal("continue"),
    id: string2(),
    message: string2().trim().min(1).optional(),
    noVerify: boolean2().optional()
  })
]);
var conflictRequest = object({ repo: folder, path: repoPath });
var conflicted = {
  repo: folder,
  id: string2(),
  path: repoPath
};
var conflictPart = union([_enum(["current", "incoming", "both"]), object({ text: string2() })]);
var resolveRequest = discriminatedUnion("choice", [
  object({
    ...conflicted,
    choice: _enum(["current", "incoming", "resolved"]),
    overwrites: string2().optional(),
    version: string2().optional()
  }),
  object({
    ...conflicted,
    choice: literal("merged"),
    version: string2(),
    parts: array(conflictPart)
  })
]);
var sessionRequest = object({ repo: folder, prompt: string2().min(1).max(16000) });
var logRequest = object({
  repo: folder,
  scope: union([_enum(["head", "all", "since"]), object({ ref: refName })]),
  base: refName.optional(),
  tips: array(oid).optional(),
  from: oid.optional(),
  skip: number2().int().min(0),
  query: string2().optional(),
  author: string2().optional(),
  since: number2().int().positive().optional(),
  file: object({
    path: repoPath,
    origPath: repoPath.optional(),
    from: oid.optional()
  }).optional()
});
var blameRequest = object({
  repo: folder,
  path: repoPath,
  oid: oid.optional()
});
var authorsRequest = object({ repo: folder, tips: array(oid) });
var commitReadRequest = object({
  repo: folder,
  oid,
  parent: oid.optional(),
  filter: string2().optional(),
  skip: number2().int().min(0)
});
var commitDiffRequest = object({
  repo: folder,
  oid,
  parent: oid.optional(),
  path: repoPath,
  origPath: repoPath.optional(),
  force: boolean2().optional(),
  ignoreWhitespace: boolean2().optional()
});
var compareRequest = object({
  repo: folder,
  base: refName.optional(),
  filter: string2().optional(),
  limit: number2().int().min(1),
  open: repoPath.optional()
});
var compareDiffRequest = object({
  repo: folder,
  from: oid,
  path: repoPath,
  origPath: repoPath.optional(),
  force: boolean2().optional(),
  ignoreWhitespace: boolean2().optional()
});
var resetPreviewRequest = object({ repo: folder, oid });
var seen = { branch: refName.nullable(), expectedHead: oid };
var resetRequest = discriminatedUnion("action", [
  object({
    repo: folder,
    ...seen,
    action: literal("reset"),
    mode: _enum(["soft", "mixed", "hard"]),
    oid,
    loss: string2().optional(),
    stash: boolean2().optional()
  }),
  object({ repo: folder, ...seen, action: literal("undo") })
]);
var source = { name: refName, remote: refName.optional() };
var integratePreviewRequest = object({ repo: folder, action: _enum(["merge", "rebase"]), ...source });
var integrateRequest = discriminatedUnion("action", [
  object({ repo: folder, jobId, ...seen, ...source, oid, action: literal("merge"), noFf: boolean2().optional() }),
  object({ repo: folder, jobId, ...seen, ...source, oid, action: literal("rebase"), autostash: boolean2().optional() })
]);
var pickRequest = object({ repo: folder, jobId, ...seen, action: _enum(["cherry-pick", "revert"]), oid });
var cleanupPreviewRequest = union([
  object({ repo: folder, oid }),
  object({ repo: folder, base: refName.optional() })
]);
var message = string2().trim().min(1).refine((text) => !text.includes("\x00"), { message: "must not contain a NUL byte" });
var cleanupRequest = object({
  repo: folder,
  jobId,
  branch: refName,
  expectedHead: oid,
  commits: array(discriminatedUnion("action", [
    object({ oid, action: _enum(["keep", "drop"]) }),
    object({ oid, action: literal("reword"), message }),
    object({ oid, action: literal("squash"), message: message.optional() })
  ])).min(1).max(100)
});
var cleanupUndoRequest = object({ repo: folder, id: string2(), isDismissed: boolean2().optional() });
var cancelRequest = object({ repo: folder, id: string2().min(1) });

// src/service/git.ts
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { dirname, isAbsolute as isAbsolute2, join, relative, resolve, sep } from "node:path";

class ServiceError extends Error {
  code;
  output;
  constructor(code, message, output) {
    super(message);
    this.code = code;
    this.output = output;
  }
}
var TIMEOUT_MS = 15000;
function gitEnv() {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("OPENCHAMBER_") && name !== "ELECTRON_RUN_AS_NODE" && name !== "LC_ALL"));
  return {
    ...env,
    GIT_TERMINAL_PROMPT: "0",
    GCM_INTERACTIVE: "never",
    SSH_ASKPASS_REQUIRE: "never",
    GIT_EDITOR: "true",
    GIT_OPTIONAL_LOCKS: "0",
    LC_MESSAGES: "C"
  };
}
function start(cwd, args, input, timeout, env) {
  const paths = args[0] === "stash" ? [] : ["--literal-pathspecs"];
  const child = spawn("git", [...paths, "-c", "diff.autoRefreshIndex=false", ...args], { cwd, env: { ...gitEnv(), ...env }, timeout, windowsHide: true });
  child.stdin.on("error", () => {});
  child.stdin.end(input);
  return child;
}
var commandOf = (args) => args.find((arg) => !arg.startsWith("-") && !arg.includes("="));
function stopped(args, timeout) {
  return new ServiceError("GIT_FAILED", `git ${commandOf(args)} was stopped after ${timeout / 1000} seconds`);
}
function runGit(cwd, args, input, timeout = TIMEOUT_MS, env) {
  return new Promise((resolve, reject) => {
    const child = start(cwd, args, input, timeout, env);
    const stdout = [];
    const stderr = [];
    child.stdout.on("data", (chunk) => stdout.push(chunk));
    child.stderr.on("data", (chunk) => stderr.push(chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === null)
        return reject(stopped(args, timeout));
      resolve({ code, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString("utf8") });
    });
  });
}
async function git(cwd, args, input, env) {
  const { code, stdout, stderr } = await runGit(cwd, args, input, TIMEOUT_MS, env);
  if (code !== 0)
    throw new ServiceError("GIT_FAILED", `git ${commandOf(args)} failed`, stderr);
  return stdout;
}
async function gitToEnd(cwd, args, input) {
  const { code, stdout, stderr } = await runGit(cwd, args, input, 0);
  if (code !== 0)
    throw new ServiceError("GIT_FAILED", `git ${commandOf(args)} failed`, stderr || stdout.toString("utf8"));
  return stdout;
}
async function commitOf(cwd, ref) {
  const { code, stdout } = await runGit(cwd, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`]);
  const oid = stdout.toString("utf8").trim().split(`
`).at(-1);
  if (code !== 0 || !oid)
    throw new ServiceError("BAD_REQUEST", `${ref} is not a commit`);
  return oid;
}
async function branchRef(cwd, name) {
  const { stdout } = await runGit(cwd, ["rev-parse", "--verify", "--quiet", "--symbolic-full-name", "--end-of-options", name]);
  const ref = stdout.toString("utf8").trim().split(`
`).at(-1);
  return ref?.startsWith("refs/heads/") || ref?.startsWith("refs/remotes/") ? ref : null;
}
async function* gitRecords(cwd, args, input) {
  const child = start(cwd, args, input, TIMEOUT_MS);
  let stderr = "";
  child.stderr.on("data", (chunk) => stderr += chunk.toString("utf8"));
  const ended = new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", resolve);
  });
  ended.catch(() => {});
  child.stdout.setEncoding("utf8");
  let rest = "";
  let isRead = false;
  try {
    for await (const chunk of child.stdout) {
      const items = `${rest}${chunk}`.split("\x00");
      rest = items.pop() ?? "";
      yield* items;
    }
    isRead = true;
  } finally {
    if (!isRead)
      child.kill();
  }
  const code = await ended;
  if (code === null)
    throw stopped(args, TIMEOUT_MS);
  if (code !== 0)
    throw new ServiceError("GIT_FAILED", `git ${commandOf(args)} failed`, stderr);
}
function nulItems(output) {
  const items = output.toString("utf8").split("\x00");
  items.pop();
  return items;
}
var gitFolder = async (root) => (await git(root, ["rev-parse", "--absolute-git-dir"])).toString("utf8").trim();
function gitCommonFolder(root) {
  const canonical = (path) => {
    try {
      return realpathSync.native(path);
    } catch {
      return resolve(path);
    }
  };
  let gitDir = join(root, ".git");
  try {
    if (statSync(gitDir).isFile()) {
      const path = /^gitdir:\s*(.+)$/m.exec(readFileSync(gitDir, "utf8"))?.[1]?.trim();
      if (!path)
        return canonical(root);
      gitDir = resolve(root, path);
    }
  } catch {
    return canonical(root);
  }
  try {
    const common = readFileSync(join(gitDir, "commondir"), "utf8").trim();
    if (common)
      return canonical(resolve(gitDir, common));
  } catch {}
  return canonical(gitDir);
}
async function isOutside(root, path) {
  const folder = await realpath(dirname(join(root, path))).catch(() => null);
  if (folder === null)
    return false;
  const way = relative(await realpath(root), folder);
  return way.split(sep)[0] === ".." || isAbsolute2(way);
}
async function mergeBase(root, base, head) {
  const { code, stdout, stderr } = await runGit(root, ["merge-base", await commitOf(root, base), await commitOf(root, head)]);
  if (code === 0)
    return stdout.toString("utf8").trim();
  if (code === 1)
    return null;
  throw new ServiceError("GIT_FAILED", `could not find the merge base of ${base} and ${head}`, stderr);
}
function sha1(content) {
  return createHash("sha1").update(content).digest("hex");
}

// src/service/jobs.ts
import { spawn as spawn2 } from "node:child_process";

// src/service/lock.ts
var locked = new Set;
async function withLock(root, run) {
  const key = gitCommonFolder(root);
  if (locked.has(key))
    throw new ServiceError("BUSY", "Git+ is already changing this repository");
  locked.add(key);
  try {
    return await run();
  } finally {
    locked.delete(key);
  }
}

// src/service/jobs.ts
var AUTH_FAILED = /authentication failed|could not read (username|password)|permission denied \(|host key verification failed/i;
var MAX_OUTPUT = 64000;
var isSettledByRerere = (output) => /^Staged '.*' using previous resolution\.$/m.test(output);
var DRAIN_MS = 500;
var jobs = new Map;
function latestJob(root) {
  return jobs.get(gitCommonFolder(root))?.job ?? null;
}
var isJobAtWork = (root) => jobs.get(gitCommonFolder(root))?.isAtWork === true;
var isAnyJobRunning = () => [...jobs.values()].some(({ job }) => job.status === "running");
function startJob(root, { jobId, kind, branch }, prepare) {
  const key = gitCommonFolder(root);
  const known = jobs.get(key)?.job;
  if (known?.id === jobId)
    return Promise.resolve(known);
  return new Promise((resolve, reject) => {
    withLock(root, async () => {
      const work = await prepare();
      const running = { job: { id: jobId, kind, status: "running", ...branch ? { branch } : {} }, isAtWork: true };
      const { job } = running;
      jobs.set(key, running);
      resolve(job);
      try {
        const outcome = await work((args, input, env) => run(root, running, args, input, env));
        if (outcome.error && isCancelled(job)) {
          if (outcome.committed)
            job.committed = outcome.committed;
          if (outcome.newBranch)
            job.newBranch = outcome.newBranch;
          return;
        }
        Object.assign(job, outcome, { status: outcome.error ? "failed" : "done" });
      } catch (error) {
        job.status = "failed";
        const message = error instanceof Error ? error.message : String(error);
        job.error = { code: "GIT_FAILED", message, output: error instanceof ServiceError && error.output || "" };
      } finally {
        running.isAtWork = false;
      }
    }).catch(reject);
  });
}
var isCancelled = (job) => job.status === "cancelled";
function run(root, running, args, input, env) {
  if (isCancelled(running.job))
    return Promise.resolve({ isDone: false, isCut: true, stdout: "", output: "" });
  const { child, result } = spawnGit(root, args, input, env);
  running.child = child;
  return result;
}
function spawnGit(root, args, input, env) {
  const child = spawn2("git", args, {
    cwd: root,
    env: { ...gitEnv(), ...env },
    windowsHide: true,
    detached: process.platform !== "win32"
  });
  const result = new Promise((resolve, reject) => {
    const stdout = [];
    const all = [];
    child.stdout.on("data", (chunk) => {
      stdout.push(chunk);
      all.push(chunk);
    });
    child.stderr.on("data", (chunk) => all.push(chunk));
    child.on("error", reject);
    child.on("exit", () => setTimeout(() => [child.stdout, child.stderr].forEach((pipe) => pipe.destroy()), DRAIN_MS));
    child.on("close", (code) => resolve({
      isDone: code === 0,
      isCut: code === null,
      stdout: Buffer.concat(stdout).toString("utf8"),
      output: Buffer.concat(all).toString("utf8").slice(-MAX_OUTPUT).trim()
    }));
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
  return { child, result };
}
function kill(child) {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null)
    return;
  if (process.platform === "win32")
    spawn2("taskkill", ["/T", "/F", "/PID", String(child.pid)], { windowsHide: true });
  else
    process.kill(-child.pid, "SIGTERM");
}
function cancelJob(root, id) {
  const running = jobs.get(gitCommonFolder(root));
  if (running?.job.id !== id || running.job.status !== "running")
    return;
  running.job.status = "cancelled";
  running.job.isCancelled = true;
  if (running.child)
    kill(running.child);
}
function stopJobs() {
  for (const { child } of jobs.values())
    if (child)
      kill(child);
}

// src/service/auto-fetch.ts
var EVERY_MS = 10 * 60000;
var LIMIT_MS = 10 * 60000;
var WAIT_MS = 90000;
var ARGS = ["fetch", "--no-write-fetch-head", "--no-auto-maintenance", "--no-prune", "--no-tags", "--no-recurse-submodules", "--"];
var lastStarts = new Map;
var paused = new Map;
var waiting = new Map;
var queue = Promise.resolve();
var current;
var autoFetchPause = (root) => paused.get(gitCommonFolder(root));
function resumeAutoFetch(root) {
  paused.delete(gitCommonFolder(root));
}
function startAutoFetch(root, { isResumed = false, limitMs = LIMIT_MS } = {}) {
  const key = gitCommonFolder(root);
  if (isResumed) {
    paused.delete(key);
    lastStarts.delete(key);
  }
  const isDue = Date.now() - (lastStarts.get(key) ?? -EVERY_MS) >= EVERY_MS;
  if (!isDue || paused.has(key) || current?.key === key || isAnyJobRunning())
    return;
  const isQueued = waiting.has(key);
  waiting.set(key, Date.now());
  if (isQueued)
    return;
  queue = queue.then(() => fetchInTurn(root, key, limitMs)).catch((error) => console.error(`failed to fetch ${root} in the background`, error));
}
async function fetchInTurn(root, key, limitMs) {
  const askedAt = waiting.get(key);
  waiting.delete(key);
  if (askedAt === undefined || Date.now() - askedAt > WAIT_MS || isAnyJobRunning())
    return;
  lastStarts.set(key, Date.now());
  const stop = new AbortController;
  current = { key, root, stop, ended: fetchRemotes(root, key, stop.signal, limitMs) };
  try {
    await current.ended;
  } finally {
    current = undefined;
  }
}
async function fetchRemotes(root, key, signal, limitMs) {
  const [remotes, skipped] = await Promise.all([git(root, ["remote"]), remotesToSkip(root)]);
  for (const remote of remotes.toString("utf8").split(`
`).filter(Boolean)) {
    if (skipped.has(remote))
      continue;
    if (signal.aborted)
      return;
    const { child, result } = spawnGit(root, [...ARGS, remote], undefined, { GIT_ASKPASS: "" });
    signal.addEventListener("abort", () => kill(child));
    const limit = setTimeout(() => {
      paused.set(key, "too-long");
      kill(child);
    }, limitMs);
    const { isDone, output } = await result.finally(() => clearTimeout(limit));
    if (!isDone && AUTH_FAILED.test(output))
      paused.set(key, "sign-in");
  }
}
async function remotesToSkip(root) {
  const [flags, refspecs] = await Promise.all([
    runGit(root, ["config", "-z", "--type=bool", "--get-regexp", "^remote\\..*\\.skip(fetchall|defaultupdate)$"]),
    runGit(root, ["config", "-z", "--get-regexp", "^remote\\..*\\.fetch$"])
  ]);
  const remotesWhere = (stdout, isMatch) => nulItems(stdout).flatMap((item) => {
    const split = item.indexOf(`
`);
    const key = item.slice(0, split);
    return isMatch(item.slice(split + 1)) ? [key.slice("remote.".length, key.lastIndexOf("."))] : [];
  });
  return new Set([
    ...remotesWhere(flags.stdout, (value) => value === "true"),
    ...remotesWhere(refspecs.stdout, (refspec) => {
      const [, target] = refspec.split(":");
      return !!target && !target.startsWith("refs/remotes/");
    })
  ]);
}
async function stopAutoFetch() {
  waiting.clear();
  if (!current)
    return;
  const { key, stop, ended } = current;
  lastStarts.delete(key);
  stop.abort();
  await ended.catch(() => {});
}

// src/service/blame.ts
import { lstat as lstat7 } from "node:fs/promises";
import { join as join11 } from "node:path";

// src/service/diff.ts
import { lstat as lstat6, readFile as readFile7, readlink } from "node:fs/promises";
import { extname, join as join10 } from "node:path";

// src/service/state.ts
import { createHash as createHash3 } from "node:crypto";
import { lstat as lstat5, readdir, readFile as readFile6, realpath as realpath2, stat as stat2 } from "node:fs/promises";
import { join as join9, resolve as resolve2 } from "node:path";

// src/service/cleanup.ts
import { randomUUID as randomUUID2 } from "node:crypto";
import { existsSync as existsSync3 } from "node:fs";
import { mkdir as mkdir2, readFile as readFile4, rm as rm3, stat, writeFile as writeFile3 } from "node:fs/promises";
import { join as join7 } from "node:path";

// src/service/history.ts
var PAGE = 100;
var FILES_PAGE = 200;
var MAX_AUTHORS = 200;
var MAX_TIPS = 1000;
var LOG = ["log", "-z", "--decorate=full", "--no-show-signature", "--encoding=UTF-8"];
var lines = (output) => output.toString("utf8").split(`
`).filter(Boolean);
async function readTips(root, scope) {
  if (scope !== "all") {
    if (scope === "since")
      return { tips: [], isCapped: false };
    const ref = scope === "head" ? "HEAD" : scope.ref;
    const { code } = await runGit(root, ["rev-parse", "--verify", "--quiet", "HEAD"]);
    return { tips: scope === "head" && code !== 0 ? [] : [await commitOf(root, ref)], isCapped: false };
  }
  const branches = await git(root, ["for-each-ref", "--sort=-committerdate", "--format=%(objectname)", "refs/heads", "refs/remotes"]);
  const { code, stdout } = await runGit(root, ["rev-parse", "--verify", "--quiet", "HEAD"]);
  const tips = [...new Set([...code === 0 ? lines(stdout) : [], ...lines(branches)])];
  return { tips: tips.slice(0, MAX_TIPS), isCapped: tips.length > MAX_TIPS };
}
async function hasFile(root, rev, path) {
  const entry = (await git(root, ["ls-tree", "-z", rev, "--", path])).toString("utf8");
  return entry !== "" && entry.split(" ")[1] !== "tree";
}
async function renamedSince(root, from, to, path) {
  const args = ["log", "-z", "--reverse", "--topo-order", "--no-show-signature", "-M", "--diff-filter=RD", "--name-status", "--format=", `${from}..${to}`];
  let name = path;
  let code = "";
  let old;
  let isDeleted = false;
  for await (const item of gitRecords(root, args, "")) {
    if (!code)
      code = item.trimStart().charAt(0);
    else if (code === "R" && old === undefined)
      old = item;
    else {
      if (code === "D")
        isDeleted ||= item === name;
      else if (!isDeleted && old === name)
        name = item;
      code = "";
      old = undefined;
    }
  }
  return name;
}
async function stagedFrom(root, path) {
  const output = await git(root, ["diff", "--cached", "-M", "--diff-filter=R", "--name-status", "-z", "HEAD"]);
  const items = output.toString("utf8").split("\x00");
  for (let index = 0;index + 2 < items.length; index += 3)
    if (items[index + 2] === path)
      return items[index + 1];
}
async function readFileStart(root, { path, origPath, from }) {
  const { code, stdout } = await runGit(root, ["rev-parse", "--verify", "--quiet", "HEAD"]);
  if (code !== 0)
    return { tip: null, path };
  const head = stdout.toString("utf8").trim();
  const start = from ?? head;
  const renamedFrom = async () => start === head ? await stagedFrom(root, path) : undefined;
  const name = await hasFile(root, start, path) ? path : await renamedFrom() ?? origPath ?? path;
  if (start !== head) {
    const isBehind = (await runGit(root, ["merge-base", "--is-ancestor", start, head])).code === 0;
    if (isBehind)
      return { tip: head, path: await renamedSince(root, start, head, name) };
    if (!await hasFile(root, head, name))
      return { tip: start, path: name };
  }
  return { tip: head, path: name };
}
async function readLog(root, request) {
  const start = request.file && !request.tips ? await readFileStart(root, request.file) : undefined;
  const path = start?.path ?? request.file?.path;
  const isSince = request.scope === "since" && path === undefined;
  let tips;
  let isCapped = false;
  let base;
  let from;
  let branchTotal;
  if (request.tips) {
    tips = request.tips;
    if (isSince && tips.length > 0) {
      if (!request.from)
        throw new ServiceError("BAD_REQUEST", "the since scope needs the merge base of the earlier page");
      from = request.from;
    }
  } else if (start) {
    tips = start.tip ? [start.tip] : [];
  } else if (isSince) {
    const { code } = await runGit(root, ["rev-parse", "--verify", "--quiet", "HEAD"]);
    if (code !== 0)
      return { tips: [], commits: [], total: 0, isDone: true, isShallow: false, isCapped: false };
    const status = await readStatus(root);
    const head = status.oid ?? await commitOf(root, "HEAD");
    const baseRef = request.base ?? await defaultBase(root, status.branch);
    if (!baseRef) {
      return { tips: [], commits: [], total: 0, isDone: true, isShallow: false, isCapped: false, base: null, from: null };
    }
    const common = await mergeBase(root, baseRef, head);
    if (common === null) {
      return { tips: [], commits: [], total: 0, isDone: true, isShallow: false, isCapped: false, base: baseRef, from: null };
    }
    base = baseRef;
    from = common;
    tips = [head];
    branchTotal = Number((await git(root, ["rev-list", "--count", `${common}..${head}`])).toString("utf8"));
  } else {
    const read = await readTips(root, request.scope);
    tips = read.tips;
    isCapped = read.isCapped;
  }
  const named = path === undefined ? {} : { path };
  if (tips.length === 0)
    return { tips, commits: [], total: 0, isDone: true, isShallow: false, isCapped, ...named };
  const isFiltered = Boolean(path !== undefined || request.query?.trim() || request.author || request.since);
  const excluded = from ?? undefined;
  const [{ commits, isDone }, unpushed, total, shallow] = await Promise.all([
    readPage(root, tips, request, path, excluded),
    readUnpushed(root, tips),
    request.tips || isFiltered ? undefined : git(root, ["rev-list", "--count", ...excluded ? ["--not", excluded] : [], "--stdin"], tips.join(`
`)),
    git(root, ["rev-parse", "--is-shallow-repository"])
  ]);
  return {
    tips,
    commits: commits.map((commit) => ({ ...commit, isPushed: unpushed !== "all" && !unpushed.has(commit.oid) })),
    total: total && Number(total.toString("utf8")),
    isDone,
    isShallow: shallow.toString("utf8").trim() === "true",
    isCapped,
    ...named,
    ...base !== undefined ? { base } : {},
    ...from !== undefined ? { from } : {},
    ...branchTotal !== undefined ? { branchTotal } : {}
  };
}
async function* logRecords(root, args, tips, path) {
  if (path === undefined) {
    for await (const record of gitRecords(root, args, tips.join(`
`)))
      yield { record };
    return;
  }
  const followed = [...args, "--follow", "--name-status", "-M", "--root", "--", path];
  let commit;
  let code = "";
  let names = [];
  for await (const item of gitRecords(root, followed, tips.join(`
`))) {
    if (!code) {
      if (item.startsWith("\x01")) {
        if (commit?.file)
          yield commit;
        commit = { record: item.slice(1) };
      } else
        code = item.trimStart().charAt(0);
      continue;
    }
    names.push(item);
    if (names.length < (code === "R" || code === "C" ? 2 : 1))
      continue;
    const [first = "", second] = names;
    const name = second ?? first;
    if (commit && !name.startsWith(`${path}/`)) {
      commit.file = {
        path: name,
        ...code === "R" ? { origPath: first } : {},
        status: code === "M" || code === "D" || code === "R" || code === "T" ? code : "A",
        additions: null,
        deletions: null
      };
    }
    code = "";
    names = [];
  }
  if (commit?.file)
    yield commit;
}
async function readPage(root, tips, { query, author, since, skip }, path, from) {
  const wanted = query?.trim().toLowerCase() ?? "";
  const commits = [];
  let skipped = 0;
  const format = `--format=${path === undefined ? "" : "%x01"}%H%n%P%n%aN%n%ct%n%D%n%s%n%B`;
  const args = [...LOG, ...from ? ["--not", from] : [], "--stdin", "--date-order", ...since ? [`--since=${since}`] : [], format];
  for await (const { record, file } of logRecords(root, args, tips, path)) {
    const [oid = "", parents = "", name = "", time = "", refs = "", subject = "", ...message] = record.split(`
`);
    if (author && name !== author)
      continue;
    if (wanted && !oid.startsWith(wanted) && !name.toLowerCase().includes(wanted) && !message.join(`
`).toLowerCase().includes(wanted))
      continue;
    if (skipped < skip) {
      skipped += 1;
      continue;
    }
    if (commits.length === PAGE)
      return { commits, isDone: false };
    commits.push({ oid, parents: parents.split(" ").filter(Boolean), author: name, time: Number(time), refs: parseRefs(refs), subject, ...file ? { file } : {} });
  }
  return { commits, isDone: true };
}
async function readUnpushed(root, tips) {
  if ((await git(root, ["for-each-ref", "--count=1", "refs/remotes"])).length === 0)
    return "all";
  return new Set(lines(await git(root, ["rev-list", "--stdin", "--not", "--remotes"], tips.join(`
`))));
}
function parseRefs(text) {
  return text.split(", ").flatMap((entry) => {
    if (entry === "HEAD")
      return [{ kind: "head", name: "HEAD" }];
    const [, prefix, kind, name = ""] = /^(HEAD -> |tag: )?refs\/(heads|remotes|tags)\/(.+)$/.exec(entry) ?? [];
    if (kind === "heads")
      return [{ kind: prefix ? "head" : "branch", name }];
    if (kind === "tags")
      return [{ kind: "tag", name }];
    return kind === "remotes" && !name.endsWith("/HEAD") ? [{ kind: "remote", name }] : [];
  });
}
async function readAuthors(root, { tips }) {
  const counts = new Map;
  for await (const name of gitRecords(root, [...LOG, "--stdin", "--format=%aN"], tips.join(`
`))) {
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts].sort(([, a], [, b]) => b - a).slice(0, MAX_AUTHORS).map(([name]) => name);
}
async function readParents(root, oid) {
  const output = await git(root, ["log", "-1", "--no-show-signature", "--format=%P", oid]);
  return output.toString("utf8").trim().split(" ").filter(Boolean);
}
async function sidesOf(root, oid, parents, wanted) {
  if (wanted && !parents.includes(wanted))
    throw new ServiceError("BAD_REQUEST", `${wanted} is not a parent of ${oid}`);
  return [wanted ?? parents[0] ?? await emptyTree(root), oid];
}
async function readCommit(root, { oid, parent, filter, skip }) {
  const output = await git(root, [...LOG, "-1", "--format=%P%n%aN%n%aE%n%at%n%B", oid]);
  const [parentOids = "", author = "", email = "", time = "", ...message] = output.toString("utf8").replace(/\0$/, "").split(`
`);
  const parents = parentOids.split(" ").filter(Boolean);
  const files = await readChangedFiles(root, await sidesOf(root, oid, parents, parent));
  const wanted = filter?.trim().toLowerCase() ?? "";
  const matches = files.filter(({ path, origPath }) => `${path}
${origPath ?? ""}`.toLowerCase().includes(wanted));
  const sum = (count) => files.reduce((total, file) => total + (count(file) ?? 0), 0);
  return {
    message: message.join(`
`).trim(),
    author,
    email,
    time: Number(time),
    parents,
    files: matches.slice(skip, skip + FILES_PAGE),
    matching: matches.length,
    total: files.length,
    additions: sum(({ additions }) => additions),
    deletions: sum(({ deletions }) => deletions)
  };
}
async function readCommitDiff(root, request) {
  return diffCommits(root, await sidesOf(root, request.oid, await readParents(root, request.oid), request.parent), request);
}

// src/service/reset.ts
import { lstat as lstat3 } from "node:fs/promises";
import { join as join6 } from "node:path";

// src/service/commit.ts
var MAX_FILE_DIFF = 60000;
var MAX_DIFFS = 2000000;
async function headOid(root) {
  const { code, stdout } = await runGit(root, ["rev-parse", "--verify", "--quiet", "HEAD"]);
  return code === 0 ? stdout.toString("utf8").trim() : null;
}
function startCommit(root, request) {
  const { jobId, message, amend, noVerify, expectedHead } = request;
  return startJob(root, { jobId, kind: "commit" }, async () => {
    const before = await headOid(root);
    if (amend && before !== expectedHead)
      throw new ServiceError("STALE", "the last commit changed since you chose to amend it");
    return async (run) => {
      const args = ["commit", "-F", "-", ...amend ? ["--amend"] : [], ...noVerify ? ["--no-verify"] : []];
      const { isDone, output } = await run(args, message);
      const after = await headOid(root);
      if (after !== null && (isDone || after !== before))
        return { committed: after };
      return { error: { code: "GIT_FAILED", message: "nothing was committed", output } };
    };
  });
}
async function readHead(root) {
  const oid = await headOid(root);
  if (oid === null)
    return null;
  const [message, remoteBranches] = await Promise.all([
    git(root, ["log", "-1", "--no-show-signature", "--format=%B", oid]),
    git(root, ["branch", "-r", "--contains", oid])
  ]);
  return { oid, message: message.toString("utf8").trim(), isPushed: remoteBranches.length > 0 };
}
async function readPrompt(root) {
  const patch = await git(root, [
    "-c",
    "core.quotePath=false",
    "diff",
    "--cached",
    "-M",
    "--no-ext-diff",
    "--no-textconv",
    "--no-color",
    "--src-prefix=a/",
    "--dst-prefix=b/"
  ]);
  let room = MAX_DIFFS;
  const files = patch.toString("utf8").split(/^(?=diff --git )/m).filter(Boolean).map((whole) => {
    const name = whole.slice(0, whole.indexOf(`
`)).split(" b/").at(-1) ?? "";
    const diff = whole.slice(0, Math.min(MAX_FILE_DIFF, room));
    room -= diff.length;
    return { name, size: whole.length, diff };
  });
  return { files };
}

// src/service/operations.ts
import { existsSync as existsSync2 } from "node:fs";
import { readFile as readFile3 } from "node:fs/promises";
import { join as join5 } from "node:path";

// src/service/stash.ts
import { existsSync } from "node:fs";
import { join as join4 } from "node:path";

// src/service/changes.ts
import { randomUUID } from "node:crypto";
import { appendFile, lstat as lstat2, readFile as readFile2, rm as rm2, writeFile as writeFile2 } from "node:fs/promises";
import { join as join3 } from "node:path";

// src/service/undo.ts
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join as join2 } from "node:path";
var MAX_COPIED = 32000;
var undoRecord = object({
  id: string2(),
  viewId: string2(),
  path: string2(),
  before: string2(),
  after: string2(),
  removed: string2()
});
function dataFolder(name = "undo") {
  const folder = process.env.OPENCHAMBER_SERVICE_DATA_DIR;
  if (!folder)
    throw new Error("OPENCHAMBER_SERVICE_DATA_DIR must be set");
  return join2(folder, name);
}
var recordFile = (root) => join2(dataFolder(), `${sha1(Buffer.from(root))}.json`);
async function readUndo(root) {
  const content = await readFile(recordFile(root), "utf8").catch(() => null);
  return content === null ? null : undoRecord.parse(JSON.parse(content));
}
async function saveUndo(root, record) {
  await mkdir(dataFolder(), { recursive: true });
  await writeFile(recordFile(root), JSON.stringify(record), { mode: 384 });
}
function clearUndo(root) {
  return rm(recordFile(root), { force: true });
}
async function undoDiscard(root, { id }) {
  const record = await readUndo(root);
  if (record?.id !== id)
    throw new ServiceError("STALE", "this discard can no longer be undone");
  const file = join2(root, record.path);
  const isPlain = (await lstat(file).catch(() => null))?.isFile() && !await isOutside(root, record.path);
  const current = isPlain ? await readFile(file) : null;
  const merged = current && await merge2(current, record);
  if (!merged) {
    throw new ServiceError("UNDO_CONFLICT", `${record.path} changed, so the block cannot be put back`, await copyText(record));
  }
  await writeFile(file, merged);
  await clearUndo(root);
}
async function merge2(current, { before, after }) {
  const folder = await mkdtemp(join2(dataFolder(), "merge-"));
  try {
    await writeFile(join2(folder, "current"), current);
    await writeFile(join2(folder, "after"), Buffer.from(after, "base64"));
    await writeFile(join2(folder, "before"), Buffer.from(before, "base64"));
    const { code, stdout } = await runGit(folder, ["merge-file", "-p", "current", "after", "before"]);
    return code === 0 ? stdout : null;
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
async function copyText({ id, removed }) {
  if (removed.length <= MAX_COPIED)
    return removed;
  const file = join2(dataFolder(), `removed-${sha1(Buffer.from(id))}.txt`);
  await writeFile(file, removed, { mode: 384 });
  return file;
}

// src/service/changes.ts
var nulList = (paths) => paths.map((path) => `${path}\x00`).join("");
var FROM_INPUT = ["--pathspec-from-file=-", "--pathspec-file-nul"];
function refuseConflicted(status, paths) {
  const conflicted = status.conflicted.find(({ path }) => paths.includes(path));
  if (conflicted)
    throw new ServiceError("CONFLICTED", `${conflicted.path} is in conflict. Resolve it first`);
}
function refuseNested(status, paths) {
  const nested = status.unstaged.find(({ kind, path }) => kind === "nested" && paths.includes(path));
  if (nested)
    throw new ServiceError("UNSUPPORTED", `${nested.path} is its own repository`);
}
async function stagePaths(root, { paths }) {
  const status = await readStatus(root);
  refuseConflicted(status, paths);
  refuseNested(status, paths);
  await gitToEnd(root, ["update-index", "--add", "--remove", "--replace", "-z", "--stdin"], nulList(paths));
}
async function unstagePaths(root, { paths }) {
  const status = await readStatus(root);
  refuseConflicted(status, paths);
  const command = status.oid === null ? ["rm", "--cached", "-f", "-q"] : ["restore", "--staged"];
  await gitToEnd(root, [...command, ...FROM_INPUT], nulList(paths));
}
async function discardPaths(root, { paths }) {
  const status = await readStatus(root);
  refuseConflicted(status, paths);
  refuseNested(status, paths);
  const chosen = new Set(paths);
  const entries = status.unstaged.filter(({ path }) => chosen.has(path));
  const submodule = entries.find(({ kind }) => kind === "submodule");
  if (submodule)
    throw new ServiceError("UNSUPPORTED", `${submodule.path} is a submodule. Discard its changes inside it`);
  const intended = entries.filter((entry) => entry.status === "A" || entry.status === "R").map(({ path }) => path);
  const created = [...intended, ...entries.filter((entry) => entry.status === "?").map(({ path }) => path)];
  const tracked = entries.flatMap(({ path, origPath, status: code }) => {
    if (code === "R" && origPath)
      return [origPath];
    return code === "A" || code === "?" ? [] : [path];
  });
  const removed = new Set(created);
  for (const path of tracked)
    await refuseReplaced(root, path, removed);
  await clearUndo(root);
  for (const path of created)
    await rm2(join3(root, path), { force: true });
  if (intended.length > 0)
    await git(root, ["rm", "--cached", "-f", "-q", ...FROM_INPUT], nulList(intended));
  if (tracked.length > 0)
    await gitToEnd(root, ["restore", "--worktree", ...FROM_INPUT], nulList(tracked));
}
async function refuseReplaced(root, path, removed) {
  const names = path.split("/");
  for (let depth = 1;depth <= names.length; depth += 1) {
    const part = names.slice(0, depth).join("/");
    const info = await lstat2(join3(root, part)).catch(() => null);
    if (!info)
      return;
    const isInTheWay = depth === names.length ? info.isDirectory() : !info.isDirectory();
    if (isInTheWay && !removed.has(part)) {
      throw new ServiceError("UNSUPPORTED", `${part} is in the way of restoring ${path}. Move it first`);
    }
  }
}
async function ignorePath(root, { path }) {
  if (/[\r\n]/.test(path))
    throw new ServiceError("UNSUPPORTED", "a file name with a line break cannot be ignored");
  const file = join3(root, ".gitignore");
  const info = await lstat2(file).catch(() => null);
  if (info && !info.isFile())
    throw new ServiceError("UNSUPPORTED", `${file} is not a plain file`);
  const content = info ? await readFile2(file, "utf8") : "";
  const pattern = path.replace(/[\\*?[]/g, "\\$&").replace(/ +$/, (spaces) => "\\ ".repeat(spaces.length));
  await appendFile(file, `${content === "" || content.endsWith(`
`) ? "" : `
`}/${pattern}
`);
}
function splitLines(content) {
  const lines = [];
  for (let start = 0;start < content.length; ) {
    const end = content.indexOf(10, start);
    const next = end < 0 ? content.length : end + 1;
    lines.push(content.subarray(start, next));
    start = next;
  }
  return lines;
}
var rangeOf = (start, count) => ({ start: count === 0 ? start : start - 1, count });
var take = (lines, { start, count }) => lines.slice(start, start + count);
var splice = (lines, { start, count }, replacement) => joinLines([...lines.slice(0, start), ...replacement, ...lines.slice(start + count)]);
function joinLines(lines) {
  return Buffer.concat(lines.map((line, index) => {
    if (index === lines.length - 1 || line.at(-1) === 10)
      return line;
    const near = [lines[index - 1], lines[index + 1]].find((other) => other?.at(-1) === 10);
    return Buffer.concat([line, Buffer.from(near?.at(-2) === 13 ? `\r
` : `
`)]);
  }));
}
function blockResult({ action, block, lines }, old, added) {
  const chosen = lines && { old: new Set(lines.old), new: new Set(lines.new) };
  const isStage = action === "stage";
  const result = [];
  let after = [];
  for (let index = 0;index < Math.max(old.length, added.length); index += 1) {
    const kept = (chosen?.old.has(block.oldStart + index) ?? true) !== isStage ? old[index] : undefined;
    const come = (chosen?.new.has(block.newStart + index) ?? true) === isStage ? added[index] : undefined;
    if (kept) {
      result.push(kept);
      if (come)
        after.push(come);
    } else if (come) {
      result.push(...after, come);
      after = [];
    }
  }
  return [...result, ...after];
}
function requireLinesOfBlock({ block, lines }) {
  if (!lines)
    return;
  const isInside = (numbers, start, count) => new Set(numbers).size === numbers.length && numbers.every((number) => number >= start && number < start + count);
  if (lines.old.length + lines.new.length > 0 && isInside(lines.old, block.oldStart, block.oldCount) && isInside(lines.new, block.newStart, block.newCount)) {
    return;
  }
  throw new ServiceError("BAD_REQUEST", "the chosen lines are not lines of the block");
}
var isStale = (path) => new ServiceError("STALE", `${path} changed since its diff was loaded`);
async function applyBlock(root, request) {
  const { path, group, action, version, block } = request;
  if (action === "unstage" !== (group === "staged"))
    throw new ServiceError("BAD_REQUEST", `cannot ${action} a ${group} block`);
  requireLinesOfBlock(request);
  const index = await readIndexEntry(root, path);
  if (!index)
    throw isStale(path);
  if (!index.mode.startsWith("100"))
    throw new ServiceError("UNSUPPORTED", `${path} is not a plain file`);
  if (index.oid !== (group === "staged" ? version.new : version.old))
    throw isStale(path);
  if (group === "staged" && (await git(root, ["rev-parse", "--verify", `HEAD:${path}`])).toString("utf8").trim() !== version.old) {
    throw isStale(path);
  }
  if (!await hasBlock(root, request))
    throw isStale(path);
  const oldLines = splitLines(await readBlob(root, version.old));
  const oldRange = rangeOf(block.oldStart, block.oldCount);
  const newRange = rangeOf(block.newStart, block.newCount);
  if (group === "staged") {
    const newLines = splitLines(await readBlob(root, version.new));
    const result = blockResult(request, take(oldLines, oldRange), take(newLines, newRange));
    await writeIndex(root, path, index, splice(newLines, newRange, result));
    return;
  }
  const file = join3(root, path);
  const content = await readCurrent(file, request);
  const cleaned = await readBlob(root, await hash(root, content, ["--path", path]));
  if (action === "stage") {
    const result = blockResult(request, take(oldLines, oldRange), take(splitLines(cleaned), newRange));
    await writeIndex(root, path, index, splice(oldLines, oldRange, result));
    return;
  }
  const lines = splitLines(content);
  const restored = await git(root, ["cat-file", "--filters", `--path=${path}`, version.old]);
  const restoredLines = splitLines(restored);
  if (lines.length !== splitLines(cleaned).length || restoredLines.length !== oldLines.length) {
    throw new ServiceError("UNSUPPORTED", `a Git filter rewrites ${path}`);
  }
  const isConverted = !cleaned.equals(content) || !restored.equals(Buffer.concat(oldLines));
  if (request.lines && content.includes(0))
    throw new ServiceError("UNSUPPORTED", `lines of ${path} cannot be taken apart`);
  const back = take(restoredLines, oldRange);
  const added = take(lines, newRange);
  const result = blockResult(request, isConverted ? withEndingOf(lines, newRange, back) : back, added);
  const after = splice(lines, newRange, result);
  await readCurrent(file, request);
  await saveUndo(root, {
    id: randomUUID(),
    viewId: request.viewId,
    path,
    before: content.toString("base64"),
    after: after.toString("base64"),
    removed: Buffer.concat(added.filter((line) => !result.includes(line))).toString("utf8")
  });
  await writeFile2(file, after);
}
async function readCurrent(file, { path, version }) {
  if ((await lstat2(file).catch(() => null))?.isSymbolicLink())
    throw new ServiceError("UNSUPPORTED", `${path} is not a plain file`);
  const content = await readWorktreeFile(file).catch(() => null);
  if (!content || sha1(content) !== version.new)
    throw isStale(path);
  return content;
}
async function readIndexEntry(root, path) {
  for (const item of nulItems(await git(root, ["ls-files", "-s", "-z", "--", path]))) {
    const tab = item.indexOf("\t");
    const [mode = "", oid = "", stage] = item.slice(0, tab).split(" ");
    if (item.slice(tab + 1) !== path)
      continue;
    if (stage !== "0")
      throw new ServiceError("CONFLICTED", `${path} is in conflict. Resolve it first`);
    return { mode, oid };
  }
  return null;
}
async function hasBlock(root, { path, group, block }) {
  const patch = await git(root, [
    "diff",
    ...group === "staged" ? ["--cached"] : [],
    "-U0",
    "--inter-hunk-context=0",
    "--no-ext-diff",
    "--no-textconv",
    "--no-color",
    "--",
    path
  ]);
  return [...patch.toString("latin1").matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)].some(([, oldStart, oldCount = "1", newStart, newCount = "1"]) => Number(oldStart) === block.oldStart && Number(oldCount) === block.oldCount && Number(newStart) === block.newStart && Number(newCount) === block.newCount);
}
var readBlob = (root, oid) => git(root, ["cat-file", "blob", oid]);
async function hash(root, content, options) {
  return (await git(root, ["hash-object", "-w", "--stdin", ...options], content)).toString("utf8").trim();
}
async function writeIndex(root, path, read, content) {
  const oid = await hash(root, content, ["--no-filters"]);
  if ((await readIndexEntry(root, path))?.oid !== read.oid)
    throw isStale(path);
  await git(root, ["update-index", "--cacheinfo", `${read.mode},${oid},${path}`]);
}
function withEndingOf(lines, { start, count }, restored) {
  const neighbour = lines[start - 1] ?? lines[start + count];
  if (!neighbour || neighbour.at(-1) !== 10)
    return restored;
  const ending = Buffer.from(neighbour.at(-2) === 13 ? `\r
` : `
`);
  return restored.map((line) => {
    if (line.at(-1) !== 10)
      return line;
    return Buffer.concat([line.subarray(0, line.at(-2) === 13 ? -2 : -1), ending]);
  });
}

// src/service/stash.ts
async function readStashes(root) {
  const items = nulItems(await git(root, ["stash", "list", "-z", "--format=%H%n%ct%n%gs"]));
  return items.map((item) => {
    const [oid = "", time = "", ...message] = item.split(`
`);
    return { oid, time: Number(time), message: message.join(`
`) };
  });
}
async function requireStash(root, oid) {
  const index = (await readStashes(root)).findIndex((stash) => stash.oid === oid);
  if (index < 0)
    throw new ServiceError("STALE", "this stash is no longer in the list");
  return `stash@{${index}}`;
}
async function stashedBy(root, args) {
  const before = new Set((await readStashes(root)).map(({ oid }) => oid));
  await gitToEnd(root, ["-c", "submodule.recurse=false", ...args]);
  return (await readStashes(root)).find(({ oid }) => !before.has(oid))?.oid ?? null;
}
async function bringBack(root, oid, beforeDrop) {
  if (!(await readStashes(root)).some((stash) => stash.oid === oid))
    return "all";
  const paths = ["diff", "--name-only", "--no-renames", "--no-ext-diff", "-z", "--diff-filter=d"];
  const written = [...nulItems(await git(root, [...paths, `${oid}^1`, oid])), ...nulItems(await git(root, [...paths, `${oid}^1`, `${oid}^2`]))];
  if ((await untrackedAt(root, written)).length > 0)
    return "none";
  const { back } = await applyStash(root, oid);
  if (back === "all") {
    await beforeDrop?.();
    await git(root, ["stash", "drop", "-q", await requireStash(root, oid)]);
  }
  return back;
}
async function applyStash(root, stash) {
  const apply = async (...index) => {
    const settings = ["-c", "submodule.recurse=false", "-c", "apply.whitespace=nowarn"];
    const { code, stdout, stderr } = await runGit(root, [...settings, "stash", "apply", "-q", ...index, stash], undefined, 0);
    return { isDone: code === 0, output: stderr || stdout.toString("utf8") };
  };
  const isSame = async (...sides) => (await runGit(root, ["diff", "--quiet", "--no-ext-diff", "--ignore-submodules=none", ...sides, "--"])).code === 0;
  const isIndexClean = await isSame("--cached", "--ita-visible-in-index", "HEAD");
  if (isIndexClean) {
    const whole = await apply("--index");
    if (whole.isDone)
      return { back: "all", output: whole.output };
    if (!whole.output.includes("conflicts in index"))
      return { back: "none", output: whole.output };
  }
  const files = await apply();
  if (!files.isDone)
    return { back: "none", output: files.output };
  const isAll = !isIndexClean && await isSame(`${stash}^1`, `${stash}^2`);
  return { back: isAll ? "all" : "files", output: files.output };
}
var isUnstartedRebase = (folder) => !existsSync(join4(folder, "rebase-apply/applying")) && ["rebase-merge", "rebase-apply"].some((name) => existsSync(join4(folder, name)) && !existsSync(join4(folder, name, "head-name")));
async function quitUnstartedRebase(root) {
  const stashed = await stashedBy(root, ["rebase", "--quit"]);
  if (stashed)
    await bringBack(root, stashed);
}
async function sides(root, oid, isUntracked) {
  if (!isUntracked)
    return [`${oid}^1`, oid];
  const { code } = await runGit(root, ["rev-parse", "--verify", "--quiet", `${oid}^3`]);
  return code === 0 ? [await emptyTree(root), `${oid}^3`] : null;
}
async function readStashFiles(root, oid) {
  await requireStash(root, oid);
  const files = [];
  for (const isUntracked of [false, true]) {
    const pair = await sides(root, oid, isUntracked);
    if (!pair)
      continue;
    files.push(...(await readChangedFiles(root, pair)).map((file) => ({ ...file, isUntracked })));
  }
  return files;
}
async function readStashDiff(root, request) {
  await requireStash(root, request.oid);
  const pair = await sides(root, request.oid, request.isUntracked);
  if (!pair)
    throw new ServiceError("STALE", "this stash has no untracked files");
  return diffCommits(root, pair, request);
}
async function changeStash(root, request) {
  if (request.action === "push") {
    await refuseDuringOperation(root);
    const { message, includeUntracked, paths } = request;
    const before = (await readStashes(root)).length;
    await gitToEnd(root, ["stash", "push", ...includeUntracked ? ["--include-untracked"] : [], ...message?.trim() ? ["-m", message.trim()] : [], ...paths ? FROM_INPUT : []], paths && nulList(paths.map((path) => `:(literal)${path}`)));
    if ((await readStashes(root)).length === before)
      throw new ServiceError("GIT_FAILED", "there was nothing to stash");
    return;
  }
  const stash = await requireStash(root, request.oid);
  if (request.action === "drop") {
    await git(root, ["stash", "drop", "-q", stash]);
    return;
  }
  await refuseDuringOperation(root);
  const { back, output } = await applyStash(root, stash);
  if (back === "none") {
    if ((await readStatus(root)).conflicted.length > 0) {
      throw new ServiceError("CONFLICTED", "the stash was applied with conflicts, and stays in the list");
    }
    throw new ServiceError("GIT_FAILED", "git stash failed", output);
  }
  if (back === "files")
    throw new ServiceError("UNSTAGED", "the files are back, but what was staged could not be restored. The stash stays in the list");
  if (request.action === "pop")
    await git(root, ["stash", "drop", "-q", await requireStash(root, request.oid)]);
}

// src/service/operations.ts
var totals = new Map;
async function readOperation(root, status) {
  const found = await findOperation(root, status);
  if (!found) {
    totals.delete(root);
    return null;
  }
  const id = `${found.kind}:${found.stopped?.oid ?? ""}:${status.oid}`;
  const known = totals.get(root);
  const total = Math.max(known?.id === id ? known.total : 0, status.conflicted.length);
  totals.set(root, { id, total });
  return { id, total, ...found };
}
async function findOperation(root, status) {
  const folder = await gitFolder(root);
  const has = (name) => existsSync2(join5(folder, name));
  const read = (name) => readText(folder, name);
  const isEmpty = status.staged.length === 0 && status.conflicted.length === 0;
  const here = status.branch ?? short(status.oid ?? "");
  if (has("rebase-apply/applying")) {
    return { kind: "am", canAbort: true, canSkip: true, canContinue: false, current: here, incoming: "the patch", message: null };
  }
  if (has("rebase-merge") || has("rebase-apply"))
    return readRebase(root, folder, isEmpty, here);
  if (has("MERGE_HEAD")) {
    const message = withoutConflicts(await read("MERGE_MSG"));
    const oid = (await read("MERGE_HEAD")).split(`
`)[0] ?? "";
    const name = /^Merge (?:remote-tracking )?(?:branch|tag|commit) '([^']+)'/.exec(message)?.[1];
    return {
      kind: "merge",
      canAbort: true,
      canSkip: false,
      canContinue: true,
      current: here,
      incoming: name ? shortRef(name) : await nameOf(root, oid),
      stopped: await commitLine(root, oid),
      message
    };
  }
  for (const [kind, name] of [["cherry-pick", "CHERRY_PICK_HEAD"], ["revert", "REVERT_HEAD"]]) {
    if (!has(name))
      continue;
    const stopped = await commitLine(root, await read(name));
    return {
      kind,
      canAbort: true,
      canSkip: isEmpty,
      canContinue: !isEmpty,
      current: here,
      incoming: kind === "revert" ? `before ${short(stopped.oid)}` : short(stopped.oid),
      stopped,
      message: withoutConflicts(await read("MERGE_MSG"))
    };
  }
  const next = await read("sequencer/todo");
  if (next) {
    const kind = next.startsWith("revert") ? "revert" : "cherry-pick";
    return { kind, canAbort: true, canSkip: false, canContinue: true, current: here, incoming: "the next commit", message: null };
  }
  if (status.conflicted.length === 0)
    return null;
  return { kind: "stash", canAbort: false, canSkip: false, canContinue: false, current: here, incoming: "the stash", message: null };
}
async function readRebase(root, folder, isEmpty, here) {
  if (isUnstartedRebase(folder)) {
    return { kind: "rebase", isUnstarted: true, canAbort: true, canSkip: false, canContinue: false, current: here, incoming: "another branch", message: null };
  }
  const isMerge = existsSync2(join5(folder, "rebase-merge"));
  const read = (name) => readText(folder, `${isMerge ? "rebase-merge" : "rebase-apply"}/${name}`);
  const branch = await read("head-name");
  const oid = await readText(folder, "REBASE_HEAD");
  const stopped = oid ? await commitLine(root, oid) : undefined;
  const cleanup = isMerge ? await readCleanupRebase(root, folder) : null;
  const steps = cleanup ? await readSteps(folder) : null;
  const isRescheduled = steps?.rescheduled !== undefined;
  const isCutOff = cleanup !== null && !isRescheduled && latestJob(root)?.status !== "running" && !existsSync2(join5(folder, "rebase-merge/stopped-sha"));
  const failure = isRescheduled && cleanup?.failure?.step === steps?.following ? cleanup?.failure?.output : undefined;
  const squash = !isEmpty && !isCutOff && !isRescheduled ? steps : null;
  const step = isEmpty || isCutOff || isRescheduled ? null : await stepToCommit(folder);
  let message = null;
  let isMessageFixed = false;
  if (squash?.command === "fixup" && squash.picked) {
    message = await messageOf(root, squash.picked);
    isMessageFixed = squash.next === "fixup";
  } else if (step && oid) {
    const parts = step === "amend" ? ["HEAD"] : step === "squash" ? ["HEAD", oid] : [oid];
    message = (await Promise.all(parts.map((part) => messageOf(root, part)))).join(`

`);
  }
  return {
    kind: "rebase",
    canAbort: true,
    canSkip: !isCutOff && !isRescheduled,
    canContinue: !isCutOff,
    current: cleanup ? "the edited commits" : await nameOf(root, await read("onto"), branch),
    incoming: stopped ? short(stopped.oid) : "the next commit",
    branch: branch.startsWith("refs/heads/") ? shortRef(branch) : undefined,
    stopped,
    step: { at: Number(await read(isMerge ? "msgnum" : "next")), of: Number(await read(isMerge ? "end" : "last")) },
    message,
    ...cleanup ? { isCleanup: true } : {},
    ...isRescheduled ? { isRescheduled: true, failure } : {},
    ...isMessageFixed ? { isMessageFixed: true } : {}
  };
}
async function stepToCommit(folder) {
  if (!existsSync2(join5(folder, "MERGE_MSG")))
    return null;
  const commandOf = (line = "") => line.split(" ")[0] ?? "";
  const last = (await readText(folder, "rebase-merge/done")).split(`
`).at(-1);
  const command = commandOf(last);
  const joins = ["fixup", "f", "squash", "s"];
  if (joins.includes(command)) {
    const joined = (await readText(folder, "rebase-merge/current-fixups")).split(`
`).length;
    const next = (await readText(folder, "rebase-merge/git-rebase-todo")).split(`
`).find((line) => line && !line.startsWith("#"));
    if (joined > 1 || joins.includes(commandOf(next)) || / -[cC] /.test(last ?? ""))
      return null;
    return command.startsWith("f") ? "amend" : "squash";
  }
  if (existsSync2(join5(folder, "rebase-merge/amend")))
    return null;
  return ["pick", "p", "reword", "r", "edit", "e"].includes(command) ? "commit" : null;
}
var readText = (folder, name) => readFile3(join5(folder, name), "utf8").then((text) => text.trim(), () => "");
var short = (oid) => oid.slice(0, 7);
var shortRef = (name) => name.replace(/^refs\/(?:heads|remotes)\//, "");
var readCommitText = async (root, format, oid) => (await git(root, ["log", "-1", "--no-show-signature", "--encoding=UTF-8", `--format=${format}`, oid])).toString("utf8").trim();
var messageOf = (root, oid) => readCommitText(root, "%B", oid);
async function commitLine(root, oid) {
  return { oid, subject: await readCommitText(root, "%s", oid) };
}
var withoutConflicts = (message) => message.replace(/\n+(?:\S+ -+ >8 -+\n[^]*|\S+ Conflicts:\n(?:\S+\t.*\n?)*)$/, "");
async function nameOf(root, oid, except) {
  if (!oid)
    return "another branch";
  const refs = (await git(root, ["for-each-ref", `--points-at=${oid}`, "--format=%(refname)", "refs/heads", "refs/remotes"])).toString("utf8").split(`
`);
  const name = refs.find((ref) => ref && ref !== except && !ref.endsWith("/HEAD"));
  return name ? shortRef(name) : short(oid);
}
async function refuseDuringOperation(root) {
  const operation = await readOperation(root, await readStatus(root));
  if (operation)
    throw new ServiceError("BUSY", `finish or abort the ${operation.kind === "am" ? "patch series" : operation.kind} first`);
}
function startOperation(root, request) {
  const { jobId, action } = request;
  return startJob(root, { jobId, kind: action }, async () => {
    const status = await readStatus(root);
    const operation = await readOperation(root, status);
    const isAllowed = { abort: operation?.canAbort, skip: operation?.canSkip, continue: operation?.canContinue }[action];
    if (!operation || operation.kind === "stash" || !isAllowed)
      throw new ServiceError("STALE", `there is nothing to ${action}`);
    const { kind } = operation;
    if (request.action !== "abort" && request.id !== operation.id) {
      throw new ServiceError("STALE", `the ${kind} moved on since you looked. Nothing was changed`);
    }
    const folder = await gitFolder(root);
    if (kind === "rebase" && operation.isUnstarted)
      return () => quitUnstartedRebase(root).then(() => ({}));
    const cleanup = kind === "rebase" ? await readCleanupRebase(root, folder) : null;
    const go = (run, args) => cleanup ? runCleanup(root, run, cleanup, args) : runToStop(root, run, args);
    if (request.action !== "continue") {
      if (cleanup && action === "skip")
        await keepNextSquash(root, folder, cleanup.onto);
      return (run) => go(run, [kind, `--${action}`]);
    }
    if (status.conflicted.length > 0)
      throw new ServiceError("CONFLICTED", `${status.conflicted[0]?.path} is in conflict. Resolve it first`);
    const commit = operation.message === null ? null : await commitCommand(root, operation, request, cleanup);
    const rescheduled = cleanup && operation.isRescheduled ? (await readSteps(folder)).rescheduled : undefined;
    if (cleanup && rescheduled)
      await clearRescheduled(root, cleanup, rescheduled);
    if (cleanup && !commit)
      await keepNextSquash(root, folder, cleanup.onto);
    return async (run) => {
      if (commit) {
        const { isDone, output } = await run(commit.args, commit.message);
        if (!isDone)
          return { error: { code: "GIT_FAILED", message: "nothing was committed", output } };
      }
      const isOpen = kind === "rebase" || existsSync2(join5(folder, "sequencer/todo"));
      return isOpen ? go(run, [kind, "--continue"]) : {};
    };
  });
}
async function commitCommand(root, { kind, stopped }, request, cleanup) {
  const { message, noVerify } = request;
  if (!message)
    throw new ServiceError("BAD_REQUEST", "the commit needs a message");
  const settings = cleanup ? cleanupSettings(cleanup) : ["-c", "i18n.commitEncoding=utf-8"];
  const own = cleanup ? ["--cleanup=whitespace", "--no-gpg-sign"] : [];
  const args = [...settings, "commit", "-F", "-", ...own, ...noVerify ? ["--no-verify"] : []];
  if (kind === "rebase" && stopped) {
    const folder = await gitFolder(root);
    const isNewCommit = await stepToCommit(folder) === "commit";
    const isFirst = cleanup !== null && await readText(folder, "rebase-merge/squash-onto") === (await git(root, ["rev-parse", "HEAD"])).toString("utf8").trim();
    if (isNewCommit) {
      const [author = "", date = ""] = (await readCommitText(root, "%an <%ae>%x00%aI", stopped.oid)).split("\x00");
      args.push("--author", author, "--date", date);
    }
    const isAmend = !isNewCommit && (!cleanup || await isAboveStart(root, folder, cleanup.onto));
    if (isAmend || isFirst)
      args.push("--amend", ...cleanup ? ["--allow-empty"] : []);
  }
  return { args, message };
}
async function runToStop(root, run, args) {
  const { isDone, output } = await run(args);
  if (isDone || isSettledByRerere(output) || (await runGit(root, ["ls-files", "--unmerged"])).stdout.length > 0)
    return {};
  return { error: { code: "GIT_FAILED", message: `git ${args[0]} failed`, output } };
}

// src/service/reset.ts
var MAX_LISTED = 200;
var PATHS_PER_CALL = 50;
async function requireHead(root, { branch, expectedHead }) {
  await refuseDuringOperation(root);
  const status = await readStatus(root);
  if (status.branch !== branch || status.oid !== expectedHead) {
    throw new ServiceError("STALE", "the branch or its last commit changed since you looked. Nothing was changed");
  }
}
async function readLoss(root, oid) {
  const { staged, unstaged } = await readStatus(root);
  const isUntracked = new Set(unstaged.flatMap(({ path, status }) => status === "?" ? [path] : []));
  const changed = unstaged.filter(({ status, kind }) => status !== "?" && kind !== "submodule");
  const added = nulItems(await git(root, [...namesOnly, "--cached", "--diff-filter=D", oid]));
  const inTheWay = await untrackedAt(root, added);
  const files = [...new Set([...staged, ...changed].map(({ path }) => path).concat(inTheWay))].sort();
  return { files, unstashable: inTheWay.filter((path) => !isUntracked.has(path)), id: sha1(Buffer.from(files.join("\x00"))) };
}
async function untrackedAt(root, paths) {
  const candidates = new Set;
  for (const path of paths) {
    const parts = path.split("/");
    for (let depth = 1;depth <= parts.length; depth += 1) {
      const prefix = parts.slice(0, depth).join("/");
      const info = await lstat3(join6(root, prefix)).catch(() => null);
      if (info?.isDirectory() && depth < parts.length)
        continue;
      if (info)
        candidates.add(prefix);
      break;
    }
  }
  if (candidates.size === 0)
    return [];
  const { stdout } = await runGit(root, ["config", "--type=bool", "--get", "core.ignorecase"]);
  if (stdout.toString("utf8").trim() === "true") {
    const wanted = [...candidates].map((path) => path.toLowerCase());
    const untracked = nulItems(await git(root, ["ls-files", "--others", "-z"]));
    return untracked.filter((path) => wanted.some((at) => `${path.toLowerCase()}/`.startsWith(`${at}/`)));
  }
  const all = [...candidates];
  const found = [];
  for (let from = 0;from < all.length; from += PATHS_PER_CALL) {
    found.push(...nulItems(await git(root, ["ls-files", "--others", "-z", "--", ...all.slice(from, from + PATHS_PER_CALL)])));
  }
  return found;
}
var namesOnly = ["diff", "--name-only", "--no-renames", "--no-ext-diff", "-z"];
async function previewReset(root, { oid }) {
  const count = async (...args) => Number((await git(root, ["rev-list", "--count", `${oid}..HEAD`, ...args])).toString("utf8"));
  const [commits, unpushed, { files, id }] = await Promise.all([count(), count("--not", "--remotes"), readLoss(root, oid)]);
  return { commits, isPushed: unpushed < commits, files: files.slice(0, MAX_LISTED), total: files.length, loss: id };
}
async function resetTo(root, request) {
  await requireHead(root, request);
  if (request.action === "undo")
    return undoCommit(root, request);
  const { mode, oid } = request;
  if (mode === "hard") {
    const { files, unstashable, id } = await readLoss(root, oid);
    if (id !== request.loss)
      throw new ServiceError("STALE", "the files a hard reset destroys changed since you looked. Nothing was changed");
    if (request.stash && unstashable.length > 0) {
      throw new ServiceError("WOULD_OVERWRITE", `a stash does not keep ignored files or nested repositories, and these would be overwritten: ${unstashable.join(", ")}. Move them away first`);
    }
    if (request.stash && files.length > 0) {
      await gitToEnd(root, ["stash", "push", "--include-untracked", "-m", `Before resetting to ${oid.slice(0, 7)}`]);
    }
  }
  await gitToEnd(root, ["reset", "-q", `--${mode}`, "--no-recurse-submodules", oid]);
}
async function undoCommit(root, { branch, expectedHead }) {
  if ((await readHead(root))?.isPushed)
    throw new ServiceError("STALE", "this commit is on a remote. Revert it instead");
  const [header = ""] = (await git(root, ["cat-file", "commit", expectedHead])).toString("utf8").split(`

`);
  const parents = header.match(/^parent /gm)?.length ?? 0;
  if (parents > 1)
    throw new ServiceError("UNSUPPORTED", "a merge cannot be undone here. Reset the branch instead");
  if (parents === 1) {
    await git(root, ["reset", "-q", "--soft", `${expectedHead}~1`]);
    return;
  }
  if (branch === null)
    throw new ServiceError("UNSUPPORTED", "the first commit can only be undone on a branch");
  await git(root, ["update-ref", "-d", "HEAD", expectedHead]);
}
async function refuseOverwrite(root, sides) {
  await refuseUntracked(root, nulItems(await git(root, [...namesOnly, "--diff-filter=d", ...sides])));
}
async function refuseUntracked(root, paths) {
  const inTheWay = await untrackedAt(root, paths);
  if (inTheWay.length > 0) {
    throw new ServiceError("WOULD_OVERWRITE", `these files are not in Git and would be overwritten: ${inTheWay.join(", ")}. Move them away first`);
  }
}
function startPick(root, request) {
  const { jobId, action, oid } = request;
  return startJob(root, { jobId, kind: action }, async () => {
    await requireHead(root, request);
    if (action === "cherry-pick" && (await runGit(root, ["merge-base", "--is-ancestor", oid, "HEAD"])).code === 0) {
      throw new ServiceError("BAD_REQUEST", "this commit is already on the branch");
    }
    const parents = await readParents(root, oid);
    const mainline = parents.length > 1 ? ["-m", "1"] : [];
    const sides = [parents[0] ?? await emptyTree(root), oid];
    if (action === "revert")
      sides.reverse();
    await refuseOverwrite(root, sides);
    return async (run) => {
      const { isDone, output } = await run([action, ...action === "revert" ? ["--no-edit"] : [], ...mainline, oid]);
      return isDone ? {} : { error: { code: "GIT_FAILED", message: `git ${action} failed`, output } };
    };
  });
}

// src/service/cleanup.ts
var MAX_COMMITS = 100;
var MAX_KEEPERS = 5;
var COMMENT_CHARS = [...";%@!^&|~:?*+=$,."];
var record = object({
  id: string2(),
  branch: string2(),
  from: string2(),
  onto: string2().nullable(),
  commentChar: string2(),
  stash: object({ oid: string2(), isRestored: boolean2() }).nullable(),
  others: array(string2()),
  undo: string2().nullable(),
  failure: object({ step: string2(), output: string2(), tree: string2() }).nullable(),
  previous: string2().nullable()
});
var dataFile = (root, extension) => join7(dataFolder("cleanup"), `${sha1(Buffer.from(root))}.${extension}`);
async function readRecord(root) {
  const content = await readFile4(dataFile(root, "json"), "utf8").catch(() => null);
  return content === null ? null : record.parse(JSON.parse(content));
}
var writeRecord = (root, content) => writeFile3(dataFile(root, "json"), content, { mode: 384 });
var clearRecord = (root) => rm3(dataFile(root, "json"), { force: true });
var saveRecord = (root, saved) => writeRecord(root, JSON.stringify(saved));
var STASH_MESSAGE = "Before editing commits";
var stashWork = (root) => stashedBy(root, ["stash", "push", "-q", "-m", STASH_MESSAGE]);
var namedStashes = async (root) => (await readStashes(root)).filter(({ message }) => message.endsWith(`: ${STASH_MESSAGE}`)).map(({ oid }) => oid);
async function findStash(root, head, others) {
  for (const oid of (await namedStashes(root)).reverse()) {
    if (!others.includes(oid) && await text(root, ["rev-parse", `${oid}^1`]) === head)
      return oid;
  }
  return null;
}
async function readStashOf(root, { stash, others, undo, from }) {
  if (stash && (await readStashes(root)).some(({ oid }) => oid === stash.oid))
    return stash;
  const oid = await findStash(root, undo ?? from, others);
  return oid ? { oid, isRestored: false } : null;
}
async function forgetEdit(root, saved) {
  if (await readStashOf(root, saved))
    return;
  await (saved.previous === null ? clearRecord(root) : writeRecord(root, saved.previous));
}
var text = async (root, args, input) => (await git(root, args, input)).toString("utf8").trim();
var short2 = (oid) => oid.slice(0, 7);
var treeOf = (root, commit) => text(root, ["rev-parse", "--verify", `${commit}^{tree}`]);
var cleanupSettings = ({ commentChar }) => [
  `core.commentChar=${commentChar}`,
  "commit.cleanup=verbatim",
  "commit.cleanup=default",
  "commit.gpgSign=false",
  "rebase.updateRefs=false",
  "rebase.missingCommitsCheck=ignore",
  "core.logAllRefUpdates=true",
  "submodule.recurse=false",
  "rebase.autoStash=false",
  "i18n.commitEncoding=utf-8"
].flatMap((setting) => ["-c", setting]);
async function readLine(root, count) {
  const output = await text(root, ["rev-list", "--first-parent", "--parents", "-n", String(count), "HEAD"]);
  return output.split(`
`).map((line) => {
    const [oid = "", ...parents] = line.split(" ");
    return { oid, parents };
  });
}
function requireLinear(range, message = (oid) => `${short2(oid)} is a merge. Commits can be edited only above it`) {
  const merge = range.find(({ parents }) => parents.length > 1);
  if (merge)
    throw new ServiceError("UNSUPPORTED", message(merge.oid));
}
async function readCommitObject(root, oid) {
  const object = await git(root, ["cat-file", "commit", oid]);
  const end = object.indexOf(`

`);
  const headers = end < 0 ? object : object.subarray(0, end + 1);
  const latin = headers.toString("latin1");
  const encoding = /^encoding (.+)$/m.exec(latin)?.[1];
  const body = end < 0 ? Buffer.alloc(0) : object.subarray(end + 2);
  return {
    headers,
    message: decode2(body, encoding),
    encoding,
    parents: [...latin.matchAll(/^parent (\S+)$/gm)].map(([, parent = ""]) => parent)
  };
}
function decode2(bytes, encoding) {
  if (!encoding)
    return bytes.toString("utf8");
  try {
    return new TextDecoder(encoding).decode(bytes);
  } catch {
    throw new ServiceError("UNSUPPORTED", `a commit is stored as ${encoding}, which Git+ cannot read`);
  }
}
async function writeCommit(root, { headers, encoding }, message) {
  const committer = await text(root, ["var", "GIT_COMMITTER_IDENT"]);
  let kept = encoding ? Buffer.from(decode2(headers, encoding), "utf8") : headers;
  const lines = [];
  let isDropped = false;
  while (kept.length > 0) {
    const line = kept.subarray(0, kept.indexOf(`
`) + 1);
    kept = kept.subarray(line.length);
    const start = line.subarray(0, 16).toString("latin1");
    if (!start.startsWith(" "))
      isDropped = /^(gpgsig|gpgsig-sha256|mergetag|encoding) /.test(start);
    if (!isDropped)
      lines.push(start.startsWith("committer ") ? Buffer.from(`committer ${committer}
`) : line);
  }
  const object = Buffer.concat([...lines, Buffer.from(`
${message}`)]);
  return text(root, ["hash-object", "-t", "commit", "-w", "--stdin"], object);
}
async function previewRange(root, branch, range) {
  const { oid: oldest = "", parents = [] } = range.at(-1) ?? {};
  const newest = range[0]?.oid ?? "";
  const fields = ["%H", "%aN", "%ct", "%B"].join("%n");
  const [log, keepers, raw, signing, unpushed] = await Promise.all([
    git(root, ["log", "-z", "--no-walk=unsorted", "--no-show-signature", "--encoding=UTF-8", `--format=${fields}`, "--stdin"], range.map((commit) => commit.oid).join(`
`)),
    text(root, ["for-each-ref", `--contains=${oldest}`, "--format=%(refname)", "refs/heads", "refs/tags"]),
    git(root, ["rev-list", "--header", "--no-walk", "--stdin"], range.map((commit) => commit.oid).join(`
`)),
    runGit(root, ["config", "--type=bool", "commit.gpgSign"]),
    readUnpushed(root, [newest])
  ]);
  return {
    branch,
    head: newest,
    commits: nulItems(log).map((entry) => {
      const [id = "", author = "", time = "", ...message] = entry.split(`
`);
      return { oid: id, author, time: Number(time), message: message.join(`
`).trim() };
    }),
    keptBy: keepers.split(`
`).filter((ref) => ref && ref !== `refs/heads/${branch}`).slice(0, MAX_KEEPERS).map((ref) => ref.replace(/^refs\/(heads|tags)\//, "")),
    hasSigning: signing.stdout.toString("utf8").trim() === "true" || /^gpgsig/m.test(raw.toString("latin1")),
    pushed: unpushed === "all" ? 0 : range.filter(({ oid }) => !unpushed.has(oid)).length,
    hasOlder: parents.length > 0
  };
}
async function previewCleanup(root, request) {
  if ("oid" in request) {
    const { oid } = request;
    const { branch } = await readStatus(root);
    if (branch === null)
      throw new ServiceError("UNSUPPORTED", "HEAD is detached. Check out a branch first");
    const line = await readLine(root, MAX_COMMITS);
    const end = line.findIndex((commit) => commit.oid === oid);
    if (end < 0)
      throw new ServiceError("UNSUPPORTED", `${short2(oid)} is not among the last ${MAX_COMMITS} commits of ${branch}`);
    const range = line.slice(0, end + 1);
    requireLinear(range);
    return previewRange(root, branch, range);
  }
  const { branch, oid: head } = await readStatus(root);
  if (branch === null)
    throw new ServiceError("UNSUPPORTED", "HEAD is detached. Check out a branch first");
  if (head === null)
    throw new ServiceError("UNSUPPORTED", "there are no commits yet to squash");
  const baseRef = request.base ?? await defaultBase(root, branch);
  if (!baseRef)
    throw new ServiceError("UNSUPPORTED", `${branch} has no base branch to squash against`);
  const baseName = baseRef.replace(/^refs\/(heads|remotes)\//, "");
  const from = await mergeBase(root, baseRef, head);
  if (from === null)
    throw new ServiceError("UNSUPPORTED", `${branch} and ${baseName} share no history. Nothing to squash`);
  const count = Number((await git(root, ["rev-list", "--count", `${from}..${head}`])).toString("utf8").trim());
  if (count < 2)
    throw new ServiceError("UNSUPPORTED", `${branch} has ${count === 0 ? "no commits" : "only one commit"} since ${baseName}. Nothing to squash`);
  if (count > MAX_COMMITS) {
    throw new ServiceError("UNSUPPORTED", `${branch} has ${count} commits since ${baseName}. Git+ can squash at most ${MAX_COMMITS} at a time`);
  }
  const range = (await text(root, ["rev-list", "--parents", `${from}..${head}`])).split(`
`).map((line) => {
    const [oid = "", ...parents] = line.split(" ");
    return { oid, parents };
  });
  requireLinear(range, (oid) => `${short2(oid)} is a merge. Squash into one works only on a branch without merges`);
  return { ...await previewRange(root, branch, range), base: baseRef, from };
}
async function planRebase(root, commits, originals) {
  const groups = [];
  for (const entry of commits) {
    if (entry.action === "drop")
      continue;
    if (entry.action === "squash") {
      const group = groups.at(-1);
      if (!group)
        throw new ServiceError("BAD_REQUEST", "the oldest commit that stays has nothing to be squashed into");
      group.squashed.push(entry.oid);
      if (entry.message !== undefined)
        group.message = entry.message;
    } else {
      groups.push({ oid: entry.oid, message: entry.action === "reword" ? entry.message : undefined, squashed: [] });
    }
  }
  if (groups.length === 0)
    throw new ServiceError("BAD_REQUEST", "at least one commit has to stay. Reset the branch to drop them all");
  if (groups.some(({ squashed, message }) => squashed.length > 0 && message === undefined)) {
    throw new ServiceError("BAD_REQUEST", "the squashed commit needs a message");
  }
  const todo = [];
  const messages = [...originals.values()].map(({ message }) => message);
  let isChanged = false;
  for (const { oid, message, squashed } of groups) {
    const original = originals.get(oid);
    let pick = oid;
    if (original && message !== undefined) {
      const clean = (await git(root, ["stripspace"], message.replaceAll(`\r
`, `
`))).toString("utf8");
      if (!clean)
        throw new ServiceError("BAD_REQUEST", "the commit needs a message");
      messages.push(clean);
      if (clean !== original.message)
        pick = await writeCommit(root, original, clean);
    }
    isChanged ||= pick !== oid || squashed.length > 0;
    todo.push(`pick ${pick}`, ...squashed.map((other) => `fixup ${other}`));
  }
  return { todo, messages, isChanged };
}
var shellQuoted = (path) => `'${path.replaceAll("'", "'\\''")}'`;
async function refuseUnkeepable(root, paths) {
  const { staged, unstaged } = await readStatus(root);
  const intended = unstaged.find(({ status }) => status === "A" || status === "R");
  if (intended)
    throw new ServiceError("UNSUPPORTED", `${intended.path} was added with git add -N, which Git cannot stash. Stage it or unstage it first`);
  const submodule = staged.find(({ kind }) => kind === "submodule");
  if (submodule)
    throw new ServiceError("UNSUPPORTED", `${submodule.path} is a submodule with a staged change, which Git cannot stash. Commit or unstage it first`);
  const changed = [...staged, ...unstaged.filter(({ status }) => status !== "?")].flatMap(({ path, origPath }) => origPath ? [origPath, path] : [path]);
  await refuseUntracked(root, changed);
  const touched = paths && [...paths, ...changed];
  const isTouched = (file) => !touched || touched.some((path) => file === path || file.startsWith(`${path}/`));
  for (const item of nulItems(await git(root, ["ls-files", "-v", "-z"]))) {
    const [tag = "", file] = [item[0], item.slice(2)];
    if (tag !== tag.toUpperCase())
      throw new ServiceError("UNSUPPORTED", `${file} is marked assume-unchanged, and Git would write over it. Clear the mark first`);
    if (tag === "S" && isTouched(file))
      throw new ServiceError("UNSUPPORTED", `${file} is marked skip-worktree, and this would touch it. Clear the mark first`);
  }
}
async function restoreWork(root, saved) {
  if (!saved.stash)
    return;
  const back = await bringBack(root, saved.stash.oid);
  if (back === "files")
    await saveRecord(root, { ...saved, stash: { ...saved.stash, isRestored: true } });
}
function startCleanup(root, request) {
  const { jobId, branch, commits } = request;
  return startJob(root, { jobId, kind: "cleanup" }, async () => {
    await requireHead(root, request);
    const range = await readLine(root, commits.length);
    const wanted = new Set(commits.map(({ oid }) => oid));
    if (wanted.size !== commits.length || range.length !== commits.length || !range.every(({ oid }) => wanted.has(oid))) {
      throw new ServiceError("STALE", "the commits changed since you looked. Nothing was changed");
    }
    requireLinear(range);
    const originals = new Map;
    for (const { oid, parents } of range) {
      const commit = await readCommitObject(root, oid);
      if (commit.parents.join() !== parents.join())
        throw new ServiceError("UNSUPPORTED", `the history before ${short2(oid)} is not all here`);
      originals.set(oid, commit);
    }
    const isSameOrder = commits.every(({ oid }, index) => range.at(-1 - index)?.oid === oid);
    const isKept = commits.every(({ action }) => action === "keep" || action === "reword");
    if (commits.find(({ action }) => action !== "drop")?.action === "squash") {
      throw new ServiceError("BAD_REQUEST", "the oldest commit that stays has nothing to be squashed into");
    }
    const paths = await git(root, ["diff-tree", "-r", "--root", "--no-commit-id", "--name-only", "--no-renames", "-z", "--stdin"], range.map(({ oid }) => oid).join(`
`));
    const onto = range.at(-1)?.parents[0] ?? null;
    const written = [...new Set(nulItems(paths))];
    await refuseUntracked(root, written);
    await refuseUnkeepable(root, onto === null ? null : written);
    const { todo, messages, isChanged } = await planRebase(root, commits, originals);
    if (isSameOrder && isKept && !isChanged)
      throw new ServiceError("BAD_REQUEST", "there is nothing to change");
    const commentChar = COMMENT_CHARS.find((char) => messages.every((message) => !message.startsWith(char) && !message.includes(`
${char}`)));
    if (!commentChar)
      throw new ServiceError("UNSUPPORTED", "these messages use every character Git could mark a comment with");
    const before = await readRecord(root);
    const previous = before && JSON.stringify({ ...before, previous: null });
    const others = await namedStashes(root);
    const saved = { id: randomUUID2(), branch, from: request.expectedHead, onto, commentChar, stash: null, others, undo: null, failure: null, previous };
    await mkdir2(dataFolder("cleanup"), { recursive: true });
    const list = dataFile(root, "list");
    await writeFile3(list, `${todo.join(`
`)}
`);
    await saveRecord(root, saved);
    return async (run) => {
      const stashed = await stashWork(root).catch(async (error) => {
        await forgetEdit(root, saved);
        throw error;
      });
      const kept = { ...saved, stash: stashed ? { oid: stashed, isRestored: false } : null };
      await saveRecord(root, kept);
      const args = ["rebase", "-i", "--no-autosquash", "--no-rebase-merges", "--empty=keep", "--no-gpg-sign", onto ?? "--root"];
      const env = { GIT_SEQUENCE_EDITOR: `cp ${shellQuoted(list)}` };
      const outcome = await runCleanup(root, run, kept, args, env);
      const folder = await gitFolder(root);
      const isOpen = existsSync3(join7(folder, "rebase-merge"));
      if (latestJob(root)?.isCancelled && isOpen) {
        if (isUnstartedRebase(folder))
          await quitUnstartedRebase(root);
        else
          await gitToEnd(root, [...cleanupSettings(kept), "rebase", "--abort"]);
        await restoreWork(root, kept);
        await forgetEdit(root, kept);
      } else if (outcome.error && !isOpen) {
        await forgetEdit(root, kept);
      }
      return outcome;
    };
  });
}
var readRebaseFile = (folder, name) => readFile4(join7(folder, "rebase-merge", name), "utf8").then((content) => content.trim(), () => "");
async function readSteps(folder) {
  const [done, todo] = await Promise.all([readRebaseFile(folder, "done"), readRebaseFile(folder, "git-rebase-todo")]);
  const steps = done.split(`
`);
  const step = steps.at(-1) ?? "";
  const following = todo.split(`
`).find((line) => line && !line.startsWith("#")) ?? "";
  const [command = ""] = step.split(" ");
  const [next, nextOid] = following.split(" ");
  const picked = steps.findLast((line) => line.startsWith("pick "))?.split(" ")[1];
  const isPutBack = steps.some((line) => line.startsWith(`${next} ${nextOid}`));
  return { command, picked, next, following, rescheduled: isPutBack ? nextOid : undefined };
}
async function readCleanupRebase(root, folder) {
  const saved = await readRecord(root);
  if (!saved)
    return null;
  const [from, name, onto] = await Promise.all(["orig-head", "head-name", "onto"].map((file) => readRebaseFile(folder, file)));
  const isOwn = from === saved.from && name === `refs/heads/${saved.branch}` && (saved.onto === null || onto === saved.onto);
  return isOwn ? saved : null;
}
var startOf = async (folder, onto) => onto ?? await readFile4(join7(folder, "rebase-merge/squash-onto"), "utf8").then((text) => text.trim(), () => "");
async function isAboveStart(root, folder, onto) {
  if (await text(root, ["rev-parse", "HEAD"]) === await startOf(folder, onto))
    return false;
  return onto === null || (await runGit(root, ["merge-base", "--is-ancestor", onto, "HEAD"])).code === 0;
}
async function movedSinceStep(root, folder) {
  const [log, done] = await Promise.all([join7(folder, "logs/HEAD"), join7(folder, "rebase-merge/done")].map((file) => stat(file).catch(() => null)));
  if (!log || !done || log.mtimeMs <= done.mtimeMs)
    return null;
  return text(root, ["log", "-g", "-1", "--no-show-signature", "--encoding=UTF-8", "--format=%gs", "HEAD", "--"]);
}
async function keepNextSquash(root, folder, onto) {
  const { command, next, rescheduled } = await readSteps(folder);
  if (next !== "fixup")
    return;
  const moved = await movedSinceStep(root, folder);
  const hasTarget = moved === null ? command === "fixup" || rescheduled !== undefined : /^commit(?: \(cherry-pick\))?: /.test(moved);
  if (hasTarget && await isAboveStart(root, folder, onto))
    return;
  const todo = join7(folder, "rebase-merge/git-rebase-todo");
  await writeFile3(todo, (await readFile4(todo, "utf8")).replace(/^fixup /m, "pick "));
}
async function clearRescheduled(root, { failure }, rescheduled) {
  const staged = nulItems(await git(root, ["diff", "--cached", "--name-only", "--no-renames", "-z"]));
  if (staged.length === 0)
    return;
  const [own, tree, unstaged] = await Promise.all([
    git(root, ["diff-tree", "-r", "--root", "--no-commit-id", "--name-only", "--no-renames", "-z", rescheduled]),
    text(root, ["write-tree"]),
    git(root, ["diff", "--name-only", "--no-ext-diff", "--ignore-submodules", "-z"])
  ]);
  const paths = new Set(nulItems(own));
  if (tree !== failure?.tree || unstaged.length > 0 || !staged.every((path) => paths.has(path))) {
    throw new ServiceError("WOULD_OVERWRITE", "this step has to run again over uncommitted changes. Commit or stash them first, or Abort");
  }
  await gitToEnd(root, ["read-tree", "--reset", "-u", "--no-recurse-submodules", "HEAD"]);
}
var failureOf = (output) => output.split(/[\r\n]+/).filter((line) => !/^(hint:|Rebasing \(|Could not apply )/.test(line)).join(`
`).trim();
async function runCleanup(root, run, saved, args, env) {
  const settings = cleanupSettings(saved);
  let result = await run([...settings, ...args], undefined, env);
  const folder = await gitFolder(root);
  while (!result.isDone && /would make\s+it empty/.test(result.output)) {
    const { picked } = await readSteps(folder);
    if (!picked)
      break;
    const amend = await run([...settings, "commit", "--amend", "--allow-empty", "--no-verify", "--no-gpg-sign", "-C", picked]);
    if (!amend.isDone)
      break;
    result = await run([...settings, "rebase", "--continue"]);
  }
  const isStopped = result.isDone || isSettledByRerere(result.output) || (await git(root, ["ls-files", "--unmerged"])).length > 0;
  const output = result.output.replace(/^warning: invalid commit message cleanup mode 'default'\n?/gm, "");
  if (!existsSync3(join7(folder, "rebase-merge"))) {
    await restoreWork(root, saved);
    if (args.includes("--abort"))
      await forgetEdit(root, saved);
  } else if (!isStopped && !result.isCut) {
    const { following } = await readSteps(folder);
    await saveRecord(root, { ...saved, failure: { step: following, output: failureOf(output), tree: await text(root, ["write-tree"]) } });
  }
  return isStopped ? {} : { error: { code: "GIT_FAILED", message: "git rebase failed", output } };
}
async function isFinishedEdit(root, saved) {
  const { code, stdout } = await runGit(root, ["log", "-g", "-2", "--no-show-signature", "--format=%H %gs", `refs/heads/${saved.branch}`, "--"]);
  if (code !== 0)
    return false;
  const [last = "", before = ""] = stdout.toString("utf8").split(`
`);
  const onto = /^\S+ rebase.*\(finish\): refs\/heads\/\S+ onto (\S+)/.exec(last)?.[1];
  return onto !== undefined && (saved.onto === null || onto === saved.onto) && before.split(" ")[0] === saved.from;
}
async function isOnRemote(root, from, tip) {
  const count = async (...args) => Number(await text(root, ["rev-list", "--count", `${from}..${tip}`, ...args]));
  const [all, unpushed] = await Promise.all([count(), count("--not", "--remotes")]);
  return unpushed < all;
}
async function isCutUndo(root, { branch, from, undo }, head) {
  if (undo === null || head.branch !== null || head.oid !== from)
    return false;
  const tip = (await runGit(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])).stdout.toString("utf8").trim();
  return tip === undo || tip === from;
}
async function readLastEdit(root, head) {
  const saved = await readRecord(root);
  if (!saved)
    return null;
  const isCut = await isCutUndo(root, saved, head);
  if (!isCut && saved.branch !== head.branch)
    return null;
  const isUndoable = (isCut || await isFinishedEdit(root, saved)) && !await isOnRemote(root, saved.from, `refs/heads/${saved.branch}`);
  const from = isUndoable ? saved.from : null;
  const held = await readStashOf(root, saved);
  const stash = held ? held.isRestored ? "unstaged" : "kept" : null;
  return from || stash ? { id: saved.id, from, stash, ...isCut && from ? { unfinished: saved.branch } : {} } : null;
}
async function undoCleanup(root, { id, isDismissed }) {
  if (isDismissed) {
    if ((await readRecord(root))?.id === id)
      await clearRecord(root);
    return;
  }
  const status = await readStatus(root);
  const { branch, oid } = status;
  const saved = await readRecord(root);
  const isCut = saved !== null && await isCutUndo(root, saved, status);
  if (saved?.id !== id || oid === null || !(isCut || saved.branch === branch && await isFinishedEdit(root, saved))) {
    throw new ServiceError("STALE", "this edit can no longer be undone. Nothing was changed");
  }
  await requireHead(root, { branch, expectedHead: oid });
  if (await isOnRemote(root, saved.from, `refs/heads/${saved.branch}`)) {
    throw new ServiceError("STALE", "these commits are on a remote. Revert them instead");
  }
  const tree = await treeOf(root, saved.from).catch(() => null);
  if (!tree)
    throw new ServiceError("STALE", "Git no longer has the commits from before the edit");
  if (isCut)
    return finishUndo(root, saved, tree);
  const left = saved.undo === oid ? await findStash(root, oid, saved.others) : null;
  const marked = { ...saved, undo: oid, others: (await namedStashes(root)).filter((other) => other !== left) };
  await saveRecord(root, marked);
  const moveHere = () => moveBranch(root, saved, oid);
  try {
    if (tree === await treeOf(root, oid))
      await moveHere();
    else if (await isCheckedOut(root, tree)) {
      await moveHere();
      if (left)
        await bringBackWhole(root, left);
    } else
      await checkOutKeeping(root, marked, oid, left);
  } catch (error) {
    await endUndo(root, marked, false);
    throw error;
  }
  await endUndo(root, marked, true);
}
async function endUndo(root, saved, isUndone) {
  if ((await readStatus(root)).branch === null)
    return;
  const stash = await readStashOf(root, saved);
  if (isUndone && !stash)
    await clearRecord(root);
  else
    await saveRecord(root, { ...saved, stash, undo: null });
}
async function finishUndo(root, saved, tree) {
  const tip = await text(root, ["rev-parse", "--verify", `refs/heads/${saved.branch}`]);
  if (saved.undo !== null && tip !== saved.from)
    await moveBranch(root, saved, saved.undo);
  await git(root, ["symbolic-ref", "HEAD", `refs/heads/${saved.branch}`]);
  const left = saved.undo === null ? null : await findStash(root, saved.undo, saved.others);
  if (left && await isCheckedOut(root, tree))
    await bringBackWhole(root, left);
  await endUndo(root, saved, true);
}
async function moveBranch(root, { branch, from }, seen) {
  const ref = `refs/heads/${branch}`;
  try {
    await git(root, ["update-ref", "-m", `reset: moving to ${from}`, ref, from, seen]);
  } catch (error) {
    if (await text(root, ["rev-parse", ref]) === seen)
      throw error;
    throw new ServiceError("STALE", `${branch} moved while Undo was running, so no commit was taken off it. Your changes are kept`);
  }
}
var readTree = (root, ...args) => gitToEnd(root, ["read-tree", "-u", "--no-recurse-submodules", ...args]);
async function isCheckedOut(root, tree) {
  if ((await runGit(root, ["diff-index", "--cached", "--quiet", tree, "--"])).code !== 0)
    return false;
  const { unstaged } = await readStatus(root);
  return unstaged.every(({ status, kind }) => status === "?" || kind === "submodule");
}
async function bringBackWhole(root, stashed) {
  if (await bringBack(root, stashed) !== "all")
    await readTree(root, "--reset", "HEAD");
}
async function checkOutKeeping(root, saved, head, left) {
  await refuseOverwrite(root, ["HEAD", saved.from]);
  const differing = await git(root, ["diff", "--name-only", "--no-renames", "--no-ext-diff", "-z", "HEAD", saved.from]);
  await refuseUnkeepable(root, nulItems(differing));
  const stashed = await stashWork(root) ?? left;
  try {
    await readTree(root, "-m", "HEAD", saved.from);
  } catch (error) {
    if (stashed)
      await bringBack(root, stashed);
    throw error;
  }
  const putBack = async () => {
    await readTree(root, "-m", saved.from, "HEAD");
    if (stashed)
      await bringBack(root, stashed);
  };
  if (!stashed) {
    await moveBranch(root, saved, head).catch(async (error) => {
      await putBack();
      throw error;
    });
    return;
  }
  let isBack = false;
  try {
    await git(root, ["update-ref", "--no-deref", "HEAD", saved.from, head]);
    isBack = await bringBack(root, stashed, () => moveBranch(root, saved, head)) === "all";
  } finally {
    if (!isBack)
      await readTree(root, "--reset", "HEAD");
    await git(root, ["symbolic-ref", "HEAD", `refs/heads/${saved.branch}`]);
    if (!isBack)
      await putBack();
  }
  if (!isBack) {
    throw new ServiceError("WOULD_OVERWRITE", "your uncommitted changes do not fit the commits from before the edit. Commit or stash them first. Nothing was changed");
  }
}

// src/service/conflicts.ts
import { isUtf8 } from "node:buffer";
import { createHash as createHash2 } from "node:crypto";
import { lstat as lstat4, mkdtemp as mkdtemp2, readFile as readFile5, rm as rm4, writeFile as writeFile4 } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join as join8 } from "node:path";

// src/markers.ts
var markerOf = (line) => /^([<|=>])\1{6,}(?= |$)/.exec(line)?.[0] ?? "";
var isConflictEnd = (line) => /^(<{7,}|>{7,}) /.test(line);

// src/service/conflicts.ts
var MAX_LINES = 5000;
var MAX_BYTES = 5 * 1024 * 1024;
async function listStages(root, path) {
  const stages = {};
  for (const item of nulItems(await git(root, ["ls-files", "-u", "-z", "--", path]))) {
    const tab = item.indexOf("\t");
    if (item.slice(tab + 1) !== path)
      continue;
    const [mode = "", oid = "", stage] = item.slice(0, tab).split(" ");
    stages[stage === "1" ? "base" : stage === "2" ? "current" : "incoming"] = { mode, oid };
  }
  return stages;
}
async function readStages(root, path) {
  const stages = await listStages(root, path);
  if (Object.keys(stages).length === 0)
    throw new ServiceError("STALE", `${path} is no longer in conflict`);
  return stages;
}
async function readBlobs(root, { base, current, incoming }) {
  const read = async (stage) => stage ? readBlob(root, stage.oid) : undefined;
  const [first, second, third] = await Promise.all([base, current, incoming].map(read));
  return { base: first, current: second, incoming: third };
}
async function readSources(root) {
  const find = async (ref) => (await runGit(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])).stdout.toString("utf8").trim();
  const merged = await find("MERGE_HEAD");
  if (merged)
    return { base: (await runGit(root, ["merge-base", "HEAD", merged])).stdout.toString("utf8").trim(), incoming: merged };
  const reverted = await find("REVERT_HEAD");
  if (reverted)
    return { base: reverted, incoming: await find(`${reverted}~1`) };
  const picked = await find("CHERRY_PICK_HEAD") || await find("REBASE_HEAD");
  return picked ? { base: await find(`${picked}~1`), incoming: picked } : null;
}
async function readRename(root, path) {
  const sources = await readSources(root);
  if (!sources?.base || !sources.incoming)
    return null;
  const renames = async (to) => {
    const items = nulItems(await git(root, ["diff", "--name-status", "-M", "--diff-filter=R", "--no-ext-diff", "-z", sources.base, to]));
    const names = new Map;
    for (let index = 0;index + 2 < items.length; index += 3)
      names.set(items[index + 1] ?? "", items[index + 2] ?? "");
    return names;
  };
  const [ours, theirs] = await Promise.all([renames("HEAD"), renames(sources.incoming)]);
  const conflicted = new Set((await readStatus(root)).conflicted.map((entry) => entry.path));
  for (const [from, current] of ours) {
    const incoming = theirs.get(from);
    if (incoming && incoming !== current && [from, current, incoming].includes(path) && conflicted.has(current) && conflicted.has(incoming)) {
      return { from, current, incoming };
    }
  }
  return null;
}
async function readCase(root, path) {
  const stages = await readStages(root, path);
  const { base, current, incoming } = stages;
  if ([base, current, incoming].some((stage) => stage?.mode === "160000"))
    return { kind: "submodule", stages };
  if (current && incoming) {
    const isPlain = [current, incoming].every(({ mode }) => mode.startsWith("100"));
    const contents = await Promise.all([current, incoming].map(({ oid }) => readBlob(root, oid)));
    return { kind: isPlain && !contents.some(isBinary) ? "text" : "whole", stages };
  }
  const renamed = base && (current || incoming) ? null : await readRename(root, path);
  if (renamed)
    return { kind: "renamed", ...renamed };
  if (!current && !incoming)
    return { kind: "gone" };
  return { kind: "one-sided", side: current ? "current" : "incoming", stages, isDeleted: base !== undefined };
}
async function readConflict(root, { path }) {
  const found = await readCase(root, path);
  if (found.kind === "renamed" || found.kind === "gone")
    return found;
  if (found.kind === "submodule")
    return { kind: "submodule" };
  if (found.kind === "one-sided")
    return { kind: "one-sided", side: found.side, isDeleted: found.isDeleted };
  const { base, current, incoming } = found.stages;
  if (found.kind === "whole") {
    const size = async (stage) => stage ? Number((await git(root, ["cat-file", "-s", stage.oid])).toString("utf8")) : 0;
    return { kind: "whole", current: await size(current), incoming: await size(incoming) };
  }
  const isAddedTwice = base === undefined;
  const blobs = await readBlobs(root, found.stages);
  const samples = await readSamples(root, [[base, blobs.base], [current, blobs.current], [incoming, blobs.incoming]]);
  const content = await readOnDisk(root, path);
  if (content && content.length > MAX_BYTES)
    return { kind: "large", isAddedTwice };
  const marked = findConflicts(content?.toString("utf8") ?? "", samples);
  if (marked.lines.length > MAX_LINES)
    return { kind: "large", isAddedTwice };
  return { kind: "text", ...marked, version: versionOf(content), isUtf8: !content || isUtf8(content), isAddedTwice };
}
var markerLines = (text) => text.match(/^(<{7,}|>{7,}) .*$/gm) ?? [];
async function isCommitted(root, oid) {
  const sources = await readSources(root);
  for (const ref of ["HEAD", sources?.incoming || "stash@{0}"]) {
    const { stdout } = await runGit(root, ["ls-tree", "-r", "-z", "--full-tree", ref]);
    if (stdout.includes(`blob ${oid}	`))
      return true;
  }
  return false;
}
async function readSamples(root, versions) {
  const found = await Promise.all(versions.map(async ([stage, blob]) => {
    const text = blob?.toString("latin1").replaceAll("\r", "") ?? "";
    return stage && markerLines(text).length > 0 && await isCommitted(root, stage.oid) ? [text] : [];
  }));
  return found.flat();
}
function findConflicts(text, samples) {
  const { lines, conflicts } = readMarkers(text);
  const sizes = new Set(conflicts?.map(({ start }) => markerOf(lines[start]?.text ?? "").length));
  const hasSamples = samples.some((sample) => markerLines(sample).some((line) => sizes.has(markerOf(line).length)));
  return hasSamples ? { lines, conflicts: null, hasSamples } : { lines, conflicts };
}
var versionOf = (content) => content ? createHash2("sha1").update(content).digest("hex") : "";
var readOnDisk = (root, path) => readWorktreeFile(join8(root, path)).catch(() => null);
function readMarkers(text) {
  const raw = text.split(`
`).map((line) => line.replace(/\r$/, ""));
  if (raw.at(-1) === "")
    raw.pop();
  const conflicts = [];
  let side = null;
  let size = 0;
  let [start, middle] = [0, 0];
  let base;
  let isBroken = false;
  const lines = raw.map((line, index) => {
    const before = side;
    const marker = markerOf(line);
    if (marker.startsWith("<") && (!side || marker.length === size)) {
      isBroken ||= side !== null;
      [side, size, start, base] = ["current", marker.length, index, undefined];
    } else if (!side || marker.length !== size) {
      isBroken ||= !side && line.startsWith(`${marker} `) && marker.startsWith(">");
      return { text: line, side };
    } else if (marker.startsWith("|")) {
      if (!line.startsWith(`${marker} `))
        return { text: line, side };
      isBroken ||= side !== "current";
      [side, base] = ["base", index];
    } else if (marker.startsWith("=")) {
      isBroken ||= side === "incoming";
      [side, middle] = ["incoming", index];
    } else {
      if (side === "incoming")
        conflicts.push({ start, base, middle, end: index });
      else
        isBroken = true;
      side = null;
    }
    return { text: line, side: side ?? before, isMarker: true };
  });
  return { lines, conflicts: isBroken || side ? null : conflicts };
}
async function countMarkers(root, path, content) {
  const text = content.toString("latin1").replaceAll("\r", "");
  const found = markerLines(text);
  if (found.length === 0)
    return 0;
  const { current, incoming } = await listStages(root, path);
  const sides = await Promise.all([current, incoming].map(async (stage) => [
    stage,
    stage && stage.mode !== "160000" ? await readBlob(root, stage.oid) : undefined
  ]));
  const committed = await readSamples(root, sides);
  const tally = (lines) => lines.reduce((counts, line) => counts.set(line, (counts.get(line) ?? 0) + 1), new Map);
  const allowed = committed.map((side) => tally(markerLines(side)));
  const extra = [...tally(found)].map(([line, count]) => ({ line, count: Math.max(0, count - Math.max(0, ...allowed.map((side) => side.get(line) ?? 0))) }));
  const total = (start) => extra.reduce((sum, { line, count }) => sum + (line.startsWith(start) ? count : 0), 0);
  const lines = text.split(`
`);
  const added = readMarkers(text).conflicts?.filter(({ start, end }) => !committed.some((side) => side.includes(lines.slice(start, end + 1).join(`
`))));
  return Math.max(total("<"), total(">"), added?.length ?? 0);
}
async function resolveConflict(root, request) {
  const { path, id } = request;
  const status = await readStatus(root);
  const operation = await readOperation(root, status);
  if (operation?.id !== id)
    throw new ServiceError("STALE", "another conflict took the place of the one you looked at. Nothing was changed");
  if (await isOutside(root, path))
    throw new ServiceError("UNSUPPORTED", `${path} is behind a link that leads out of the repository. Nothing was changed`);
  if (request.choice === "merged")
    return writeMerged(root, request);
  const { choice, overwrites } = request;
  if (overwrites !== undefined) {
    const entry = status.conflicted.find((conflicted) => conflicted.path === path);
    if (!entry || (await describeConflicted(root, entry)).fingerprint !== overwrites) {
      throw new ServiceError("STALE", `${path} changed since you were asked. Nothing was changed`);
    }
  }
  const found = await readCase(root, path);
  if (choice === "resolved") {
    const isEmpty = found.kind === "submodule" && !await lstat4(join8(root, path, ".git")).catch(() => null);
    if (isEmpty)
      throw new ServiceError("UNSUPPORTED", `${path} is a submodule without its files. Run git submodule update --init there first`);
    return stageAsIs(root, path);
  }
  if (found.kind === "submodule")
    throw new ServiceError("UNSUPPORTED", `${path} is a submodule. Resolve it in a terminal`);
  if (found.kind === "gone") {
    if (overwrites === undefined)
      await refuseEdited(root, path);
    return remove(root, [path]);
  }
  if (found.kind === "renamed") {
    const kept = found[choice];
    const dropped = choice === "current" ? found.incoming : found.current;
    await refuseMarkers(root, kept);
    if (overwrites === undefined)
      for (const gone of [found.from, dropped])
        await refuseEdited(root, gone);
    await keep(root, kept, choice);
    return remove(root, [found.from, dropped]);
  }
  if (found.kind === "one-sided") {
    if (choice === found.side)
      return keep(root, path, choice);
    if (overwrites === undefined)
      await refuseEdited(root, path);
    return remove(root, [path]);
  }
  const { stages } = found;
  if (found.kind === "text") {
    const { content, conflicts, blobs } = await readMarked(root, path, stages, request.version);
    if (content && conflicts?.length) {
      await writeFile4(join8(root, path), joinParts(content, conflicts, conflicts.map(() => choice), blobs));
      await stage(root, path);
      return;
    }
  }
  if (overwrites === undefined && await isEdited(root, path, found.kind === "text", stages))
    throw edited(path);
  if (found.kind === "whole" || !stages.base) {
    await gitToEnd(root, ["checkout", choice === "current" ? "--ours" : "--theirs", "--", path]);
  } else {
    const merged = await mergeFile(root, stages, [choice === "current" ? "--ours" : "--theirs"]);
    const oid = await hash(root, merged, ["--no-filters"]);
    const content = await git(root, ["cat-file", "--filters", `--path=${path}`, oid]);
    const file = join8(root, path);
    const info = await lstat4(file).catch(() => null);
    if (info && !info.isFile())
      throw new ServiceError("UNSUPPORTED", `${path} is not a plain file. Resolve it in a terminal`);
    await writeFile4(file, content);
  }
  await stage(root, path);
}
var edited = (path) => new ServiceError("NEEDS_CONFIRM", `${path} was edited after the conflict`);
async function readMarked(root, path, stages, version) {
  const blobs = await readBlobs(root, stages);
  const { base, current, incoming } = stages;
  const samples = await readSamples(root, [[base, blobs.base], [current, blobs.current], [incoming, blobs.incoming]]);
  const file = join8(root, path);
  const info = await lstat4(file).catch(() => null);
  const content = info?.isFile() ? await readFile5(file) : null;
  if (version !== undefined && versionOf(content) !== version) {
    throw new ServiceError("STALE", `${path} changed since it was shown. Nothing was changed`);
  }
  const { conflicts } = content ? findConflicts(content.toString("latin1"), samples) : { conflicts: null };
  return { content, conflicts, blobs };
}
async function writeMerged(root, { path, version, parts }) {
  const found = await readCase(root, path);
  const file = join8(root, path);
  if (found.kind !== "text" || !(await lstat4(file).catch(() => null))?.isFile()) {
    throw new ServiceError("UNSUPPORTED", `${path} cannot be resolved conflict by conflict. Nothing was changed`);
  }
  const { content, conflicts, blobs } = await readMarked(root, path, found.stages, version);
  if (!content || content.length > MAX_BYTES)
    throw new ServiceError("STALE", `${path} changed since it was shown. Nothing was changed`);
  if (!conflicts)
    throw new ServiceError("UNSUPPORTED", `The conflict markers in ${path} do not pair up. Nothing was changed`);
  if (parts.length !== conflicts.length) {
    throw new ServiceError("BAD_REQUEST", `${path} has ${conflicts.length} conflicts, and ${parts.length} results were sent. Nothing was changed`);
  }
  const typed = parts.flatMap((part) => typeof part === "string" ? [] : [part.text]);
  if (typed.length > 0 && !isUtf8(content)) {
    throw new ServiceError("UNSUPPORTED", `${path} is not UTF-8, so typed text cannot go into it. Nothing was changed`);
  }
  if (typed.some((text) => text.split(`
`).some(isConflictEnd))) {
    throw new ServiceError("CONFLICTED", `The typed text of ${path} has a conflict marker line. Nothing was changed`);
  }
  await writeFile4(file, joinParts(content, conflicts, parts, blobs));
  await stage(root, path);
}
var BOM = Buffer.from("\uFEFF");
var hasBom = (bytes) => bytes?.subarray(0, BOM.length).equals(BOM) === true;
var withoutBom = (bytes) => hasBom(bytes) ? bytes.subarray(BOM.length) : bytes;
function joinParts(content, conflicts, parts, blobs) {
  const endsLine = (blob) => !blob?.length || blob.at(-1) === 10;
  const isLineEndedIn = { current: endsLine(blobs.current), incoming: endsLine(blobs.incoming) };
  let startsWithBom = false;
  const lines = [];
  for (let from = 0;from < content.length; ) {
    const newline = content.indexOf(10, from);
    const to = newline < 0 ? content.length : newline + 1;
    lines.push(content.subarray(from, to));
    from = to;
  }
  const crlf = lines.filter((line) => line.at(-2) === 13).length;
  const eol = crlf * 2 > lines.length ? `\r
` : `
`;
  const output = [];
  let next = 0;
  conflicts.forEach(({ start, base, middle, end }, index) => {
    const part = parts[index] ?? "current";
    let current = lines.slice(start + 1, base ?? middle);
    let incoming = lines.slice(middle + 1, end);
    const isFirst = start === 0 || hasBom(current[0]) || hasBom(incoming[0]);
    if (isFirst) {
      const isMarked = (side, blob) => side.length ? side.some(hasBom) : hasBom(blob);
      const marks = { current: isMarked(current, blobs.current), incoming: isMarked(incoming, blobs.incoming) };
      startsWithBom = part === "current" || part === "incoming" ? marks[part] : marks.current || marks.incoming;
      [current, incoming] = [current.map(withoutBom), incoming.map(withoutBom)];
    }
    let chosen;
    let isLineEnded;
    if (typeof part !== "string") {
      const lf = part.text.replace(/\r\n/g, `
`);
      const text = isFirst ? lf.replace(/^\uFEFF/gm, "") : lf;
      chosen = Buffer.from(text && `${text}
`.replaceAll(`
`, eol));
      isLineEnded = isLineEndedIn.current || isLineEndedIn.incoming;
    } else {
      chosen = Buffer.concat([...part === "incoming" ? [] : current, ...part === "current" ? [] : incoming]);
      const isIncomingLast = part === "incoming" || part === "both" && incoming.length > 0;
      isLineEnded = isLineEndedIn[isIncomingLast ? "incoming" : "current"];
    }
    if (!isLineEnded && end === lines.length - 1 && chosen.at(-1) === 10)
      chosen = chosen.subarray(0, chosen.at(-2) === 13 ? -2 : -1);
    output.push(...lines.slice(next, start), chosen);
    next = end + 1;
  });
  const joined = Buffer.concat([...output, ...lines.slice(next)]);
  return startsWithBom && !hasBom(joined) ? Buffer.concat([BOM, joined]) : joined;
}
async function mergeFile(root, stages, options) {
  const folder = await mkdtemp2(join8(tmpdir(), "git-plus-merge-"));
  try {
    for (const name of ["current", "base", "incoming"]) {
      const version = stages[name];
      await writeFile4(join8(folder, name), version ? await readBlob(root, version.oid) : "");
    }
    const files = ["current", "base", "incoming"].map((name) => join8(folder, name));
    const merge = (algorithm) => runGit(root, ["merge-file", "-p", ...algorithm, ...options, ...files]);
    const configured = (await runGit(root, ["config", "diff.algorithm"])).stdout.toString("utf8").trim().toLowerCase();
    const algorithm = configured === "default" ? "myers" : configured || "histogram";
    let result = await merge([`--diff-algorithm=${algorithm}`]);
    if (result.code === 129)
      result = await merge([]);
    const { code, stdout, stderr } = result;
    if (code > 127)
      throw new ServiceError("GIT_FAILED", "git merge-file failed", stderr);
    return stdout;
  } finally {
    await rm4(folder, { recursive: true, force: true });
  }
}
async function isEdited(root, path, isText, stages) {
  const content = await readOnDisk(root, path);
  if (!content)
    return true;
  const isLink = stages.current?.mode === "120000";
  const cleaned = await readBlob(root, await hash(root, content, isLink ? ["--no-filters"] : ["--path", path]));
  if (!isText)
    return stages.current === undefined || !cleaned.equals(await readBlob(root, stages.current.oid));
  const plain = (text) => text.toString("latin1").replace(/^([<|=>])\1{6,}( .*)?$/gm, "$1");
  return plain(cleaned) !== plain(await mergeFile(root, stages, []));
}
async function refuseEdited(root, path) {
  const content = await readOnDisk(root, path);
  if (!content)
    return;
  const { current, incoming } = await readStages(root, path);
  const version = current ?? incoming;
  const options = version?.mode === "120000" ? ["--no-filters"] : ["--path", path];
  if (await hash(root, content, options) !== version?.oid)
    throw edited(path);
}
async function keep(root, path, side) {
  if (!await readOnDisk(root, path))
    await gitToEnd(root, ["checkout", side === "current" ? "--ours" : "--theirs", "--", path]);
  await stageAsIs(root, path);
}
async function stageAsIs(root, path) {
  await refuseMarkers(root, path);
  await stage(root, path);
}
async function refuseMarkers(root, path) {
  const content = await readOnDisk(root, path);
  if (content && await countMarkers(root, path, content) > 0)
    throw new ServiceError("CONFLICTED", `${path} still has conflict markers`);
}
var stage = (root, path) => gitToEnd(root, ["update-index", "--add", "--remove", "--replace", "-z", "--stdin"], nulList([path]));
async function remove(root, paths) {
  await gitToEnd(root, ["rm", "-f", "-q", "--", ...paths]);
}

// src/service/state.ts
var MAX_FILES = 1e4;
var MAX_COUNTED_BYTES = 1024 * 1024;
var MAX_MARKED_BYTES = 5 * 1024 * 1024;
var MAX_REPOS = 40;
var SCAN_DEPTH = 2;
var REPOS_AT_ONCE = 4;
async function folderPath(folder) {
  try {
    return await realpath2(folder);
  } catch {
    throw new ServiceError("BAD_REQUEST", `the folder ${folder} does not exist`);
  }
}
async function findRoot(folder) {
  const { code, stdout, stderr } = await runGit(folder, ["rev-parse", "--show-toplevel"]);
  if (code === 0)
    return { kind: "root", root: resolve2(stdout.toString("utf8").replace(/\r?\n$/, "")) };
  if (stderr.includes("detected dubious ownership") || stderr.includes("unsafe repository ("))
    return { kind: "unsafe-repo", message: stderr.trim() };
  if (stderr.includes("not a git repository") || stderr.includes("must be run in a work tree"))
    return { kind: "no-repo" };
  throw new ServiceError("GIT_FAILED", `could not open the repository at ${folder}`, stderr);
}
async function requireRoot(folder) {
  const found = await findRoot(await folderPath(folder));
  if (found.kind !== "root")
    throw new ServiceError("NOT_A_REPO", `${folder} is not a usable Git repository`);
  return found.root;
}
async function initRepository({ folder, confirmed }) {
  const path = await folderPath(folder);
  const found = await findRoot(path);
  if (found.kind === "root" && found.root !== path && !confirmed) {
    throw new ServiceError("NEEDS_CONFIRM", `${path} is inside the repository at ${found.root}`, found.root);
  }
  await git(path, ["init"]);
  return { ok: true };
}
async function readState(folder, viewId) {
  const version = await gitVersion();
  if (version === null)
    return { kind: "no-git" };
  const [major = 0, minor = 0] = version.split(".").map(Number);
  if (major < 2 || major === 2 && minor < 30)
    return { kind: "old-git", version };
  const path = await folderPath(folder);
  const found = await findRoot(path);
  if (found.kind === "root")
    return readRepo(found.root, path, MAX_FILES, viewId);
  if (found.kind !== "no-repo")
    return found;
  const roots = await findRepositories(path);
  return roots.length > 0 ? readRepos(path, roots, viewId) : found;
}
async function findRepositories(folder, depth = 1) {
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
  const roots = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (roots.length > MAX_REPOS)
      break;
    if (!entry.isDirectory() || entry.name.startsWith(".") || entry.name === "node_modules")
      continue;
    const child = join9(folder, entry.name);
    const isRoot = await lstat5(join9(child, ".git")).then(() => true, () => false);
    if (isRoot)
      roots.push(child);
    else if (depth < SCAN_DEPTH)
      roots.push(...await findRepositories(child, depth + 1));
  }
  return roots;
}
async function readRepos(folder, found, viewId) {
  const roots = found.slice(0, MAX_REPOS);
  const limit = Math.floor(MAX_FILES / roots.length);
  const repos = [];
  const failed = [];
  for (let start = 0;start < roots.length; start += REPOS_AT_ONCE) {
    const read = roots.slice(start, start + REPOS_AT_ONCE).map((root) => readRepo(root, folder, limit, viewId).catch((error) => {
      if (!(error instanceof ServiceError))
        throw error;
      return { root, message: error.output?.trim() || error.message };
    }));
    for (const result of await Promise.all(read)) {
      if ("kind" in result)
        repos.push(result);
      else
        failed.push(result);
    }
  }
  return withRevision({ kind: "repos", folder, repos, failed, isCapped: found.length > roots.length });
}
function withRevision(answer) {
  return { ...answer, revision: createHash3("sha1").update(JSON.stringify(answer)).digest("hex") };
}
async function readRepo(root, folder, limit, viewId) {
  const [status, staged, unstaged, remotes, stashes, worktrees, allRefs] = await Promise.all([
    readStatus(root),
    readNumstat(root, ["--cached"]),
    readNumstat(root, []).catch((error) => {
      if (error instanceof ServiceError)
        return new Map;
      throw error;
    }),
    git(root, ["remote"]),
    git(root, ["stash", "list"]),
    readWorktrees(root),
    git(root, ["for-each-ref", "--format=%(objectname) %(refname)", "refs/heads", "refs/remotes", "refs/tags"])
  ]);
  const refs = await readRefs(root, status.branch);
  const [undo, operation] = await Promise.all([readUndo(root), readOperation(root, status)]);
  const conflicted = status.conflicted.slice(0, limit);
  const shownStaged = status.staged.slice(0, limit - conflicted.length);
  const shownUnstaged = status.unstaged.slice(0, limit - conflicted.length - shownStaged.length);
  const paused = autoFetchPause(root);
  const answer = {
    kind: "repo",
    root,
    folder,
    head: { branch: status.branch, oid: status.oid },
    defaultBranch: refs.defaultBranch,
    upstream: status.counts && refs.upstream ? { ...refs.upstream, ...status.counts } : null,
    remotes: lines2(remotes),
    worktrees,
    staged: shownStaged.map((entry) => ({ ...entry, ...staged.get(entry.path) })),
    unstaged: await describeUnstaged(root, shownUnstaged, unstaged),
    conflicted: await Promise.all(conflicted.map((entry) => describeConflicted(root, entry))),
    hidden: status.conflicted.length + status.staged.length + status.unstaged.length - conflicted.length - shownStaged.length - shownUnstaged.length,
    stashCount: lines2(stashes).length,
    refs: sha1(allRefs),
    operation,
    job: latestJob(root),
    undo: undo?.viewId === viewId ? { id: undo.id, path: undo.path } : null,
    cleanup: operation || isJobAtWork(root) ? null : await readLastEdit(root, status),
    ...paused ? { autoFetchPause: paused } : {}
  };
  return withRevision(answer);
}
async function gitVersion() {
  try {
    const output = await git(process.cwd(), ["--version"]);
    return /\d+\.\d+(\.\d+)?/.exec(output.toString("utf8"))?.[0] ?? "0";
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return null;
    throw error;
  }
}
function lines2(output) {
  return output.toString("utf8").split(`
`).filter(Boolean);
}
async function readStatus(root) {
  const items = nulItems(await git(root, [
    "-c",
    "status.renames=true",
    "status",
    "--porcelain=v2",
    "-z",
    "--branch",
    "--untracked-files=all",
    "--find-renames"
  ]));
  const status = { oid: null, branch: null, counts: null, staged: [], unstaged: [], conflicted: [] };
  const entry = (path, code, fingerprint, isSubmodule, origPath) => ({
    path,
    ...code === "R" && origPath ? { origPath } : {},
    status: code === "M" || code === "D" || code === "R" || code === "T" ? code : "A",
    kind: isSubmodule ? "submodule" : "file",
    additions: null,
    deletions: null,
    fingerprint
  });
  for (let index = 0;index < items.length; index += 1) {
    const item = items[index] ?? "";
    const fields = item.split(" ");
    const [type, xy = "", sub = ""] = fields;
    if (type === "#") {
      const [, name, value = "", behind = ""] = fields;
      if (name === "branch.oid" && value !== "(initial)")
        status.oid = value;
      if (name === "branch.head" && value !== "(detached)")
        status.branch = value;
      if (name === "branch.ab")
        status.counts = { ahead: Number(value), behind: -Number(behind) };
    } else if (type === "?") {
      const path = item.slice(2);
      const isNested = path.endsWith("/");
      status.unstaged.push({
        path: isNested ? path.slice(0, -1) : path,
        status: "?",
        kind: isNested ? "nested" : "file",
        additions: null,
        deletions: null,
        fingerprint: ""
      });
    } else if (type === "u") {
      status.conflicted.push({ path: fields.slice(10).join(" "), code: xy, fingerprint: fields.slice(3, 10).join(":") });
    } else if (type === "1" || type === "2") {
      const [x = ".", y = "."] = xy;
      const headOid = fields[6] ?? "";
      const indexOid = fields[7] ?? "";
      const path = fields.slice(type === "1" ? 8 : 9).join(" ");
      const origPath = type === "2" ? items[index += 1] : undefined;
      const isSubmodule = sub.startsWith("S");
      if (x !== ".")
        status.staged.push(entry(path, x, `${headOid}:${indexOid}`, isSubmodule, origPath));
      if (y !== ".")
        status.unstaged.push(entry(path, y, indexOid, isSubmodule, origPath));
    }
  }
  return status;
}
async function readNumstat(root, cached) {
  const items = nulItems(await git(root, ["diff", ...cached, "--numstat", "-z", "-M", "--no-ext-diff", "--no-textconv"]));
  const counts = new Map;
  for (let index = 0;index < items.length; index += 1) {
    const [additions, deletions, ...rest] = (items[index] ?? "").split("\t");
    let path = rest.join("\t");
    if (path === "")
      path = items[index += 2] ?? "";
    counts.set(path, {
      additions: additions === "-" ? null : Number(additions),
      deletions: deletions === "-" ? null : Number(deletions)
    });
  }
  return counts;
}
var untrackedCounts = new Map;
async function countLines(file, fingerprint) {
  const known = untrackedCounts.get(file);
  if (known?.fingerprint === fingerprint)
    return known.additions;
  const info = await lstat5(file);
  let additions = null;
  if (info.isSymbolicLink()) {
    additions = 1;
  } else if (info.size <= MAX_COUNTED_BYTES) {
    const content = await readFile6(file);
    if (!isBinary(content)) {
      additions = content.reduce((count, byte) => count + (byte === 10 ? 1 : 0), 0);
      if (content.length > 0 && content.at(-1) !== 10)
        additions += 1;
    }
  }
  untrackedCounts.set(file, { fingerprint, additions });
  return additions;
}
function isBinary(content) {
  return content.subarray(0, 8000).includes(0);
}
async function describeUnstaged(root, entries, counts) {
  const described = [];
  for (const entry of entries) {
    const file = join9(root, entry.path);
    const info = await lstat5(file).catch(() => null);
    let stamp = info ? `${info.mtimeMs}:${info.size}` : "gone";
    if (entry.kind === "submodule" && info?.isDirectory()) {
      stamp += `:${(await runGit(file, ["rev-parse", "HEAD"])).stdout.toString("utf8").trim()}`;
    }
    const fingerprint = entry.fingerprint ? `${entry.fingerprint}:${stamp}` : stamp;
    if (entry.status !== "?") {
      described.push({ ...entry, ...counts.get(entry.path), fingerprint });
    } else if (entry.kind === "nested" || stamp === "gone") {
      described.push({ ...entry, fingerprint });
    } else {
      const additions = await countLines(file, fingerprint).catch(() => null);
      described.push({ ...entry, additions, deletions: 0, fingerprint });
    }
  }
  return described;
}
var markerCounts = new Map;
async function describeConflicted(root, entry) {
  const file = join9(root, entry.path);
  const info = await lstat5(file).catch(() => null);
  const fingerprint = `${entry.fingerprint}:${info ? `${info.mtimeMs}:${info.size}` : "gone"}`;
  let known = markerCounts.get(file);
  if (known?.fingerprint !== fingerprint) {
    const content = info?.isFile() && info.size <= MAX_MARKED_BYTES ? await readFile6(file).catch(() => null) : null;
    known = { fingerprint, markers: content && !isBinary(content) ? await countMarkers(root, entry.path, content) : null };
    markerCounts.set(file, known);
  }
  return { ...entry, ...known };
}
function parseWorktrees(output) {
  const worktrees = [];
  let isFirst = true;
  for (const block of output.split(/\r?\n\r?\n/)) {
    if (block.trim() === "")
      continue;
    const isMain = isFirst;
    isFirst = false;
    const fields = new Map(block.split(/\r?\n/).map((line) => {
      const space = line.indexOf(" ");
      return space < 0 ? [line, ""] : [line.slice(0, space), line.slice(space + 1)];
    }));
    const path = fields.get("worktree");
    if (!path || fields.has("bare"))
      continue;
    worktrees.push({
      path: resolve2(path),
      branch: fields.get("branch")?.replace("refs/heads/", "") ?? null,
      isMain,
      isPrunable: fields.has("prunable"),
      isLocked: fields.has("locked")
    });
  }
  return worktrees;
}
async function readWorktrees(root) {
  const output = (await git(root, ["worktree", "list", "--porcelain"])).toString("utf8");
  const worktrees = [];
  for (const { path, branch, isMain, isPrunable } of parseWorktrees(output)) {
    if (isPrunable)
      continue;
    const exists = await stat2(join9(path, ".git")).then(() => true, () => false);
    if (exists)
      worktrees.push({ path, branch, isMain });
  }
  return worktrees;
}
async function deleteWorktree(root, { path }) {
  const output = (await git(root, ["worktree", "list", "--porcelain"])).toString("utf8");
  const worktrees = parseWorktrees(output);
  const target = resolve2(path);
  const entry = worktrees.find((worktree) => resolve2(worktree.path) === target);
  if (!entry)
    throw new ServiceError("STALE", `${path} is not a worktree of this repository`);
  if (entry.isMain)
    throw new ServiceError("BAD_REQUEST", "the main worktree cannot be deleted");
  if (entry.isLocked)
    throw new ServiceError("UNSUPPORTED", `${entry.path} is locked. Unlock it first`);
  const cwd = resolve2(root) === target ? worktrees.find((worktree) => worktree.path !== target && !worktree.isPrunable)?.path ?? root : root;
  await git(cwd, ["worktree", "remove", "--force", entry.path]);
}
async function readRefs(root, branch) {
  const current = branch === null ? null : `refs/heads/${branch}`;
  const output = await git(root, [
    "for-each-ref",
    "--format=%(refname)%00%(symref)%00%(upstream:remotename)%00%(upstream:remoteref)",
    ...current ? [current] : [],
    "refs/remotes/origin/HEAD",
    "refs/heads/main",
    "refs/heads/master"
  ]);
  const refs = new Map(lines2(output).map((line) => {
    const [name = "", symref = "", remote = "", remoteRef = ""] = line.split("\x00");
    return [name, { symref, remote, remoteRef }];
  }));
  const tracked = current ? refs.get(current) : undefined;
  const upstream = tracked && tracked.remote && tracked.remote !== "." ? { remote: tracked.remote, branch: tracked.remoteRef.replace("refs/heads/", "") } : null;
  const originHead = refs.get("refs/remotes/origin/HEAD")?.symref.replace("refs/remotes/origin/", "");
  const defaultBranch = originHead || (refs.has("refs/heads/main") ? "main" : refs.has("refs/heads/master") ? "master" : null);
  return { upstream, defaultBranch };
}
async function readMoves(root, ref) {
  const { stdout } = await runGit(root, ["log", "-g", "--no-show-signature", "--format=%H %gs", ref, "--"]);
  return lines2(stdout).map((line) => ({ oid: line.slice(0, line.indexOf(" ")), what: line.slice(line.indexOf(" ") + 1) }));
}
async function madeFrom(root, branch) {
  const first = (await readMoves(root, `refs/heads/${branch}`)).at(-1);
  const start = /^branch: Created from (.+)$/.exec(first?.what ?? "")?.[1];
  if (start !== "HEAD")
    return start ?? null;
  const move = (await readMoves(root, "HEAD")).findLast(({ oid, what }) => oid === first?.oid && what.endsWith(` to ${branch}`));
  return /^checkout: moving from (\S+) to /.exec(move?.what ?? "")?.[1] ?? null;
}
async function copyOf(root, name) {
  const short = name.replace(/^(refs\/heads\/|refs\/remotes\/origin\/|origin\/)/, "");
  for (const candidate of [`refs/remotes/origin/${short}`, `refs/heads/${short}`, name]) {
    const ref = await branchRef(root, candidate);
    if (ref)
      return ref;
  }
  return null;
}
async function defaultBase(root, branch) {
  const { defaultBranch } = await readRefs(root, branch);
  if (branch !== null && branch === defaultBranch)
    return branchRef(root, `${branch}@{upstream}`);
  const names = [branch === null ? null : await madeFrom(root, branch), defaultBranch];
  const refs = [];
  for (const name of names) {
    const ref = name ? await copyOf(root, name) : null;
    if (ref && !refs.includes(ref) && ref.replace(/^refs\/(heads|remotes\/[^/]+)\//, "") !== branch)
      refs.push(ref);
  }
  if (refs.length < 2)
    return refs[0] ?? null;
  const count = async (ref) => Number((await git(root, ["rev-list", "--count", `${ref}..HEAD`])).toString("utf8"));
  const [parent = 0, other = 0] = await Promise.all(refs.map(count));
  return (other < parent ? refs[1] : refs[0]) ?? null;
}

// src/service/diff.ts
var MAX_SIDE_BYTES = 5 * 1024 * 1024;
var MAX_ANSWER_BYTES = 7500000;
var MAX_CHANGED_LINES = 3000;
var SUBMODULE_MODE = "160000";
var MAX_IMAGE_BYTES = 5500000;
var IMAGE_TYPES = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon"
};
var imageType = (path) => IMAGE_TYPES[extname(path).toLowerCase()];
var imageSide = (type, content) => ({ url: `data:${type};base64,${content.toString("base64")}`, bytes: content.length });
async function readDiff(request) {
  const root = await requireRoot(request.repo);
  const answer = request.group === "unstaged" && await isUntracked(root, request.path) ? await untrackedDiff(join10(root, request.path), request.force) : await trackedDiff(root, request);
  return deliverable(answer);
}
function deliverable(answer) {
  return Buffer.byteLength(JSON.stringify(answer)) > MAX_ANSWER_BYTES ? { kind: "too-large" } : answer;
}
async function isUntracked(root, path) {
  const output = await git(root, ["ls-files", "-z", "--others", "--exclude-standard", "--", path]);
  return nulItems(output).includes(path);
}
async function readWorktreeFile(file) {
  const info = await lstat6(file);
  return info.isSymbolicLink() ? Buffer.from(await readlink(file)) : readFile7(file);
}
async function untrackedDiff(file, force) {
  if ((await lstat6(file)).size > MAX_SIDE_BYTES)
    return { kind: "too-large" };
  const content = await readWorktreeFile(file);
  if (isBinary(content)) {
    const type = imageType(file);
    return { kind: "binary", bytes: content.length, ...type ? { images: { old: null, new: imageSide(type, content) } } : {} };
  }
  const lines = content.toString("utf8").split(`
`);
  const hasFinalNewline = lines.at(-1) === "";
  if (hasFinalNewline)
    lines.pop();
  if (lines.length > MAX_CHANGED_LINES && !force)
    return { kind: "large", changedLines: lines.length };
  const rows = lines.map((line, index) => ({
    type: "new",
    newNo: index + 1,
    text: line.replace(/\r$/, ""),
    block: 0,
    ...!hasFinalNewline && index === lines.length - 1 ? { noNewline: true } : {}
  }));
  return { kind: "text", version: { old: null, new: sha1(content) }, rows };
}
var isNoOid = (oid) => /^0+$/.test(oid);
function trackedDiff(root, { group, ...file }) {
  return group === "staged" ? compare(root, ["--cached"], file, false) : compare(root, [], file, true);
}
async function diffCommits(root, sides, file) {
  return deliverable(await compare(root, sides, file, false));
}
async function compare(root, sides, { path, origPath, force, ignoreWhitespace }, isOnDisk, env) {
  const paths = origPath ? [origPath, path] : [path];
  const diff = (...options) => git(root, [
    "-c",
    "diff.suppressBlankEmpty=false",
    "diff",
    ...sides,
    ...options,
    "-M",
    "--no-ext-diff",
    "--no-textconv",
    "--no-color",
    "--submodule=short",
    "--",
    ...paths
  ], undefined, env);
  const change = parseChange(nulItems(await diff("--raw", "--numstat", "-z", "--no-abbrev")), path);
  if (!change)
    return { kind: "text", version: { old: null, new: "0".repeat(40) }, rows: [] };
  const { oldMode, newMode, oldOid, newOid, status, added, deleted, sections } = change;
  const patch = async (...options) => (await diff("-U1000000", ...options)).toString("utf8").split(/^(?=diff --git )/m).slice(...sections).join("");
  if (oldMode === SUBMODULE_MODE || newMode === SUBMODULE_MODE) {
    const text = await patch();
    const commit = (sign) => new RegExp(`^\\${sign}Subproject commit ([0-9a-f]{7})`, "m").exec(text)?.[1] ?? "";
    return { kind: "submodule", from: commit("-"), to: commit("+") };
  }
  const file = join10(root, path);
  const isDeleted = status === "D";
  const blobSize = async (oid) => isNoOid(oid) ? 0 : Number((await git(root, ["cat-file", "-s", oid])).toString("utf8"));
  const newBytes = !isOnDisk ? await blobSize(newOid) : isDeleted ? 0 : (await lstat6(file)).size;
  if (added === "-") {
    const oldBytes = await blobSize(oldOid);
    const bytes = isDeleted ? oldBytes : newBytes;
    const type = imageType(path);
    if (!type || oldBytes + newBytes > MAX_IMAGE_BYTES)
      return { kind: "binary", bytes };
    const readBlob = async (oid) => isNoOid(oid) ? null : imageSide(type, await git(root, ["cat-file", "blob", oid]));
    const images = {
      old: await readBlob(oldOid),
      new: isOnDisk && !isDeleted ? imageSide(type, await readWorktreeFile(file)) : await readBlob(newOid)
    };
    return { kind: "binary", bytes, images };
  }
  if (status === "M" && oldMode !== newMode && added === "0" && deleted === "0") {
    return { kind: "mode", from: oldMode, to: newMode };
  }
  if (newBytes > MAX_SIDE_BYTES || await blobSize(oldOid) > MAX_SIDE_BYTES)
    return { kind: "too-large" };
  const changedLines = Number(added) + Number(deleted);
  if (changedLines > MAX_CHANGED_LINES && !force)
    return { kind: "large", changedLines };
  const newVersion = !isOnDisk || isDeleted ? newOid : sha1(await readWorktreeFile(file));
  const text = await patch(...ignoreWhitespace ? ["-w"] : []);
  const rows = parseRows(text);
  return {
    kind: "text",
    ...ignoreWhitespace && rows.length === 0 && (added !== "0" || deleted !== "0") ? { isWhitespaceOnly: true } : {},
    ...status === "R" && origPath ? { renamedFrom: origPath } : {},
    lineEndings: lineEndingChange(text),
    version: { old: isNoOid(oldOid) ? null : oldOid, new: newVersion },
    rows
  };
}
function lineEndingChange(patch) {
  const lines = patch.split(`
`);
  const removed = new Set(lines.filter((line) => line.startsWith("-")).map((line) => line.slice(1)));
  const added = lines.filter((line) => line.startsWith("+")).map((line) => line.slice(1));
  if (added.some((line) => removed.has(`${line}\r`)))
    return "CRLF to LF";
  if (added.some((line) => line.endsWith("\r") && removed.has(line.slice(0, -1))))
    return "LF to CRLF";
  return;
}
function parseChange(items, path) {
  let raw;
  let counts;
  let section = 0;
  let sections = [0, 0];
  for (let index = 0;index < items.length; index += 1) {
    const item = items[index] ?? "";
    if (item.startsWith(":")) {
      const fields = item.slice(1).split(" ");
      const pathCount = /^[RC]/.test(fields[4] ?? "") ? 2 : 1;
      index += pathCount;
      const next = section + (fields[4] === "T" ? 2 : 1);
      if (items[index] === path) {
        raw = fields;
        sections = [section, next];
      }
      section = next;
    } else {
      const [added = "", deleted = "", ...rest] = item.split("\t");
      let name = rest.join("\t");
      if (name === "")
        name = items[index += 2] ?? "";
      if (name === path)
        counts = [added, deleted];
    }
  }
  if (!raw)
    return null;
  const [oldMode = "", newMode = "", oldOid = "", newOid = "", status = ""] = raw;
  const [added = "0", deleted = "0"] = counts ?? [];
  return { oldMode, newMode, oldOid, newOid, status: status.charAt(0), added, deleted, sections };
}
function parseRows(patch) {
  const rows = [];
  let oldNo = 0;
  let newNo = 0;
  let block = -1;
  let isInHunk = false;
  let isInBlock = false;
  for (const line of patch.split(`
`)) {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
    if (header) {
      oldNo = Number(header[1]);
      newNo = Number(header[2]);
      isInHunk = true;
      continue;
    }
    if (line.startsWith("diff --git "))
      isInHunk = false;
    if (!isInHunk || line === "")
      continue;
    const sign = line.charAt(0);
    if (sign === "\\") {
      const last = rows.at(-1);
      if (last)
        last.noNewline = true;
      continue;
    }
    const text = line.slice(1).replace(/\r$/, "");
    if (sign === " ") {
      isInBlock = false;
      rows.push({ type: "same", oldNo: oldNo++, newNo: newNo++, text });
      continue;
    }
    if (!isInBlock)
      block += 1;
    isInBlock = true;
    rows.push(sign === "-" ? { type: "old", oldNo: oldNo++, text, block } : { type: "new", newNo: newNo++, text, block });
  }
  return rows;
}
async function emptyTree(root) {
  return (await git(root, ["hash-object", "-t", "tree", "--stdin"], "")).toString("utf8").trim();
}
async function readChangedFiles(root, sides, env) {
  const read = async (formats) => parseFiles(nulItems(await git(root, ["diff", ...formats, "-z", "-M", "--no-ext-diff", "--no-textconv", ...sides, "--"], undefined, env)), formats.includes("--numstat"));
  return read(["--raw", "--numstat"]).catch((error) => {
    if (sides.length === 2 || !(error instanceof ServiceError))
      throw error;
    return read(["--raw"]);
  });
}
function parseFiles(items, isCounted) {
  const files = [];
  const counts = new Map;
  for (let index = 0;index < items.length; index += 1) {
    const item = items[index] ?? "";
    if (item.startsWith(":")) {
      const code = item.split(" ")[4]?.charAt(0) ?? "";
      const from = items[index += 1] ?? "";
      const path = code === "R" ? items[index += 1] ?? "" : from;
      files.push({ path, ...code === "R" ? { origPath: from } : {}, status: statusOf(code), additions: null, deletions: null });
      continue;
    }
    const [additions = "", deletions = "", ...rest] = item.split("\t");
    let name = rest.join("\t");
    if (name === "")
      name = items[index += 2] ?? "";
    counts.set(name, [additions, deletions]);
  }
  if (!isCounted)
    return files;
  return files.flatMap((file) => {
    const count = counts.get(file.path);
    if (!count)
      return [];
    const [additions, deletions] = count;
    return [additions === "-" ? file : { ...file, additions: Number(additions), deletions: Number(deletions) }];
  });
}
function statusOf(code) {
  return code === "M" || code === "D" || code === "R" || code === "T" ? code : "A";
}

// src/service/blame.ts
async function readBlame(root, { path, oid }) {
  const size = oid ? await blobSize(root, oid, path) : await fileSize(join11(root, path));
  if (size === null)
    return { kind: "not-a-file" };
  if (size > MAX_SIDE_BYTES)
    return { kind: "too-large" };
  const args = ["-c", "core.quotePath=false", "blame", "--porcelain", "--no-textconv"];
  const output = await git(root, [...args, ...oid ? [oid] : [], "--", path]);
  const answer = parseBlame(output.toString("utf8"));
  if (isBinary(Buffer.from(answer.lines.slice(0, 100).map(({ text }) => text).join(`
`))))
    return { kind: "binary", bytes: size };
  return Buffer.byteLength(JSON.stringify(answer)) > MAX_ANSWER_BYTES ? { kind: "too-large" } : answer;
}
async function fileSize(file) {
  const info = await lstat7(file).catch(() => null);
  if (info?.isDirectory())
    return null;
  return info?.size ?? 0;
}
async function blobSize(root, oid, path) {
  const [, type, , size] = (await git(root, ["ls-tree", "-z", "-l", oid, "--", path])).toString("utf8").split(/\s+/);
  return type === "blob" ? Number(size) : null;
}
var ESCAPES = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13 };
function unquote(name) {
  if (!name.startsWith('"'))
    return name;
  const parts = name.slice(1, -1).match(/\\[0-7]{3}|\\.|[^\\]+/g) ?? [];
  return Buffer.concat(parts.map((part) => {
    if (!part.startsWith("\\"))
      return Buffer.from(part);
    const code = part.slice(1);
    return Buffer.from([code.length === 3 ? Number.parseInt(code, 8) : ESCAPES[code] ?? code.charCodeAt(0)]);
  })).toString("utf8");
}
function parseBlame(output) {
  const commits = [];
  const lines = [];
  const latest = new Map;
  let oid = "";
  let fields = new Map;
  for (const line of output.split(`
`)) {
    if (line.startsWith("\t")) {
      const known = latest.get(oid);
      const filename = fields.get("filename");
      if (filename !== undefined) {
        const seen = known === undefined ? undefined : commits[known];
        const previous = fields.get("previous");
        latest.set(oid, commits.length);
        commits.push({
          oid: /^0+$/.test(oid) ? null : oid,
          author: fields.get("author") ?? seen?.author ?? "",
          time: fields.has("author-time") ? Number(fields.get("author-time")) : seen?.time ?? 0,
          subject: fields.get("summary") ?? seen?.subject ?? "",
          path: unquote(filename),
          ...previous ? { previousPath: unquote(previous.slice(previous.indexOf(" ") + 1)) } : {}
        });
      }
      lines.push({ text: line.slice(1).replace(/\r$/, ""), commit: latest.get(oid) ?? 0 });
      fields = new Map;
      oid = "";
    } else if (!oid) {
      oid = line.slice(0, line.indexOf(" "));
    } else {
      const space = line.indexOf(" ");
      fields.set(line.slice(0, space), line.slice(space + 1));
    }
  }
  return { kind: "text", commits, lines };
}

// src/service/sync.ts
import { existsSync as existsSync4 } from "node:fs";
import { resolve as resolve3 } from "node:path";
import { spawn as spawn3 } from "node:child_process";
var MAX_PREVIEW = 100;
async function requireBranchName(root, name) {
  const { code } = await runGit(root, ["check-ref-format", `refs/heads/${name}`]);
  if (code !== 0 || name.startsWith("-") || name === "HEAD")
    throw new ServiceError("BAD_REQUEST", `${name} is not a valid branch name`);
  return name;
}
async function readRemotes(root) {
  return (await git(root, ["remote"])).toString("utf8").split(`
`).filter(Boolean);
}
async function requireRemote(root, name) {
  if (!(await readRemotes(root)).includes(name))
    throw new ServiceError("BAD_REQUEST", `there is no remote named ${name}`);
  return name;
}
async function requireCheckedOut(root, branch) {
  if ((await readStatus(root)).branch !== branch)
    throw new ServiceError("STALE", `${branch} is no longer checked out`);
}
function startSync(root, request) {
  return startJob(root, { jobId: request.jobId, kind: request.action, ...request.action === "update" ? { branch: request.branch } : {} }, async () => {
    if (!["fetch", "unshallow", "delete-remote"].includes(request.action))
      await refuseDuringOperation(root);
    if (request.action === "update")
      return prepareUpdate(root, request);
    const args = await commandFor(root, request);
    return async (run) => {
      await stopAutoFetch();
      const { isDone, stdout, output } = await run(args);
      if (!isDone)
        return { error: failureOf2(request.action, stdout, output) };
      resumeAutoFetch(root);
      return request.action === "preview" ? { result: await readReplaced(root, request.branch) } : {};
    };
  });
}
async function commandFor(root, request) {
  if (request.action === "fetch")
    return ["fetch", "--all"];
  if (request.action === "unshallow")
    return ["fetch", "--unshallow"];
  if (request.action === "pull" || request.action === "pull-rebase") {
    await requireCheckedOut(root, request.branch);
    if (request.action === "pull-rebase")
      return ["pull", "--rebase"];
    return ["pull", "--no-edit", ...await hasPullSettings(root, request.branch) ? [] : ["--no-rebase"]];
  }
  const remote = await requireRemote(root, request.remote);
  if (request.action === "publish")
    return ["push", "--porcelain", "-u", remote, await localBranch(root, request.branch)];
  const target = `refs/heads/${await requireBranchName(root, request.target)}`;
  if (request.action === "preview") {
    await localBranch(root, request.branch);
    return ["fetch", remote, target];
  }
  const lease = "remoteOid" in request ? [`--force-with-lease=${target}:${request.remoteOid}`] : [];
  if (request.action === "delete-remote")
    return ["push", "--porcelain", ...lease, remote, `:${target}`];
  if (request.action === "force")
    return ["push", "--porcelain", ...lease, remote, `${request.oid}:${target}`];
  if (request.target !== request.branch && !request.confirmed) {
    throw new ServiceError("NEEDS_CONFIRM", `${request.branch} would be pushed to ${remote}/${request.target}`);
  }
  return ["push", "--porcelain", remote, `${await localBranch(root, request.branch)}:${target}`];
}
async function localBranch(root, name) {
  return `refs/heads/${await requireBranchName(root, name)}`;
}
async function hasPullSettings(root, branch) {
  for (const name of ["pull.rebase", "pull.ff", `branch.${branch}.rebase`]) {
    if ((await runGit(root, ["config", "--get", name])).code === 0)
      return true;
  }
  return false;
}
function failureOf2(action, stdout, output) {
  const message = `git ${["fetch", "unshallow", "preview", "update"].includes(action) ? "fetch" : action.startsWith("pull") ? "pull" : "push"} failed`;
  if (AUTH_FAILED.test(output))
    return { code: "AUTH", message, output };
  if (/^!\t.*\t\[rejected\]/m.test(stdout))
    return { code: "REJECTED", message, output };
  return { code: "GIT_FAILED", message, output };
}
function updateError(message, output = "") {
  return { error: { code: "GIT_FAILED", message, output } };
}
async function readBranchUpstream(root, branch) {
  const output = (await git(root, [
    "for-each-ref",
    "--format=%(upstream:remotename)%00%(upstream:remoteref)%00%(upstream)",
    `refs/heads/${branch}`
  ])).toString("utf8").replace(/\r?\n$/, "");
  const [remote = "", remoteRef = "", trackingRef = ""] = output.split("\x00");
  if (!remote || remote === "." || !remoteRef.startsWith("refs/heads/") || !trackingRef.startsWith("refs/remotes/"))
    return null;
  return { remote, remoteRef, trackingRef };
}
async function worktreesWithBranch(root, branch) {
  const output = (await git(root, ["worktree", "list", "--porcelain"])).toString("utf8");
  return parseWorktrees(output).filter((entry) => entry.branch === branch).map(({ path }) => path);
}
async function commitOrNull(root, ref) {
  try {
    return await commitOf(root, ref);
  } catch (error) {
    if (error instanceof ServiceError && error.code === "BAD_REQUEST")
      return null;
    throw error;
  }
}
async function isAncestor(root, older, newer) {
  const { code, stderr } = await runGit(root, ["merge-base", "--is-ancestor", older, newer]);
  if (code === 0)
    return true;
  if (code === 1)
    return false;
  throw new ServiceError("GIT_FAILED", "git merge-base failed", stderr);
}
async function commitCount(root, range) {
  const { code, stdout, stderr } = await runGit(root, ["rev-list", "--count", range]);
  if (code !== 0)
    throw new ServiceError("GIT_FAILED", "git rev-list failed", stderr);
  return Number(stdout.toString("utf8").trim());
}
async function prepareUpdate(root, request) {
  const branch = await requireBranchName(root, request.branch);
  const remote = await requireRemote(root, request.remote);
  const upstream = await requireBranchName(root, request.upstream);
  if ((await readStatus(root)).branch === branch)
    throw new ServiceError("STALE", `${branch} is now checked out`);
  if (!await commitOrNull(root, `refs/heads/${branch}`))
    throw new ServiceError("STALE", `${branch} no longer exists`);
  const found = await readBranchUpstream(root, branch);
  if (!found || found.remote !== remote || found.remoteRef !== `refs/heads/${upstream}`) {
    throw new ServiceError("STALE", `${branch} now tracks a different branch`);
  }
  return async (run) => {
    await stopAutoFetch();
    const fetched = await run(["fetch", remote, `+${found.remoteRef}:${found.trackingRef}`]);
    if (!fetched.isDone)
      return { error: failureOf2("update", fetched.stdout, fetched.output) };
    resumeAutoFetch(root);
    if ((await readStatus(root)).branch === branch)
      return updateError(`${branch} is now checked out`);
    const after = await readBranchUpstream(root, branch);
    if (!after || after.remote !== remote || after.remoteRef !== found.remoteRef || after.trackingRef !== found.trackingRef) {
      return updateError(`${branch} now tracks a different branch`);
    }
    const localTip = await commitOrNull(root, `refs/heads/${branch}`);
    if (!localTip)
      return updateError(`${branch} no longer exists`);
    const remoteTip = await commitOrNull(root, found.trackingRef);
    if (!remoteTip)
      return updateError(`${remote}/${upstream} no longer exists`);
    if (localTip === remoteTip)
      return { update: { outcome: "up-to-date", behind: 0, ahead: 0 } };
    if (await isAncestor(root, localTip, remoteTip)) {
      const behind = await commitCount(root, `${localTip}..${remoteTip}`);
      const worktrees = await worktreesWithBranch(root, branch);
      if (worktrees.some((path) => resolve3(path) === resolve3(root)))
        return updateError(`${branch} is now checked out`);
      if (worktrees.length > 1) {
        return { update: { outcome: "blocked", behind, ahead: 0, worktrees, blockedBy: "multiple" } };
      }
      const [tree] = worktrees;
      if (!tree) {
        const updated = await run([
          "update-ref",
          "-m",
          `Git+ update ${branch} to ${remote}/${upstream}`,
          `refs/heads/${branch}`,
          remoteTip,
          localTip
        ]);
        if (!updated.isDone)
          return updateError("git update-ref failed", updated.output);
        return { update: { outcome: "updated", behind, ahead: 0 } };
      }
      if (!existsSync4(tree))
        return updateError(`${branch} is checked out in ${tree}, which no longer exists`);
      const treeStatus = await readStatus(tree);
      const operation = await readOperation(tree, treeStatus);
      const hasChanges = treeStatus.staged.length > 0 || treeStatus.conflicted.length > 0 || treeStatus.unstaged.some(({ status }) => status !== "?");
      if (operation || hasChanges) {
        return {
          update: {
            outcome: "blocked",
            behind,
            ahead: 0,
            worktrees: [tree],
            blockedBy: operation ? "operation" : "changes"
          }
        };
      }
      const merged = await run(["-C", tree, "merge", "--ff-only", remoteTip]);
      if (!merged.isDone)
        return updateError("git merge failed", merged.output);
      return { update: { outcome: "updated", behind, ahead: 0, worktrees: [tree] } };
    }
    if (await isAncestor(root, remoteTip, localTip)) {
      const ahead = await commitCount(root, `${remoteTip}..${localTip}`);
      return { update: { outcome: "up-to-date", behind: 0, ahead } };
    }
    const behind = await commitCount(root, `${localTip}..${remoteTip}`);
    const ahead = await commitCount(root, `${remoteTip}..${localTip}`);
    const worktrees = await worktreesWithBranch(root, branch);
    return { update: { outcome: "diverged", behind, ahead, ...worktrees.length > 0 ? { worktrees } : {} } };
  };
}
async function readReplaced(root, branch) {
  const remoteOid = (await git(root, ["rev-parse", "--verify", "FETCH_HEAD"])).toString("utf8").trim();
  const oid = (await git(root, ["rev-parse", "--verify", `refs/heads/${branch}`])).toString("utf8").trim();
  const [log, total] = await Promise.all([
    git(root, ["log", `--max-count=${MAX_PREVIEW}`, "--no-show-signature", "--format=%H%x00%s%x00%an%x00%ct", `${oid}..${remoteOid}`]),
    git(root, ["rev-list", "--count", `${oid}..${remoteOid}`])
  ]);
  const commits = log.toString("utf8").split(`
`).filter(Boolean).map((line) => {
    const [commit = "", subject = "", author = "", time = ""] = line.split("\x00");
    return { oid: commit, subject, author, time: Number(time) };
  });
  return { oid, remoteOid, commits, total: Number(total.toString("utf8")) };
}
async function addRemote(root, { name, url }) {
  await requireBranchName(root, name);
  if (url.startsWith("-"))
    throw new ServiceError("BAD_REQUEST", `${url} is not a repository address`);
  await git(root, ["remote", "add", name, url]);
}
async function readWebUrl(root, remote) {
  await requireRemote(root, remote);
  const address = (await git(root, ["remote", "get-url", remote])).toString("utf8").trim();
  const unsupported = new ServiceError("UNSUPPORTED", `${remote} has no web page`);
  const withoutSuffix = (path) => path.replace(/^\/+/, "").replace(/\/$/, "").replace(/\.git$/, "");
  if (/^https?:\/\//i.test(address)) {
    const { protocol, host, pathname } = new URL(address);
    return { url: `${protocol}//${host}/${withoutSuffix(pathname)}` };
  }
  const match = /^ssh:\/\/(?:[^@/]+@)?([\w.-]+)(?::\d+)?\/(.+)$/i.exec(address) ?? /^(?:[^@/:]+@)?([\w.-]{2,}):(?!\/\/)(.+)$/.exec(address);
  const [, alias = "", path = ""] = match ?? [];
  if (!match || alias.startsWith("-"))
    throw unsupported;
  const host = (await sshHost(alias)).replace(/^(?:alt)?ssh\./, "");
  return { url: `https://${host}/${withoutSuffix(path)}` };
}
function sshHost(alias) {
  return new Promise((resolve) => {
    const child = spawn3("ssh", ["-G", alias], { env: gitEnv(), stdio: ["ignore", "pipe", "ignore"], timeout: 5000, windowsHide: true });
    let output = "";
    child.stdout.on("data", (chunk) => output += chunk.toString("utf8"));
    child.on("error", () => resolve(alias));
    child.on("close", () => resolve(/^hostname (\S+)$/m.exec(output)?.[1] ?? alias));
  });
}

// src/service/branches.ts
async function readBranches(root) {
  const [heads, remotes, names] = await Promise.all([
    git(root, [
      "for-each-ref",
      "--sort=-committerdate",
      "--format=%(refname:lstrip=2)%00%(objectname)%00%(committerdate:unix)%00%(upstream:remotename)%00%(upstream:remoteref)%00%(upstream)%00%(upstream:track)%00%(worktreepath)",
      "refs/heads"
    ]),
    git(root, [
      "for-each-ref",
      "--sort=-committerdate",
      "--format=%(refname:lstrip=2)%00%(objectname)%00%(committerdate:unix)%00%(symref)",
      "refs/remotes"
    ]),
    git(root, ["remote"])
  ]);
  const lines = (output) => output.toString("utf8").split(`
`).filter(Boolean);
  const known = lines(names).sort((a, b) => b.length - a.length);
  return {
    local: lines(heads).map((line) => {
      const [name = "", oid = "", time = "", remote = "", remoteRef = "", trackingRef = "", track = "", worktree] = line.split("\x00");
      const upstream = remote && remote !== "." && remoteRef.startsWith("refs/heads/") && trackingRef.startsWith("refs/remotes/") ? {
        remote,
        branch: remoteRef.slice("refs/heads/".length),
        ahead: Number(/ahead (\d+)/.exec(track)?.[1] ?? 0),
        behind: Number(/behind (\d+)/.exec(track)?.[1] ?? 0)
      } : undefined;
      return { name, oid, time: Number(time), ...upstream ? { upstream } : {}, worktree: worktree || undefined };
    }),
    remote: lines(remotes).flatMap((line) => {
      const [full = "", oid = "", time = "", symref] = line.split("\x00");
      const remote = known.find((candidate) => full.startsWith(`${candidate}/`));
      return symref || !remote ? [] : [{ name: full.slice(remote.length + 1), oid, time: Number(time), remote }];
    })
  };
}
async function changeBranch(root, request) {
  if (request.action === "detach") {
    await refuseDuringOperation(root);
    const args = ["--detach", request.oid];
    if (request.stash)
      await stashAndSwitch(root, request.oid.slice(0, 7), args);
    else
      await switchTo(root, args);
    return;
  }
  const name = await requireBranchName(root, request.name);
  if (request.action === "rename") {
    await git(root, ["branch", "-m", name, await requireBranchName(root, request.to)]);
  } else if (request.action === "delete") {
    await deleteBranch(root, name, request.confirmed ?? false);
  } else {
    await refuseDuringOperation(root);
    if (request.action === "create") {
      const from = request.from ? [await branchRef(root, request.from) ?? await commitOf(root, request.from)] : [];
      await switchTo(root, ["-c", name, "--no-track", ...from]);
      return;
    }
    const args = request.remote ? ["-c", name, "--track", `refs/remotes/${await requireRemote(root, request.remote)}/${name}`] : ["--no-guess", name];
    if (request.stash)
      await stashAndSwitch(root, name, args);
    else
      await switchTo(root, args);
  }
}
async function stashAndSwitch(root, name, args) {
  const newest = async () => (await runGit(root, ["rev-parse", "--verify", "--quiet", "refs/stash"])).stdout.toString("utf8").trim();
  const before = await newest();
  await gitToEnd(root, ["stash", "push", "--include-untracked", "-m", `Before switching to ${name}`]);
  const stashed = await newest();
  try {
    await switchTo(root, args);
  } catch (error) {
    if (stashed === before)
      throw error;
    if (await bringBack(root, stashed) !== "all")
      throw new ServiceError("GIT_FAILED", `could not switch to ${name}. Your changes are in the stash list`);
    throw error;
  }
}
async function switchTo(root, args) {
  try {
    await gitToEnd(root, ["switch", "--no-overwrite-ignore", ...args]);
  } catch (error) {
    if (error instanceof ServiceError && error.output?.includes("would be overwritten by checkout")) {
      const files = error.output.split(`
`).filter((line) => line.startsWith("\t")).map((line) => line.trim());
      const { staged, unstaged } = await readStatus(root);
      const changed = new Set([...staged, ...unstaged].map(({ path }) => path));
      const ignored = files.filter((file) => !changed.has(file));
      if (ignored.length > 0) {
        throw new ServiceError("GIT_FAILED", `Git ignores these files and would replace them: ${ignored.join(", ")}. Move them away first`);
      }
      throw new ServiceError("WOULD_OVERWRITE", "uncommitted changes are in the way", files.join(`
`));
    }
    throw error;
  }
}
async function deleteBranch(root, name, isConfirmed) {
  if (!isConfirmed) {
    const ref = `refs/heads/${name}`;
    const output = await git(root, ["rev-list", "--count", ref, "--not", `--exclude=${ref}`, "--all"]);
    const count = Number(output.toString("utf8"));
    if (count > 0)
      throw new ServiceError("NOT_MERGED", `${name} has commits that exist nowhere else`, String(count));
  }
  await git(root, ["branch", "-D", name]);
}

// src/service/compare.ts
import { copyFile, lstat as lstat8, mkdtemp as mkdtemp3, rm as rm5, stat as stat3, utimes } from "node:fs/promises";
import { tmpdir as tmpdir2 } from "node:os";
import { join as join12, resolve as resolve4 } from "node:path";
async function readCompare(root, { base, filter, limit, open }) {
  const status = await readStatus(root);
  if (!status.oid)
    return { kind: "no-commits" };
  const ref = base ?? await defaultBase(root, status.branch);
  if (!ref)
    return { kind: "no-base" };
  const from = await mergeBase(root, ref, status.oid);
  if (from === null)
    return { kind: "unrelated", base: ref };
  const untracked = status.unstaged.filter((entry) => entry.status === "?");
  const [commits, { tracked, added }] = await Promise.all([
    git(root, ["rev-list", "--count", `${from}..${status.oid}`]),
    readTracked(root, from, untracked)
  ]);
  const newFiles = await describeUnstaged(root, untracked.filter(({ path }) => !added.has(path)), new Map);
  const all = [...tracked, ...newFiles].sort((a, b) => a.path < b.path ? -1 : 1);
  const wanted = filter?.trim().toLowerCase() ?? "";
  const matches = all.filter(({ path, origPath }) => `${path}
${origPath ?? ""}`.toLowerCase().includes(wanted));
  const sum = (count) => all.reduce((total, file) => total + (count(file) ?? 0), 0);
  const opened = open === undefined ? undefined : all.find(({ path }) => path === open);
  return {
    ...open === undefined ? {} : { open: { path: open, file: opened ? await describe2(root, opened) : null } },
    kind: "compared",
    base: ref,
    from,
    commits: Number(commits.toString("utf8")),
    files: await Promise.all(matches.slice(0, limit).map((file) => describe2(root, file))),
    matching: matches.length,
    total: all.length,
    additions: sum(({ additions }) => additions),
    deletions: sum(({ deletions }) => deletions)
  };
}
async function readTracked(root, from, untracked) {
  return withIndexCopy(root, async (env) => {
    await git(root, ["update-index", "-q", "--unmerged", "--refresh"], undefined, env);
    const files = await readChangedFiles(root, [from], env);
    const onDisk = new Set(untracked.filter(({ kind }) => kind === "file").map(({ path }) => path));
    const added = new Set(files.filter(({ path, status }) => status === "D" && onDisk.has(path)).map(({ path }) => path));
    if (added.size === 0)
      return { tracked: files, added };
    await intendToAdd(root, [...added], env);
    return { tracked: await readChangedFiles(root, [from], env), added };
  });
}
async function intendToAdd(root, paths, env) {
  await git(root, ["add", "--intent-to-add", ...FROM_INPUT], nulList(paths), env);
}
async function withIndexCopy(root, run) {
  const index = resolve4(root, (await git(root, ["rev-parse", "--git-path", "index"])).toString("utf8").replace(/\r?\n$/, ""));
  const folder = await mkdtemp3(join12(tmpdir2(), "git-plus-index-"));
  try {
    const copy = join12(folder, "index");
    const info = await stat3(index).catch((error) => {
      if (error instanceof Error && "code" in error && error.code === "ENOENT")
        return null;
      throw error;
    });
    if (info) {
      await copyFile(index, copy);
      await utimes(copy, info.atime, info.mtime);
    }
    return await run({ GIT_INDEX_FILE: copy });
  } finally {
    await rm5(folder, { recursive: true, force: true });
  }
}
async function describe2(root, file) {
  if ("fingerprint" in file)
    return file;
  const info = await lstat8(join12(root, file.path)).catch(() => null);
  let stamp = info ? `${info.mtimeMs}:${info.size}` : "gone";
  if (info?.isDirectory())
    stamp += `:${(await runGit(join12(root, file.path), ["rev-parse", "HEAD"])).stdout.toString("utf8").trim()}`;
  return { ...file, kind: "file", fingerprint: `${file.status}:${file.additions}:${file.deletions}:${stamp}` };
}
async function readCompareDiff(root, request) {
  const { from, path, force } = request;
  if (!await isUntracked(root, path))
    return deliverable(await compare(root, [from], request, true));
  const { code } = await runGit(root, ["rev-parse", "--verify", "--quiet", `${from}:${path}`]);
  if (code !== 0)
    return deliverable(await untrackedDiff(join12(root, path), force));
  return withIndexCopy(root, async (env) => {
    await intendToAdd(root, [path], env);
    return deliverable(await compare(root, [from], request, true, env));
  });
}

// src/service/integrate.ts
var fullName = ({ name, remote }) => remote ? `refs/remotes/${remote}/${name}` : `refs/heads/${name}`;
async function previewIntegrate(root, { action, ...source }) {
  const oid = await commitOf(root, fullName(source));
  const count = async (...args) => Number((await git(root, ["rev-list", "--count", ...args])).toString("utf8"));
  const missing = await count(`HEAD..${oid}`);
  if (action === "merge")
    return { oid, missing, commits: missing, pushed: 0, merges: 0 };
  const [commits, merges, all, unpushed] = await Promise.all([
    count("--no-merges", "--cherry-pick", "--right-only", `${oid}...HEAD`),
    count("--merges", `${oid}..HEAD`),
    count(`${oid}..HEAD`),
    count(`${oid}..HEAD`, "--not", "--remotes")
  ]);
  return { oid, missing, commits, pushed: all - unpushed, merges };
}
function startIntegrate(root, request) {
  const { jobId, action, oid } = request;
  return startJob(root, { jobId, kind: action }, async () => {
    await requireHead(root, request);
    const full = fullName(request);
    if (await commitOf(root, full) !== oid)
      throw new ServiceError("STALE", `${request.name} changed since you looked. Nothing was changed`);
    const plain = full.replace(/^refs\/(?:heads|remotes)\//, "");
    const isPlain = (await runGit(root, ["rev-parse", "--verify", "--quiet", `${plain}^{commit}`])).stdout.toString("utf8").trim() === oid;
    const source = isPlain ? plain : full;
    if (action === "rebase") {
      await refuseOverwrite(root, ["HEAD", oid]);
      return async (run) => {
        const outcome = await runToStop(root, run, ["rebase", "--merge", ...request.autostash ? ["--autostash"] : [], source]);
        if (isUnstartedRebase(await gitFolder(root)))
          await quitUnstartedRebase(root);
        return outcome;
      };
    }
    const base = (await runGit(root, ["merge-base", "HEAD", oid])).stdout.toString("utf8").trim();
    await refuseOverwrite(root, [base || await emptyTree(root), oid]);
    return (run) => runToStop(root, run, ["merge", "--no-edit", ...request.noFf ? ["--no-ff"] : [], source]);
  });
}

// src/service/new-branch.ts
async function refOid(root, ref) {
  const { code, stdout } = await runGit(root, ["rev-parse", "--verify", "--quiet", ref]);
  return code === 0 ? stdout.toString("utf8").trim() : null;
}
function errorOutput(error) {
  if (error instanceof ServiceError)
    return error.output?.trim() || error.message;
  return error instanceof Error ? error.message : String(error);
}
async function removeEmptyBranch(root, base, branch, startOid) {
  if (await refOid(root, `refs/heads/${branch}`) !== startOid)
    return "";
  if ((await readStatus(root)).branch === branch) {
    try {
      await gitToEnd(root, ["switch", "--no-overwrite-ignore", base]);
    } catch (error) {
      if ((await readStatus(root)).branch !== base)
        return errorOutput(error);
    }
  }
  if ((await readStatus(root)).branch === branch)
    return `could not switch back to ${base}`;
  try {
    await gitToEnd(root, ["branch", "-D", branch]);
    return "";
  } catch (error) {
    return errorOutput(error);
  }
}
async function returnToBase(root, base, branch) {
  const before = await readStatus(root);
  if (before.branch === base)
    return { isReturned: true };
  if (before.branch !== branch)
    return { isReturned: false, returnOutput: `${before.branch ?? "HEAD"} is checked out instead of ${branch}` };
  try {
    await gitToEnd(root, ["switch", "--no-overwrite-ignore", base]);
  } catch (error) {
    if ((await readStatus(root)).branch === base)
      return { isReturned: true };
    return { isReturned: false, returnOutput: errorOutput(error) };
  }
  return { isReturned: true };
}
function pushError(output) {
  return { code: AUTH_FAILED.test(output) ? "AUTH" : "GIT_FAILED", message: "git push failed", output };
}
function trimUrl(url) {
  return url.replace(/[.,;:)\]}]+$/, "");
}
function pullRequestUrl(output) {
  const lines = output.split(/\r?\n/).map((line) => line.replace(/^remote:\s?/, "").trim());
  for (let index = 0;index < lines.length; index += 1) {
    if (!/pull request|merge request/i.test(lines[index] ?? ""))
      continue;
    for (let next = index;next < Math.min(lines.length, index + 3); next += 1) {
      const match = /https?:\/\/[^\s<>"']+/.exec(lines[next] ?? "");
      if (match)
        return trimUrl(match[0]);
    }
  }
  for (const line of lines) {
    const match = /https?:\/\/[^\s<>"']+/.exec(line);
    if (match && /\/(?:pull\/new|merge_requests\/new|pull-requests\/new)(?:[/?#]|$)/.test(match[0]))
      return trimUrl(match[0]);
  }
  return;
}
function startNewBranch(root, request) {
  const { jobId, message, noVerify } = request;
  return startJob(root, { jobId, kind: "new-branch", branch: request.branch }, async () => {
    const base = await requireBranchName(root, request.base);
    const branch = await requireBranchName(root, request.branch);
    const remote = await requireRemote(root, request.remote);
    await refuseDuringOperation(root);
    const status = await readStatus(root);
    if (status.branch !== base || status.oid !== request.expectedHead) {
      throw new ServiceError("STALE", `${base} is no longer checked out at the commit shown`);
    }
    if (status.conflicted.length > 0) {
      throw new ServiceError("CONFLICTED", `${status.conflicted[0]?.path ?? "a file"} is in conflict. Resolve it first`);
    }
    if (status.staged.length === 0)
      throw new ServiceError("BAD_REQUEST", "there is nothing staged to commit");
    if (await refOid(root, `refs/heads/${branch}`) !== null)
      throw new ServiceError("BAD_REQUEST", `branch ${branch} already exists`);
    const startOid = status.oid;
    return async (run) => {
      const created = await run(["switch", "--no-overwrite-ignore", "-c", branch, "--no-track"]);
      if (!created.isDone) {
        const rollback = /already exists/i.test(created.output) ? "" : await removeEmptyBranch(root, base, branch, startOid);
        return {
          error: { code: "GIT_FAILED", message: "git switch failed", output: [created.output, rollback].filter(Boolean).join(`
`) }
        };
      }
      const committed = await run(["commit", "-F", "-", ...noVerify ? ["--no-verify"] : []], message);
      const after = await headOid(root);
      if (after === null || after === startOid) {
        const rollback = await removeEmptyBranch(root, base, branch, startOid);
        return {
          error: { code: "GIT_FAILED", message: "nothing was committed", output: [committed.output, rollback].filter(Boolean).join(`
`) }
        };
      }
      const isJobCancelled = () => latestJob(root)?.isCancelled === true;
      let isPushed = false;
      let isPushInterrupted = false;
      let pushFailure;
      let url;
      if (!isJobCancelled()) {
        await stopAutoFetch();
        if (!isJobCancelled()) {
          const pushed = await run(["push", "--porcelain", "-u", remote, `refs/heads/${branch}`]);
          if (pushed.isDone) {
            isPushed = true;
            resumeAutoFetch(root);
            url = pullRequestUrl(pushed.output);
          } else if (isJobCancelled()) {
            isPushInterrupted = true;
          } else {
            pushFailure = pushError(pushed.output);
          }
        }
      }
      const returned = await returnToBase(root, base, branch);
      const newBranch = {
        base,
        remote,
        isPushed,
        isReturned: returned.isReturned,
        ...isPushInterrupted ? { isPushInterrupted: true } : {},
        ...returned.returnOutput ? { returnOutput: returned.returnOutput } : {},
        ...url ? { pullRequestUrl: url } : {}
      };
      let error;
      if (isJobCancelled() && !(isPushed && newBranch.isReturned)) {
        error = { code: "GIT_FAILED", message: "cancelled", output: "" };
      } else if (pushFailure) {
        error = pushFailure;
      } else if (!newBranch.isReturned) {
        error = { code: "GIT_FAILED", message: `could not switch back to ${base}`, output: returned.returnOutput ?? "" };
      }
      return { committed: after, newBranch, ...error ? { error } : {} };
    };
  });
}
// node_modules/@openchamber/sdk/dist/scrollbar-style.js
var GUEST_SCROLLING_ATTRIBUTE = "data-oc-scrolling";
var GUEST_SCROLLBAR_CSS = `
:root {
  /* Quiet at rest like the app's own thumbs; hover gives a clear grab target. */
  --oc-scrollbar-thumb: color-mix(in srgb, var(--oc-muted, currentColor) 18%, transparent);
  --oc-scrollbar-thumb-hover: color-mix(in srgb, var(--oc-muted, currentColor) 36%, transparent);
  scrollbar-gutter: stable;
}
* {
  scrollbar-width: thin;
  scrollbar-color: transparent transparent;
}
:hover, [${GUEST_SCROLLING_ATTRIBUTE}] {
  scrollbar-color: var(--oc-scrollbar-thumb) transparent;
}
/* Chromium's standard scrollbar properties otherwise override its pseudo-elements. */
@supports selector(::-webkit-scrollbar) {
  *, :hover, [${GUEST_SCROLLING_ATTRIBUTE}] { scrollbar-width: auto; scrollbar-color: auto; }
  ::-webkit-scrollbar { width: 6px; height: 6px; background: transparent; }
  ::-webkit-scrollbar-track { background: transparent; }
  ::-webkit-scrollbar-thumb {
    background: transparent;
    border-radius: 999px;
    min-width: 24px;
    min-height: 24px;
  }
  :hover::-webkit-scrollbar-thumb, [${GUEST_SCROLLING_ATTRIBUTE}]::-webkit-scrollbar-thumb { background: var(--oc-scrollbar-thumb); }
  ::-webkit-scrollbar-thumb:hover { background: var(--oc-scrollbar-thumb-hover); }
  ::-webkit-scrollbar-corner { background: transparent; }
  ::-webkit-scrollbar-button { display: none; width: 0; height: 0; }
}
@media (forced-colors: active) {
  *, :hover, [${GUEST_SCROLLING_ATTRIBUTE}] { scrollbar-color: auto; }
  ::-webkit-scrollbar-thumb, ::-webkit-scrollbar-thumb:hover { background: CanvasText; }
}
`;
function installGuestScrollbarActivity(doc) {
  const root = doc.documentElement;
  if (root.hasAttribute("data-oc-scrollbar-activity"))
    return;
  root.setAttribute("data-oc-scrollbar-activity", "");
  const timers = new WeakMap;
  doc.addEventListener("scroll", (event) => {
    const target = event.target === doc ? root : event.target;
    if (!(target instanceof Element))
      return;
    if (!target.hasAttribute("data-oc-scrolling"))
      target.setAttribute("data-oc-scrolling", "");
    const pending = timers.get(target);
    if (pending !== undefined)
      clearTimeout(pending);
    timers.set(target, setTimeout(() => {
      timers.delete(target);
      target.removeAttribute("data-oc-scrolling");
    }, 1000));
  }, { capture: true, passive: true });
}
var GUEST_SCROLLBAR_SCRIPT = `(${installGuestScrollbarActivity.toString()})(document);`;
// node_modules/@openchamber/sdk/dist/manifest.js
var GUEST_PROVIDER_LOGO_BYTES_MAX = 1024 * 1024;
var TRACKER_URL_TOKENS = ["{id}", "{segment}", "{segments+}"];
var TRACKER_URL_TOKEN_SET = new Set(TRACKER_URL_TOKENS);
// node_modules/@openchamber/sdk/dist/session-events.js
var GUEST_SESSION_EVENT_TYPES = [
  "turn-finished",
  "turn-failed",
  "permission-asked",
  "question-asked",
  "turn-started",
  "session-created",
  "session-archived",
  "session-deleted"
];
var SESSION_EVENTS_IDLE_MS = 10 * 60000;
var EVENT_TYPES = new Set(GUEST_SESSION_EVENT_TYPES);
// node_modules/@openchamber/sdk/dist/service-host.js
var SERVICE_HOST_PATH = "/service/call";
var OPENCHAMBER_HOST_CALLBACK_URL_ENV = "OPENCHAMBER_HOST_CALLBACK_URL";
var SERVICE_HOST_TIMEOUT_MS = 30000;
var SERVICE_SCHEDULE_IDLE_MS = 10 * 60000;
var MENTIONS_IDLE_MS = 10 * 60000;
class ServiceHostError extends Error {
  code;
  status;
  constructor(message, code, status) {
    super(message);
    this.name = "ServiceHostError";
    this.code = code;
    this.status = status;
  }
}
var createServiceHost = ({ env }) => {
  const call = async (method, input) => {
    const base = env[OPENCHAMBER_HOST_CALLBACK_URL_ENV];
    const token = env.OPENCHAMBER_SERVICE_TOKEN;
    if (!base || !token)
      throw new ServiceHostError("This service was not started by OpenChamber.", "HOST_UNAVAILABLE", 0);
    let response;
    try {
      response = await fetch(`${base.replace(/\/+$/, "")}${SERVICE_HOST_PATH}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ method, input }),
        signal: AbortSignal.timeout(SERVICE_HOST_TIMEOUT_MS)
      });
    } catch {
      throw new ServiceHostError("OpenChamber did not answer.", "HOST_UNAVAILABLE", 0);
    }
    const body = await response.json().catch(() => null);
    if (response.ok && body?.result !== undefined)
      return body.result;
    throw new ServiceHostError(body?.error?.message ?? `OpenChamber answered HTTP ${response.status}.`, body?.error?.code ?? "HOST_UNAVAILABLE", response.status);
  };
  return {
    sessions: {
      start: (input) => call("sessions.start", input),
      send: (sessionId, prompt) => call("sessions.send", { sessionId, prompt }),
      retry: (sessionId) => call("sessions.retry", { sessionId }),
      status: (sessionId) => call("sessions.status", { sessionId }),
      lastReply: (sessionId) => call("sessions.lastReply", { sessionId }),
      stop: (sessionId) => call("sessions.stop", { sessionId }),
      answerPermission: (sessionId, requestId, answer) => call("sessions.answerPermission", { sessionId, requestId, ...answer }),
      answerForm: (sessionId, formId, values, message) => call("sessions.answerForm", { sessionId, formId, values, ...message === undefined ? {} : { message } })
    },
    setInstructions: (directory, text) => call("instructions.set", { directory, text }),
    emit: (topic, data) => call("panels.emit", { topic, data }),
    readSettings: () => call("settings.read", {}).then(({ settings }) => settings),
    readLocale: () => call("locale.read", {}).then(({ locale }) => locale),
    opencodePlugin: {
      getOptions: () => call("opencodePlugin.getOptions", {}),
      setOptions: (options, update) => {
        const input = { options };
        if (update?.unset !== undefined)
          input.unset = update.unset;
        if (update?.replace !== undefined)
          input.replace = update.replace;
        return call("opencodePlugin.setOptions", input);
      }
    },
    needsConfiguration: (message) => call("status.set", { needsConfiguration: message }),
    setMark: (target, mark) => call("marks.set", { target, mark }),
    notify: (input) => call("notifications.send", input),
    providerAccounts: {
      list: () => call("providerAccounts.list", {}).then(({ providers }) => providers),
      activate: (input) => call("providerAccounts.activate", input)
    }
  };
};
// node_modules/@openchamber/sdk/dist/file-editor.js
var patternExpressions = new Map;
// node_modules/@openchamber/sdk/dist/opencode-plugin.js
var RESERVED_OPTION_KEYS = new Set(["prototype", "constructor"]);
// node_modules/@openchamber/sdk/dist/contract.js
var GUEST_FILE_STAT_KINDS = ["file", "directory", "other", "missing"];
var GUEST_GENERATE_LATE_KEEP_MS = 60 * 60000;
var HOST_REQUEST_ERROR_CODES = [
  "HOST_UNAVAILABLE",
  "HOST_TIMEOUT",
  "HOST_REJECTED",
  "DISCONNECTED",
  "DISABLED",
  "BAD_PATH",
  "NO_INTEGRATION",
  "NO_SERVICE",
  "SERVICE_FAILED",
  "REQUEST_FAILED",
  "RESPONSE_TOO_LARGE",
  "NO_SESSION",
  "SESSION_BUSY",
  "NOT_GRANTED",
  "NO_DIRECTORY",
  "NOT_FOUND",
  "FILE_TOO_LARGE",
  "DENIED",
  "NO_MODEL",
  "MODEL_FAILED",
  "TOO_MANY_NOTIFICATIONS",
  "UNSUPPORTED"
];
var SERVICE_STATUS_VALUES = ["stopped", "starting", "ready", "failed"];
var hostRequestErrorCodeSet = new Set(HOST_REQUEST_ERROR_CODES);
var serviceStatusSet = new Set(SERVICE_STATUS_VALUES);
var fileStatKindSet = new Set(GUEST_FILE_STAT_KINDS);
var HOST_PUSH_TYPES = new Set([
  "workspace",
  "shells",
  "knowledge",
  "workflow-runs",
  "ready",
  "directory",
  "session",
  "connection",
  "settings",
  "opencode-plugin-options",
  "session-lifecycle",
  "item",
  "resolve",
  "action",
  "service-event",
  "status-control-event",
  "popover-closed",
  "file-open",
  "file-snapshot",
  "file-saved",
  "generate-late",
  "microphone-audio",
  "microphone-ended"
]);
// node_modules/@openchamber/sdk/dist/service-providers.js
var BROWSER_CONTROL_ACTIONS = [
  "browser.open",
  "browser.snapshot",
  "browser.click",
  "browser.type",
  "browser.select",
  "browser.scroll",
  "browser.back",
  "browser.forward",
  "browser.inspect",
  "browser.capture",
  "browser.resize",
  "browser.close"
];
var BROWSER_PROVIDER_IDLE_MS = 10 * 60000;
var CONTROL_ACTIONS = new Set(BROWSER_CONTROL_ACTIONS);
var SOURCE_CONTROL_PROVIDER_IDLE_MS = 10 * 60000;
var NOTIFICATIONS_PROVIDER_IDLE_MS = 10 * 60000;
var TRACKER_PROVIDER_IDLE_MS = 10 * 60000;
var QUOTA_PROVIDER_IDLE_MS = 10 * 60000;
// node_modules/@openchamber/sdk/dist/service-surface.js
var SURFACE_CONTROLLERS = ["none", "agent", "user"];
var CONTROLLERS = new Set(SURFACE_CONTROLLERS);
// src/service/session.ts
async function startSession(root, { prompt }) {
  const { sessionId } = await createServiceHost({ env: process.env }).sessions.start({ directory: root, prompt });
  return { sessionId };
}

// src/service/server.ts
var port = Number(process.env.OPENCHAMBER_SERVICE_PORT);
var token = process.env.OPENCHAMBER_SERVICE_TOKEN;
if (!port || !token)
  throw new Error("OPENCHAMBER_SERVICE_PORT and OPENCHAMBER_SERVICE_TOKEN must be set");
process.env.NoDefaultCurrentDirectoryInExePath = "1";
async function inRepo(request, run) {
  return run(await requireRoot(request.repo), request);
}
async function change(request, run) {
  await inRepo(request, (root) => withLock(root, () => run(root, request)));
  return { ok: true };
}
if (!process.env.SSH_AUTH_SOCK) {
  const [command, ...args] = process.platform === "darwin" ? ["launchctl", "getenv", "SSH_AUTH_SOCK"] : ["systemctl", "--user", "show-environment"];
  const output = process.platform === "win32" ? "" : spawnSync(command, args, { encoding: "utf8", timeout: 2000 }).stdout ?? "";
  const socket = process.platform === "darwin" ? output.trim() : /^SSH_AUTH_SOCK=(.+)$/m.exec(output)?.[1];
  if (socket)
    process.env.SSH_AUTH_SOCK = socket;
}
var routes = new Map([
  ["/state", (body) => {
    const { repo, viewId } = stateRequest.parse(body);
    return readState(repo, viewId);
  }],
  ["/diff", (body) => readDiff(diffRequest.parse(body))],
  ["/init", (body) => initRepository(initRequest.parse(body))],
  ["/stage", (body) => change(pathsRequest.parse(body), stagePaths)],
  ["/unstage", (body) => change(pathsRequest.parse(body), unstagePaths)],
  ["/discard", (body) => change(pathsRequest.parse(body), discardPaths)],
  ["/block", (body) => change(blockRequest.parse(body), applyBlock)],
  ["/undo", (body) => change(undoRequest.parse(body), undoDiscard)],
  ["/cleanup/preview", (body) => inRepo(cleanupPreviewRequest.parse(body), previewCleanup)],
  ["/cleanup/undo", (body) => change(cleanupUndoRequest.parse(body), undoCleanup)],
  ["/ignore", (body) => change(ignoreRequest.parse(body), ignorePath)],
  ["/worktree/delete", (body) => change(worktreeDeleteRequest.parse(body), deleteWorktree)],
  ["/branch", (body) => change(branchRequest.parse(body), changeBranch)],
  ["/branch/preview", (body) => inRepo(integratePreviewRequest.parse(body), previewIntegrate)],
  ["/conflict", (body) => inRepo(conflictRequest.parse(body), readConflict)],
  ["/resolve", (body) => change(resolveRequest.parse(body), resolveConflict)],
  ["/session", (body) => inRepo(sessionRequest.parse(body), startSession)],
  ["/remote", (body) => change(remoteRequest.parse(body), addRemote)],
  ["/stash", (body) => change(stashRequest.parse(body), changeStash)],
  ["/reset", (body) => change(resetRequest.parse(body), resetTo)],
  ["/reset/preview", (body) => inRepo(resetPreviewRequest.parse(body), previewReset)],
  ["/log", (body) => inRepo(logRequest.parse(body), readLog)],
  ["/authors", (body) => inRepo(authorsRequest.parse(body), readAuthors)],
  ["/blame", (body) => inRepo(blameRequest.parse(body), readBlame)],
  ["/commit/read", (body) => inRepo(commitReadRequest.parse(body), readCommit)],
  ["/commit/diff", (body) => inRepo(commitDiffRequest.parse(body), readCommitDiff)],
  ["/compare", (body) => inRepo(compareRequest.parse(body), readCompare)],
  ["/compare/diff", (body) => inRepo(compareDiffRequest.parse(body), readCompareDiff)],
  ["/head", (body) => inRepo(repoRequest.parse(body), readHead)],
  ["/prompt", (body) => inRepo(repoRequest.parse(body), readPrompt)],
  ["/branches", (body) => inRepo(repoRequest.parse(body), readBranches)],
  ["/web", (body) => inRepo(webRequest.parse(body), (root, { remote }) => readWebUrl(root, remote))],
  ["/stashes", (body) => inRepo(repoRequest.parse(body), readStashes)],
  ["/stash/files", (body) => inRepo(stashFilesRequest.parse(body), (root, { oid }) => readStashFiles(root, oid))],
  ["/stash/diff", (body) => inRepo(stashDiffRequest.parse(body), readStashDiff)],
  ["/commit", (body) => inRepo(commitRequest.parse(body), startCommit)],
  ["/new-branch", (body) => inRepo(newBranchRequest.parse(body), startNewBranch)],
  ["/sync", (body) => inRepo(syncRequest.parse(body), startSync)],
  ["/pick", (body) => inRepo(pickRequest.parse(body), startPick)],
  ["/integrate", (body) => inRepo(integrateRequest.parse(body), startIntegrate)],
  ["/cleanup", (body) => inRepo(cleanupRequest.parse(body), startCleanup)],
  ["/operation", (body) => inRepo(operationRequest.parse(body), startOperation)],
  ["/auto-fetch", async (body) => {
    const { repo, isResumed } = autoFetchRequest.parse(body);
    startAutoFetch(await requireRoot(repo), { isResumed });
    return { ok: true };
  }],
  ["/auto-fetch/stop", async () => {
    await stopAutoFetch();
    return { ok: true };
  }],
  ["/job/cancel", async (body) => {
    const { repo, id } = cancelRequest.parse(body);
    cancelJob(await requireRoot(repo), id);
    return { ok: true };
  }]
]);
process.on("SIGTERM", () => {
  stopJobs();
  stopAutoFetch();
  process.exit();
});
function send(response, status, body) {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}
async function readBody(request) {
  const chunks = [];
  for await (const chunk of request)
    chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
function failure2(route, error) {
  if (error instanceof ServiceError) {
    return { status: 400, body: { error: { code: error.code, message: error.message, output: error.output } } };
  }
  if (error instanceof ZodError || error instanceof SyntaxError) {
    return { status: 400, body: { error: { code: "BAD_REQUEST", message: `${route}: ${error.message}` } } };
  }
  const message = error instanceof Error ? error.message : String(error);
  return { status: 500, body: { error: { code: "GIT_FAILED", message: `${route} failed: ${message}` } } };
}
createServer(async (request, response) => {
  if (request.headers.authorization !== `Bearer ${token}`)
    return send(response, 401, {});
  const url = request.url ?? "";
  if (request.method === "GET" && url === "/health")
    return send(response, 200, { ok: true });
  const route = routes.get(url);
  if (request.method !== "POST" || !route)
    return send(response, 404, {});
  try {
    send(response, 200, await route(await readBody(request)));
  } catch (error) {
    const { status, body } = failure2(url, error);
    send(response, status, body);
  }
}).listen(port, "127.0.0.1");
