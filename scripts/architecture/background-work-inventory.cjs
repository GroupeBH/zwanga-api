'use strict';
// Static source inventory only: never import Nest modules or load .env.
const ts = require('typescript');
const { readdirSync, readFileSync } = require('node:fs');
const { resolve, relative } = require('node:path');

function inspect(file, source) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const imports = new Map();
  for (const statement of tree.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const bindings = statement.importClause?.namedBindings;
    if (bindings && ts.isNamedImports(bindings))
      for (const entry of bindings.elements)
        imports.set(entry.name.text, { module: statement.moduleSpecifier.text, name: (entry.propertyName ?? entry.name).text });
  }
  const found = [];
  const decorators = node => (ts.canHaveDecorators(node) ? ts.getDecorators(node) ?? [] : [])
    .map(d => d.expression).filter(ts.isCallExpression);
  function visit(node) {
    if (ts.isMethodDeclaration(node)) {
      for (const decorator of decorators(node)) {
        const imported = imports.get(decorator.expression.getText(tree));
        if (!imported) continue;
        const schedule = imported.module === '@nestjs/schedule' && ['Cron', 'Interval', 'Timeout'].includes(imported.name);
        const route = decorator.arguments[0]?.getText(tree) ?? '';
        // Candidates for review, not a claim that every callback is a provider webhook.
        const webhook = imported.module === '@nestjs/common' && imported.name === 'Post' && /webhook|callback/i.test(route);
        if (!schedule && !webhook) continue;
        const owner = node.parent.name?.getText(tree) ?? '<anonymous>';
        found.push({ file, line: tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1,
          handler: owner + '.' + node.name.getText(tree),
          kind: schedule ? imported.name : 'webhook-candidate',
          arguments: decorator.arguments.map(arg => arg.getText(tree)) });
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
  return found;
}

function inventory(root) {
  const found = [];
  function walk(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const file = resolve(directory, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (/\.ts$/.test(entry.name) && !/\.(spec|test|d)\.ts$/.test(entry.name))
        found.push(...inspect(relative(root, file).replace(/\\/g, '/'), readFileSync(file, 'utf8')));
    }
  }
  walk(resolve(root, 'src'));
  return found;
}
module.exports = { inspect, inventory };
if (require.main === module) {
  const entries = inventory(resolve(__dirname, '../..'));
  console.log(JSON.stringify({
    note: 'Static decorated entrypoints; registration and business suitability still require review.',
    schedules: entries.filter(entry => entry.kind !== 'webhook-candidate'),
    webhookCandidates: entries.filter(entry => entry.kind === 'webhook-candidate'),
  }, null, 2));
}
