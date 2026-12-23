import { UnauthorizedException } from '@nestjs/common';
import { FindOptionsWhere, IsNull } from 'typeorm';
import { User } from '../users/entities/user.entity';

export type AuthenticatedCredential =
  | { password: string }
  | { googleId: string }
  | { appleId: string };

/** Bind session issuance to the credential actually checked, not a stale read. */
export function authenticatedSessionWhere(
  user: User,
  credential: AuthenticatedCredential,
): FindOptionsWhere<User> {
  const keys = Object.keys(credential);
  if (
    keys.length !== 1 ||
    !['password', 'googleId', 'appleId'].includes(keys[0]) ||
    !Object.values(credential).every(value => typeof value === 'string' && value.length > 0)
  ) {
    throw authenticationChanged();
  }
  return {
    id: user.id,
    role: user.role,
    status: user.status,
    isActive: true,
    phone: user.phone ?? IsNull(),
    ...credential,
  };
}

export function authenticationChanged(): UnauthorizedException {
  return new UnauthorizedException({
    code: 'AUTHENTICATION_CHANGED',
    message: 'Le compte a changé pendant la connexion. Reconnectez-vous.',
  });
}

/** An email match is not permission to attach a new login identity. */
export function implicitOAuthLinkRefused(): UnauthorizedException {
  return new UnauthorizedException({
    code: 'OAUTH_ACCOUNT_LINK_REQUIRED',
    message: 'Utilisez votre connexion habituelle ou « PIN oublié ». La liaison automatique par email n’est pas autorisée.',
  });
}
