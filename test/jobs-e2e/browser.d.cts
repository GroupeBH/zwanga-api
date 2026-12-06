/** Types for the shared, isolated Chromium harness (no application/browser globals). */
export class IsolatedBrowser {
  socket: WebSocket;
  errors: string[];
  blocked: number;
  requests: Array<{ url: string; method: string; postData?: string }>;
  start(
    executable: string,
    origin: string,
    allowPort?: (port: number) => void,
  ): Promise<void>;
  send(
    method: string,
    params?: Record<string, unknown>,
    sessionId?: string | null,
  ): Promise<unknown>;
  evaluate<T = unknown>(expression: string): Promise<T>;
  until(expression: string, timeout?: number): Promise<void>;
  click(text: string): Promise<unknown>;
  fill(selector: string, value: string): Promise<unknown>;
  screenshot(file: string): Promise<void>;
  stop(): Promise<void>;
}
