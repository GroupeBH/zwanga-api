const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const express = require('express');
const multer = require('multer');
const grpc = require('@grpc/grpc-js');

test('every locked copy includes the December 2026 dependency security fixes', () => {
  const semver = require('semver');
  const minimums = {
    'cross-spawn': '7.1.1',
    'engine.io': '6.6.13',
    'websocket-driver': '0.8.3',
    ws: '8.23.0',
    terser: '5.51.3',
    'test-exclude': '8.0.0',
  };
  const packages = Object.entries(require('../package-lock.json').packages);
  for (const [dependency, minimum] of Object.entries(minimums)) {
    const copies = packages.filter(([name]) => name.endsWith('node_modules/' + dependency));
    assert.ok(copies.length > 0, `missing ${dependency}`);
    for (const [name, pkg] of copies) {
      assert.ok(semver.gte(pkg.version, minimum), `${name}: ${pkg.version} < ${minimum}`);
    }
  }
});

test('all HTTP instrumentation copies include the incoming query redaction fix', () => {
  const semver = require('semver');
  const copies = Object.entries(require('../package-lock.json').packages)
    .filter(([name]) => name.endsWith('/@opentelemetry/instrumentation-http'));
  assert.ok(copies.length > 0);
  for (const [name, pkg] of copies)
    assert.ok(semver.gte(pkg.version, '0.222.0'), `${name}: ${pkg.version}`);
});

test('patched glob preserves TypeORM file discovery and cancellation', async () => {
  const { createRequire } = require('node:module');
  const path = require('node:path');
  const semver = require('semver');
  for (const [name, pkg] of Object.entries(require('../package-lock.json').packages)) {
    if (name.endsWith('/minimatch') && semver.gte(pkg.version, '7.0.0'))
      assert.ok(semver.gte(pkg.version, '11.0.10'), `${name}: ${pkg.version}`);
    if (name.endsWith('/glob'))
      assert.ok(semver.gte(pkg.version, '14.0.6'), `${name}: ${pkg.version}`);
  }
  const fromTypeorm = createRequire(require.resolve('typeorm'));
  const glob = fromTypeorm('glob');
  const options = { cwd: path.resolve('src/users/entities') };
  assert.ok(glob.sync('*.entity.ts', options).includes('user.entity.ts'));
  assert.deepEqual(await glob.glob('*.entity.ts', options), glob.sync('*.entity.ts', options));
  const controller = new AbortController(); controller.abort(new Error('test cancellation'));
  await assert.rejects(glob.glob('**/*', { ...options, signal: controller.signal }), /test cancellation/);
});

test('minimatch options cannot poison another caller\'s case-sensitive match', () => {
  const { minimatch } = require('minimatch');
  const options = JSON.parse('{"__proto__":{"nocase":true}}');
  minimatch('SYNTHETIC.TXT', 'synthetic.txt', options);
  assert.equal(minimatch('SYNTHETIC.TXT', 'synthetic.txt'), false);
  assert.equal(minimatch('SYNTHETIC.TXT', 'synthetic.txt', { nocase: true }), true);
});

test('coverage discovery preserves include, exclude and async APIs after test-exclude upgrade', async () => {
  const path = require('node:path');
  const { createRequire } = require('node:module');
  // Exercise the copy resolved by Jest's Istanbul plugin, not an unrelated root copy.
  const fromIstanbul = createRequire(require.resolve('babel-plugin-istanbul'));
  const TestExclude = fromIstanbul('test-exclude');
  const cwd = path.resolve('src/users/entities');
  const excluded = path.join(cwd, 'user.entity.spec.ts');
  const files = new TestExclude({ cwd, include: ['**/*.ts'], exclude: ['**/*.spec.ts'], extension: ['.ts'] });
  assert.equal(files.shouldInstrument(path.join(cwd, 'user.entity.ts')), true);
  assert.equal(files.shouldInstrument(excluded), false);
  assert.equal(files.shouldInstrument(path.resolve('src/main.ts')), false);
  const sync = files.globSync();
  assert.ok(sync.includes('user.entity.ts'));
  assert.deepEqual((await files.glob()).sort(), sync.sort());

  // Verify the consumer too: a coverage run must still instrument application
  // code while excluding test files after the test-exclude major upgrade.
  const { transformSync } = fromIstanbul('@babel/core');
  const { runInNewContext } = require('node:vm');
  const filename = path.join(cwd, 'user.entity.ts');
  const instrument = file => transformSync('module.exports = value => value + 1;', {
    filename: file, configFile: false, babelrc: false,
    plugins: [[require('babel-plugin-istanbul'), {
      cwd, include: ['**/*.ts'], exclude: ['**/*.spec.ts'], extension: ['.ts'],
    }]],
  }).code;
  const context = { module: { exports: {} } };
  runInNewContext(instrument(filename), context, { timeout: 1000 });
  assert.equal(context.module.exports(2), 3);
  assert.ok(Object.values(context.__coverage__[filename].f).some(count => count > 0));
  const excludedContext = { module: { exports: {} } };
  runInNewContext(instrument(excluded), excludedContext, { timeout: 1000 });
  assert.equal(excludedContext.module.exports(2), 3);
  assert.equal(excludedContext.__coverage__, undefined);
});

