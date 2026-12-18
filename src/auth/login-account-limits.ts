import { createHash } from 'node:crypto';
import { loginPhone } from './login-phone';

export const LOGIN_ACCOUNT_WINDOW_MS = 900_000;
export const LOGIN_ACCOUNT_LIMIT = 20;

export function loginAccountLimitKey(phone: string, window = LOGIN_ACCOUNT_WINDOW_MS): string {
  const fingerprint = createHash('sha256').update(loginPhone(phone)).digest('hex');
  return `login:${window}:${fingerprint}`;
}
