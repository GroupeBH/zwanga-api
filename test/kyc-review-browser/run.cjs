'use strict';
// Real admin component and RTK client; disposable Chrome profile and synthetic
// loopback API only. No .env, account, provider call or actual KYC decision.
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const webpack = require('webpack');
const { IsolatedBrowser } = require('../jobs-e2e/browser.cjs');
const root = path.resolve(__dirname, '../..'),
  admin = path.resolve(root, '../zwanga-admin');
const chrome = process.env.KYC_REVIEW_TEST_CHROME;
if (!chrome)
  throw new Error('Set KYC_REVIEW_TEST_CHROME to the local Chrome executable');
const kycId = '00000000-0000-4000-8000-000000000001';
const writes = [];
let fresh = true,
  phase = 'pending';
let op = null;
function dossier() {
  return {
    kycId,
    userId: 'synthetic-user',
    localStatus: phase,
    fresh,
    canDecide: fresh,
    reviewVersion: 'a'.repeat(64),
    account: { firstName: 'Synthetic', lastName: 'Applicant' },
    files: [],
    archive: null,
    history: op ? [op] : [],
    summary: fresh
      ? {
          status: phase === 'approved' ? 'Approved' : 'In Review',
          documents: [
            {
              first_name: 'Synthetic',
              last_name: 'Applicant',
              document_number: 'TEST-ONLY',
              warnings: [],
              duplicateCount: 0,
            },
          ],
          checks: [
            {
              feature: 'liveness_checks',
              status: 'Approved',
              score: 99,
              warnings: [],
            },
          ],
          warnings: [],
          reviews: [],
        }
      : null,
  };
}
const compiler = webpack({
  mode: 'development',
  devtool: false,
  target: 'web',
  entry: path.join(__dirname, 'entry.tsx'),
  output: {
    path: path.join(root, 'tmp/kyc-review-browser'),
    filename: 'admin.js',
  },
  resolve: {
    extensions: ['.ts', '.tsx', '.js', '.mjs'],
    alias: { '@': admin },
    modules: [
      path.join(admin, 'node_modules'),
      path.join(root, 'node_modules'),
    ],
  },
  module: {
    rules: [
      {
        test: /\.tsx?$/,
        exclude: /node_modules/,
        use: path.resolve(__dirname, '../jobs-e2e/ts-loader.cjs'),
      },
      {
        test: /\.css$/,
        use: path.resolve(__dirname, '../jobs-e2e/css-loader.cjs'),
      },
    ],
  },
  plugins: [
    new webpack.DefinePlugin({
      'process.env.NEXT_PUBLIC_API_PUBLIC_URL': JSON.stringify('/api/v1'),
    }),
  ],
});
async function main() {
  await new Promise((resolve, reject) =>
    compiler.run((error, stats) =>
      compiler.close(() =>
        error || stats.hasErrors()
          ? reject(
              error ?? new Error(stats.toString({ all: false, errors: true })),
            )
          : resolve(),
      ),
    ),
  );
  const bundle = readFileSync(
    path.join(root, 'tmp/kyc-review-browser/admin.js'),
  );
  const server = createServer(async (req, res) => {
    if (req.url === '/') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(
        '<meta charset="utf-8"><div id="root"></div><script src="/admin.js"></script>',
      );
      return;
    }
    if (req.url === '/admin.js') {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.end(bundle);
      return;
    }
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'no-store');
    if (
      req.method === 'GET' &&
      req.url === `/api/v1/admin/kyc/${kycId}/review`
    ) {
      res.end(JSON.stringify(dossier()));
      return;
    }
    if (
      req.method === 'PUT' &&
      req.url === `/api/v1/admin/kyc/${kycId}/verify`
    ) {
      let body = '';
      for await (const chunk of req) body += chunk;
      const value = JSON.parse(body);
      writes.push(value);
      op = {
        id: value.operationId,
        approved: value.approved,
        reason: value.reason,
        state: 'blocked',
        errorCode: 'DIDIT_WRITE_PERMISSION_REQUIRED',
      };
      res.end(
        JSON.stringify({
          id: kycId,
          userId: 'synthetic-user',
          status: 'pending',
          synchronization: op,
        }),
      );
      return;
    }
    if (
      req.method === 'POST' &&
      op &&
      req.url === `/api/v1/admin/kyc/${kycId}/review/decisions/${op.id}/retry`
    ) {
      phase = 'approved';
      op = { ...op, state: 'synced', errorCode: null };
      res.end(
        JSON.stringify({
          id: kycId,
          userId: 'synthetic-user',
          status: phase,
          synchronization: op,
        }),
      );
      return;
    }
    res.statusCode = 404;
    res.end('{}');
  });
  const browser = new IsolatedBrowser();
  try {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    await browser.start(chrome, origin);
    await browser.send('Page.navigate', { url: origin + '/' });
    await browser.until("document.body.innerText.includes('TEST-ONLY')");
    await browser.fill(
      'textarea',
      'Pièce et selfie vérifiés sur le dossier synthétique.',
    );
    await browser.click('Valider dans les deux systèmes');
    await browser.until(
      "document.body.innerText.includes('Valider dans Zwanga et Didit ?')",
    );
    await browser.click('Confirmer la décision');
    await browser.until(
      "document.body.innerText.includes('DIDIT_WRITE_PERMISSION_REQUIRED')",
    );
    assert.equal(writes.length, 1);
    assert.equal(writes[0].approved, true);
    assert.ok(writes[0].operationId);
    assert.equal(
      await browser.evaluate(
        "[...document.querySelectorAll('button')].find(b=>b.textContent==='Refuser dans les deux systèmes').disabled",
      ),
      true,
    );
    assert.equal(
      await browser.evaluate(
        "document.body.innerText.includes('Décision confirmée dans Didit')",
      ),
      false,
    );
    await browser.click('Reprendre la synchronisation');
    await browser.until(
      "document.body.innerText.includes('Décision confirmée dans Didit et enregistrée dans Zwanga.')",
    );
    assert.equal(writes.length, 1, 'Retry must not create another decision');
    fresh = false;
    await browser.click('Actualiser le dossier');
    await browser.until(
      "document.body.innerText.includes('Didit est indisponible')",
    );
    assert.equal(
      await browser.evaluate(
        "[...document.querySelectorAll('button')].find(b=>b.textContent==='Valider dans les deux systèmes').disabled",
      ),
      true,
    );
    assert.deepEqual(browser.errors, []);
    console.log(
      'Browser passed: evidence rendering, justified confirmation, pending/blocked state, same-operation retry, confirmed result, unavailable-provider guard. Synthetic API only.',
    );
  } finally {
    await browser.stop();
    await new Promise((resolve) => server.close(resolve));
  }
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