test('cross-spawn preserves literal arguments without invoking a shell', () => {
  const spawn = require('cross-spawn');
  const argument = 'synthetic value & punctuation';
  const child = spawn.sync(process.execPath, ['-e', 'process.stdout.write(process.argv[1])', argument], {
    shell: false, encoding: 'utf8', timeout: 5000,
  });
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stdout, argument);
});

test('Terser does not carry input source contents into a source map when disabled', async () => {
  const { minify } = require('terser');
  const output = await minify({ 'input.js': 'function add(a, b) { return a + b; }' }, {
    sourceMap: {
      asObject: true,
      includeSources: false,
      content: {
        version: 3, sources: ['original.js'], names: [], mappings: 'AAAA',
        sourcesContent: ['synthetic original source content'],
      },
    },
  });
  assert.ok(output.code.includes('function add'));
  assert.ok(!output.map.sourcesContent?.some(content => content != null));
});

for (const transports of [['polling'], ['websocket'], ['polling', 'websocket']]) {
  test(`Socket.IO preserves acknowledgements via ${transports.join(' then ')}`, { timeout: 15000 }, async t => {
    const { createServer } = require('node:http');
    const { Server } = require('socket.io');
    const { io: connect } = require('socket.io-client');
    const http = createServer();
    const io = new Server(http);
    let client;
    t.after(async () => {
      client?.disconnect();
      await new Promise(resolve => io.close(resolve));
    });
    io.on('connection', socket => {
      socket.on('security-echo', (payload, acknowledge) => acknowledge(payload));
    });
    http.listen(0, '127.0.0.1');
    await once(http, 'listening');
    client = connect(`http://127.0.0.1:${http.address().port}`, {
      transports, autoConnect: false, reconnection: false, timeout: 5000,
    });
    const connected = new Promise((resolve, reject) => {
      client.once('connect', resolve);
      client.once('connect_error', reject);
    });
    client.connect();
    await connected;
    const payload = { tripId: 'synthetic-local', event: 'location-updated' };
    assert.deepEqual(await client.timeout(5000).emitWithAck('security-echo', payload), payload);
    if (transports.length > 1 && client.io.engine.transport.name !== 'websocket') {
      await once(client.io.engine, 'upgrade', { signal: AbortSignal.timeout(5000) });
    }
    assert.equal(client.io.engine.transport.name, transports.at(-1));
    const binary = Buffer.from('synthetic-local-message');
    assert.deepEqual(await client.timeout(5000).emitWithAck('security-echo', binary), binary);
  });
}

