'use strict';
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

// Load the actual client endpoint definitions, not a hand-copied URL contract.
// RTK construction/native I/O are seams; request builders and response mappers are real.
function clientEndpoints(root, file, mocks = {}) {
  const definitions = {};
  const cache = new Map();
  const builder = { query: (x) => x, mutation: (x) => x };
  const baseApi = {
    injectEndpoints: ({ endpoints }) => {
      Object.assign(definitions, endpoints(builder));
      return { endpoints: definitions };
    },
  };
  function load(filename) {
    if (cache.has(filename)) return cache.get(filename);
    const module = { exports: {} };
    const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
      },
      fileName: filename,
    }).outputText;
    new Function('require', 'exports', 'module', source)(
      (name) => {
        if (name.endsWith('/baseApi')) return { baseApi };
        if (Object.hasOwn(mocks, name)) return mocks[name];
        if (!name.startsWith('.'))
          throw new Error('Unmocked client dependency: ' + name);
        const target = path.resolve(path.dirname(filename), name + '.ts');
        return load(target);
      },
      module.exports,
      module,
    );
    cache.set(filename, module.exports);
    return module.exports;
  }
  load(path.resolve(root, file));
  return definitions;
}
module.exports = { clientEndpoints };
