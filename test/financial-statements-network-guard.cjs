'use strict';
// Test-only guard loaded before application imports. No DNS, remote TCP or named pipes.
const net = require('node:net');
const original = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const options = Array.isArray(args[0])
    ? args[0][0]
    : net._normalizeArgs(args)[0];
  if (!['127.0.0.1', '::1'].includes(options.host) || options.path)
    throw Error('FINANCIAL_TEST_REMOTE_CONNECTION_BLOCKED');
  return original.apply(this, args);
};
