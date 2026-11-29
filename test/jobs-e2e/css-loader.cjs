'use strict';
const { createHash } = require('node:crypto');
// Keep the real styles; scope their class names independently of Next's build.
module.exports = function (source) {
  const suffix = createHash('sha256')
    .update(this.resourcePath)
    .digest('hex')
    .slice(0, 8);
  const names = {};
  const css = source.replace(/\.([a-zA-Z_][\w-]*)/g, (_, name) => {
    names[name] = name + '_' + suffix;
    return '.' + names[name];
  });
  return `const style=document.createElement('style'); style.textContent=${JSON.stringify(css)}; document.head.append(style); export default ${JSON.stringify(names)};`;
};
