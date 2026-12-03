import { BadRequestException } from '@nestjs/common';
import { registerDecorator } from 'class-validator';
import { createHash } from 'node:crypto';
import { normalizeLegalName } from '../legal-identity.util';

export const PROFILE_NAME_MESSAGE =
  'Saisissez votre véritable prénom et nom, sans suite de clavier, chiffres ni caractères répétés. Si votre nom est refusé à tort, contactez le support.';
export const PROFILE_NAME_POLICY_VERSION = 1;

/** Deliberately narrow: no dictionary, vowel requirement, case or origin inference.
 * This detects obvious junk, not whether a person's identity is genuine. KYC remains authoritative. */
export function profileNameIssue(value: unknown): string | null {
  if (typeof value !== 'string') return 'missing';
  const name = normalizeLegalName(value);
  if (!name || name.length > 100) return 'length';
  if (
    !/^[\p{L}\p{M} .\u0027\u2019\u02bc\u00b7\u002d\u2010\u2011\u200c\u200d]+$/u.test(
      name,
    ) ||
    !/\p{L}/u.test(name)
  )
    return 'format';
  const words = name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[\s.'’ʼ·‐‑-]+/);
  for (const word of words) {
    if (/([a-z])\1{3,}/.test(word)) return 'repetition';
    if (
      /^[xzcvb]{6,}$/.test(word) ||
      /^(?:(?:qwerty|azerty|qwertz|asdfgh|qsdfgh|zxcvbn|wxcvbn)[a-z]*)$/.test(
        word,
      )
    )
      return 'keyboard';
    if (
      /^(?:testtest|testuser|firstname|lastname|votrenom|votreprenom|xxxx|yyyy|zzzz)$/.test(
        word,
      )
    )
      return 'placeholder';
  }
  return null;
}

export function assertProfileName(
  value: unknown,
  field: 'firstName' | 'lastName',
): void {
  if (profileNameIssue(value))
    throw new BadRequestException({
      code: 'PROFILE_NAME_INVALID',
      message: PROFILE_NAME_MESSAGE,
      field,
    });
}

export function assertProfileNames(
  firstName: unknown,
  lastName: unknown,
): void {
  assertProfileName(firstName, 'firstName');
  assertProfileName(lastName, 'lastName');
}

export function IsPlausibleProfileName(): PropertyDecorator {
  return (target, property) =>
    registerDecorator({
      name: 'isPlausibleProfileName',
      target: target.constructor,
      propertyName: String(property),
      options: { message: PROFILE_NAME_MESSAGE },
      validator: { validate: (value) => profileNameIssue(value) === null },
    });
}

export function profileNameFingerprint(
  firstName: string,
  lastName: string,
): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        PROFILE_NAME_POLICY_VERSION,
        normalizeLegalName(firstName).toLowerCase(),
        normalizeLegalName(lastName).toLowerCase(),
      ]),
    )
    .digest('hex');
}
