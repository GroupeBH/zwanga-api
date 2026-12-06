'use strict';
const http = require('node:http');

// Test-only preload: keep the production health binding contract checked, but
// let the OS allocate a port so an existing local worker is never interrupted.
function isolateWorkerHealth(publish) {
  const original = http.Server.prototype.listen;
  http.Server.prototype.listen = function (port, host, callback) {
    if (port !== 5201 || host !== '127.0.0.1')
      throw new Error('Unexpected standalone worker health binding');
    this.once('listening', () => publish(this.address().port));
    return original.call(this, 0, host, callback);
  };
  return () => {
    http.Server.prototype.listen = original;
  };
}
module.exports = { isolateWorkerHealth };
