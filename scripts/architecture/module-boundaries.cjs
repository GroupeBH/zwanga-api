const ts = require('typescript');
const { readdirSync, readFileSync } = require('node:fs');
const { resolve, relative, dirname } = require('node:path');

const portable = (path) => path.replace(/\\/g, '/');

/** Parse metadata without importing AppModule, reading .env or opening connections. */
function parseModule(file, source) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const bindings = new Map(),
    constants = new Map();
  for (const statement of tree.statements) {
    if (ts.isVariableStatement(statement))
      for (const declaration of statement.declarationList.declarations)
        if (ts.isIdentifier(declaration.name) && declaration.initializer)
          constants.set(declaration.name.text, declaration.initializer);
    if (!ts.isImportDeclaration(statement)) continue;
    const from = statement.moduleSpecifier.text;
    const named = statement.importClause?.namedBindings;
    if (named && ts.isNamedImports(named))
      for (const binding of named.elements)
        bindings.set(binding.name.text, {
          from,
          name: (binding.propertyName ?? binding.name).text,
        });
  }
  const references = [],
    controllers = [],
    exports = [];
  let moduleFound = false,
    forwardRef = false;
  function arrayElements(expression, key, seen = new Set()) {
    if (
      ts.isIdentifier(expression) &&
      constants.has(expression.text) &&
      !seen.has(expression.text)
    )
      return arrayElements(
        constants.get(expression.text),
        key,
        new Set([...seen, expression.text]),
      );
    if (!ts.isArrayLiteralExpression(expression))
      throw Error(`Unsupported ${key} metadata: ${file}`);
    return expression.elements.flatMap((element) =>
      ts.isSpreadElement(element)
        ? arrayElements(element.expression, key, seen)
        : [element],
    );
  }
  function visit(node) {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      (bindings.get(node.expression.text)?.name ?? node.expression.text) ===
        'forwardRef'
    )
      forwardRef = true;
    if (ts.isClassDeclaration(node))
      for (const decorator of ts.getDecorators(node) ?? []) {
        const call = decorator.expression;
        if (!ts.isCallExpression(call) || !ts.isIdentifier(call.expression))
          continue;
        const binding = bindings.get(call.expression.text);
        if (binding?.name !== 'Module' || binding.from !== '@nestjs/common')
          continue;
        moduleFound = true;
        const metadata = call.arguments[0];
        if (!metadata || !ts.isObjectLiteralExpression(metadata))
          throw Error(`Unsupported module metadata: ${file}`);
        for (const property of metadata.properties) {
          if (!ts.isPropertyAssignment(property)) continue;
          const key = property.name.getText(tree).replace(/['"]/g, '');
          if (!['imports', 'controllers', 'exports'].includes(key)) continue;
          for (const expression of arrayElements(property.initializer, key)) {
            if (key === 'controllers') {
              controllers.push(expression.getText(tree));
              continue;
            }
            if (key === 'exports') {
              exports.push(expression.getText(tree));
              continue;
            }
            let root = expression;
            if (ts.isCallExpression(root)) root = root.expression;
            while (ts.isPropertyAccessExpression(root)) root = root.expression;
            if (!ts.isIdentifier(root))
              throw Error(`Unsupported module import: ${file}`);
            const imported = bindings.get(root.text);
            if (!imported)
              throw Error(`Unresolved module import ${root.text}: ${file}`);
            references.push(imported);
          }
        }
      }
    ts.forEachChild(node, visit);
  }
  visit(tree);
  if (!moduleFound) throw Error(`Missing Nest module metadata: ${file}`);
  return { references, controllers, exports, forwardRef };
}

function loadGraph(root) {
  const graph = new Map();
  function walk(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = resolve(directory, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith('.module.ts')) {
        const key = portable(relative(root, path));
        graph.set(key, parseModule(key, readFileSync(path, 'utf8')));
      }
    }
  }
  walk(resolve(root, 'src'));
  for (const [file, node] of graph) {
    node.dependencies = [];
    for (const ref of node.references.filter((ref) =>
      ref.from.startsWith('.'),
    )) {
      const target = portable(
        relative(root, resolve(root, dirname(file), `${ref.from}.ts`)),
      );
      if (!graph.has(target))
        throw Error(`Local module not covered: ${file} -> ${target}`);
      node.dependencies.push(target);
    }
  }
  return graph;
}

function checkGraph(graph) {
  const failures = [],
    done = new Set();
  function walk(file, ancestors) {
    if (ancestors.includes(file)) {
      failures.push(`Module cycle: ${[...ancestors, file].join(' -> ')}`);
      return;
    }
    if (done.has(file)) return;
    const node = graph.get(file);
    if (node.forwardRef)
      failures.push(`forwardRef hides a dependency: ${file}`);
    for (const child of node.dependencies) walk(child, [...ancestors, file]);
    done.add(file);
  }
  for (const file of graph.keys()) walk(file, []);
  const worker = 'src/background-jobs/worker.module.ts',
    visited = new Set();
  function workerWalk(file) {
    if (visited.has(file)) return;
    visited.add(file);
    const node = graph.get(file);
    if (
      file === 'src/app.module.ts' ||
      node.controllers.length ||
      node.references.some(
        (ref) =>
          ref.from === '@nestjs/schedule' && ref.name === 'ScheduleModule',
      )
    )
      failures.push(`Worker loads HTTP/legacy schedulers: ${file}`);
    node.dependencies.forEach(workerWalk);
  }
  if (graph.has(worker)) workerWalk(worker);
  return failures;
}

module.exports = { parseModule, loadGraph, checkGraph };
if (require.main === module) {
  try {
    const graph = loadGraph(resolve(__dirname, '../..'));
    const failures = checkGraph(graph);
    if (failures.length) {
      console.error(failures.join('\n'));
      process.exitCode = 1;
    } else
      console.log(
        `Module boundaries checked: ${graph.size} modules; no direct module cycle; worker isolated.`,
      );
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
