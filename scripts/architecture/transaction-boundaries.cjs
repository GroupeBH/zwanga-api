const ts = require('typescript');

/** Static dependency gate, not a substitute for transactional integration tests.
 * Exact imports distinguish durable SQL outbox writes from notification transports.
 * Inspect the explicitly allowed helpers too; an exception must not hide network I/O.
 */
function checkTransactionDependencies(file, source, allowedImports) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const allowed = new Set(allowedImports);
  const errors = [];
  if (tree.parseDiagnostics.length)
    errors.push(`${file}: cannot parse boundary`);

  function visit(node) {
    if (ts.isImportDeclaration(node)) {
      const from = node.moduleSpecifier;
      if (!ts.isStringLiteral(from) || !allowed.has(from.text))
        errors.push(`${file}: unapproved dependency ${from.getText(tree)}`);
    }
    if (
      ts.isImportEqualsDeclaration(node) ||
      ts.isImportTypeNode(node) ||
      (ts.isExportDeclaration(node) && node.moduleSpecifier)
    )
      errors.push(`${file}: indirect dependency requires review`);

    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const expression = node.expression;
      if (
        expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(expression) && expression.text === 'require')
      )
        errors.push(`${file}: dynamic dependency requires review`);

      const name = ts.isIdentifier(expression)
        ? expression.text
        : ts.isPropertyAccessExpression(expression)
          ? expression.name.text
          : ts.isElementAccessExpression(expression) &&
              ts.isStringLiteral(expression.argumentExpression)
            ? expression.argumentExpression.text
            : '';
      if (
        ['fetch', 'WebSocket', 'EventSource', 'XMLHttpRequest'].includes(name)
      )
        errors.push(`${file}: network call ${name} in transaction boundary`);
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
  return errors;
}

module.exports = { checkTransactionDependencies };
