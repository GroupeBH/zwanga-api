import { EventEmitter } from 'node:events';
import express from 'express';
import request from 'supertest';
import { clientErrorSummary } from './http-client-errors';
import { exposeApiDocs } from './http-security';

describe('HTTP client error summaries', () => {
  afterEach(() => { jest.useRealTimers(); });

  it('logs only the route template, response status, method and count', async () => {
    const lines: string[] = [];
    const app = express();
    app.use(clientErrorSummary(line => lines.push(line)));
    app.get('/trips/:id', (_req, res) => res.sendStatus(401));
    app.get('/other', (_req, res) => res.sendStatus(500));
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    await request(app).get('/trips/private?token=a').set('Authorization', 'example').expect(401);
    await request(app).get('/trips/second').expect(401);
    await request(app).get('/unknown/secret').expect(404);
    await request(app).get('/other').expect(500);
    expect(lines).toHaveLength(0);
    jest.advanceTimersByTime(60_000);
    expect(lines).toEqual([
      'HTTP_CLIENT_ERRORS status=401 method=GET route=/trips/:id count=2',
      'HTTP_CLIENT_ERRORS status=404 method=GET route=unmatched count=1',
    ]);
  });

  it('bounds the number of groups and resets on the next window', () => {
    jest.useFakeTimers();
    const lines: string[] = [];
    const middleware = clientErrorSummary(line => lines.push(line));
    const hit = (n: number) => {
      const res = Object.assign(new EventEmitter(), { statusCode: 429 });
      middleware({ method: 'POST', route: { path: '/route' + n } } as any, res as any, jest.fn());
      res.emit('finish');
    };
    for (let i = 0; i < 130; i++) hit(i);
    jest.advanceTimersByTime(60_000);
    expect(lines).toHaveLength(129);
    expect(lines.pop()).toBe('HTTP_CLIENT_ERRORS overflow count=2');
    hit(129);
    jest.advanceTimersByTime(60_000);
    expect(lines.pop()).toBe('HTTP_CLIENT_ERRORS status=429 method=POST route=/route129 count=1');
  });

  it('exposes Swagger only in explicitly selected development and test modes', () => {
    for (const env of [undefined, '', 'production', 'staging']) expect(exposeApiDocs(env)).toBe(false);
    for (const env of ['test', 'development']) expect(exposeApiDocs(env)).toBe(true);
  });
});
