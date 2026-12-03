'use strict';
// Loaded before application imports: disposable loopback PostgreSQL only, no providers.
const net = require('node:net');
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const options = Array.isArray(args[0]) ? args[0][0] : net._normalizeArgs(args)[0];
  if (!['127.0.0.1', '::1'].includes(options.host) || options.path)
    throw Error('ACCOUNT_PHONE_TEST_REMOTE_CONNECTION_BLOCKED');
  return connect.apply(this, args);
};
