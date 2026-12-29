(function (global) {
  const modules = {};
  // Keep rejection handlers out of the public debug records.
  const rejectors = new WeakMap();
  
  function get(name) {
    if (!Object.prototype.hasOwnProperty.call(modules, name)) {
      const module = {};
      // Names such as "__proto__" are ordinary module names.
      Object.defineProperty(modules, name, {
        value: module, enumerable: true, writable: true, configurable: true,
      });
      module.data = new Promise((resolve, reject) => {
        rejectors.set(module, reject);
        module.isResolved = false;
        module.resolve = function(data) {
          resolve(data);
          module.isResolved = true;
        };
      });
    }
    return modules[name];
  }
  
  const module = {
    import: name => get(name).data,
    export: (name, data) => get(name).resolve(data),
    importmap,
    debug: () => modules,
  };
  
  function importmap(map) {
    if (map === null || typeof map !== "object" || Array.isArray(map) ||
        ![Object.prototype, null].includes(Object.getPrototypeOf(map))) {
      throw new TypeError("module.importmap() expects a plain object");
    }

    const entries = Object.entries(map);
    for (const [name, url] of entries) {
      if (!isString(url) || !url.trim()) {
        throw new TypeError(`module.importmap() URL for "${name}" must be a non-empty string`);
      }
    }

    const loading = Promise.all(entries.map(async ([name, url]) => {
      const record = get(name);
      try {
        module.export(name, await import(url));
      } catch (error) {
        // Callers may observe only the batch, or only the named module.
        record.data.catch(() => {});
        rejectors.get(record)(error);
        throw error;
      }
    }));
    loading.catch(() => {});
    return loading;
  }

  async function define() {
    let name, deps, callback;
    if (arguments.length < 2) {
      const argsCount = {
        "0": "0 arguments",
        "1": "1 argument",
      }[arguments.length];
      throw `define() called with ${argsCount}. 2 or 3 arguments expected.`;
    } else if (arguments.length === 2) {
      deps = [];
      [ name, callback ] = arguments;
    } else {
      [ name, deps, callback ] = arguments;
    }
    
    if (typeof callback !== "function") {
      throw `callback is not a function`;
    }
    
    const promises = deps.map(module.import);
    const resolvedDeps = await Promise.all(promises);
    const value = await callback(...resolvedDeps);
    module.export(name, value);
  };
  
  async function require() {
    let deps, callback;
    if (arguments.length < 1) {
      const { length } = arguments;
      throw `require() called with 0 args. 1 or 2 args expected.`;
    } else if (arguments.length === 1) {
      deps = [];
      [ callback ] = arguments;
    } else {
      [ deps, callback ] = arguments;
    }
    
    if (typeof callback !== "function") {
      throw `callback must be a function. Got instead: ${typeof callback} ${callback}`;
    }
    
    if (!Array.isArray(deps)) {
      throw `deps must be an Array. Got instead: ${typeof deps} ${deps}`;
    };
    
    if (!deps.every(isString)) {
      throw `deps must be an Array of strings. Got instead: ${deps}`;
    };
    
    const promises = deps.map(name => get(name).data);
    const resolvedDeps = await Promise.all(promises);
    callback(...resolvedDeps);
  };
  
  function isString(value) {
    return typeof value === "string";
  }
  
  global.module = module;
  global.define = define;
  global.require = require;
  
})(this || globalThis || window);