test('Firebase WebSocket transport still exchanges messages with the patched driver', { timeout: 10000 }, async t => {
  const { createServer } = require('node:http');
  const { createRequire } = require('node:module');
  const fromFirebase = createRequire(require.resolve('@firebase/database'));
  const FayeWebSocket = fromFirebase('faye-websocket');
  const WebSocket = require('ws');
  const server = createServer();
  const peers = new Set();
  let client;
  t.after(async () => {
    client?.terminate();
    for (const socket of peers) socket.destroy();
    await new Promise(resolve => server.close(resolve));
  });
  server.on('connection', socket => { peers.add(socket); socket.on('close', () => peers.delete(socket)); });
  server.on('upgrade', (request, socket, head) => {
    const peer = new FayeWebSocket(request, socket, head);
    peer.on('error', () => socket.destroy());
    peer.on('message', event => peer.send(event.data));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  client = new WebSocket(`ws://127.0.0.1:${server.address().port}`);
  await once(client, 'open', { signal: AbortSignal.timeout(5000) });
  const received = once(client, 'message', { signal: AbortSignal.timeout(5000) });
  client.send('synthetic-local-firebase-transport');
  const [message] = await received;
  assert.equal(message.toString(), 'synthetic-local-firebase-transport');
});

test('security patches retain Joi validation and the PM2 systeminformation API', () => {
  const semver = require('semver');
  const Joi = require('joi');
  const system = require('systeminformation');
  assert.ok(semver.gte(Joi.version, '17.13.9'));
  assert.ok(semver.gte(require('systeminformation/package.json').version, '5.33.16'));
  const schema = Joi.object({ port: Joi.number().port().required(), enabled: Joi.boolean().default(false) });
  assert.deepEqual(schema.validate({ port: '5200' }).value, { port: 5200, enabled: false });
  assert.ok(schema.validate({ port: -1 }).error);
  assert.equal(typeof system.services, 'function');
  assert.equal(typeof system.currentLoad, 'function');
});

test('updated Express and Multer accept a file and reject oversized uploads', async t => {
  const app = express();
  app.post('/upload', multer({ storage: multer.memoryStorage(), limits: { fileSize: 1024 } }).single('file'),
    (req, res) => res.json({ size: req.file.size }));
  app.use((error, req, res, next) => res.status(413).json({ code: error.code }));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => { server.closeAllConnections(); server.close(); });
  await once(server, 'listening');
  for (const [size, status] of [[16, 200], [2048, 413]]) {
    const data = new FormData(); data.set('file', new Blob([Buffer.alloc(size)]), 'test.txt');
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/upload', {
      method: 'POST', body: data, signal: AbortSignal.timeout(5000),
    });
    assert.equal(response.status, status);
    const body = await response.json();
    if (status === 200) assert.equal(body.size, size);
    else assert.equal(body.code, 'LIMIT_FILE_SIZE');
  }
});

test('patched gRPC completes a local unary request used by Google client libraries', async t => {
  const encode = value => Buffer.from(JSON.stringify(value));
  const decode = value => JSON.parse(value.toString());
  const server = new grpc.Server();
  const definition = { echo: { path: '/security.Test/Echo', requestStream: false, responseStream: false,
    requestSerialize: encode, requestDeserialize: decode, responseSerialize: encode, responseDeserialize: decode } };
  server.addService(definition, { echo: (call, done) => done(null, call.request) });
  t.after(() => server.forceShutdown());
  const port = await new Promise((resolve, reject) => server.bindAsync('127.0.0.1:0', grpc.ServerCredentials.createInsecure(),
    (error, value) => error ? reject(error) : resolve(value)));
  const client = new grpc.Client('127.0.0.1:' + port, grpc.credentials.createInsecure());
  t.after(() => client.close());
  const result = await new Promise((resolve, reject) => client.makeUnaryRequest('/security.Test/Echo', encode, decode,
    { notification: 'synthetic' }, { deadline: Date.now() + 5000 }, (error, value) => error ? reject(error) : resolve(value)));
  assert.deepEqual(result, { notification: 'synthetic' });
});

test('ADOT can construct all instrumentations with the patched database packages', () => {
  const { createRequire } = require('node:module');
  const fromAdot = createRequire(require.resolve('@aws/aws-distro-opentelemetry-node-autoinstrumentation/register'));
  const { getNodeAutoInstrumentations } = fromAdot('@opentelemetry/auto-instrumentations-node');
  const instrumentations = getNodeAutoInstrumentations();
  assert.ok(instrumentations.some(item => item.instrumentationName === '@opentelemetry/instrumentation-pg'));
  for (const item of instrumentations) item.disable();
  assert.ok(require.resolve('@aws/aws-distro-opentelemetry-node-autoinstrumentation/register'));
});


test('native image and password modules work with the selected Node LTS', async () => {
  const sharp = require('sharp');
  const bcrypt = require('bcrypt');
  const image = await sharp({ create: { width: 2, height: 3, channels: 4, background: '#ffffff' } }).png().toBuffer();
  const metadata = await sharp(image).metadata();
  assert.equal(metadata.width, 2);
  assert.equal(metadata.height, 3);
  const hash = await bcrypt.hash('synthetic-test-only', 4);
  assert.equal(await bcrypt.compare('synthetic-test-only', hash), true);
  assert.equal(await bcrypt.compare('wrong-test-value', hash), false);
});

test('Swagger can serialize OpenAPI with the patched YAML major version', () => {
  const { createRequire } = require('node:module');
  const fromSwagger = createRequire(require.resolve('@nestjs/swagger'));
  const yaml = fromSwagger('js-yaml');
  const document = { openapi: '3.0.0', info: { title: 'Test', version: '1.0' }, paths: {} };
  assert.deepEqual(yaml.load(yaml.dump(document, { skipInvalid: true, noRefs: true })), document);
});
