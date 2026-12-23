import { ForbiddenException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { createHash } from 'node:crypto';
import { User, UserRole, UserStatus } from '../users/entities/user.entity';
import { OtpService } from './otp.service';
import { financeIntent } from './finance-intent';
import type { FinanceAction } from './finance-actions';
export { financeIntent } from './finance-intent';
export type { FinanceAction } from './finance-actions';

@Injectable()
export class FinanceOtpService {
  constructor(
    @InjectRepository(User) private readonly users: Repository<User>,
    private readonly otp: OtpService,
  ) {}

  private async actor(actorId: string) {
    if (!actorId)
      throw new ForbiddenException('Authentification administrateur requise.');
    const actor = await this.users.findOne({
      where: { id: actorId },
      select: [
        'id',
        'role',
        'status',
        'isActive',
        'passwordChangeRequired',
        'phone',
      ],
    });
    if (
      !actor ||
      actor.role !== UserRole.SUPER_ADMIN ||
      !actor.isActive ||
      actor.passwordChangeRequired ||
      actor.status !== UserStatus.ACTIVE
    )
      throw new ForbiddenException(
        'Confirmation réservée au super administrateur actif.',
      );
    if (!actor.phone)
      throw new ForbiddenException(
        'Numéro de sécurité administrateur manquant.',
      );
    return actor;
  }
  private binding(
    actorId: string,
    action: FinanceAction,
    payload: unknown,
    targetId?: string,
  ) {
    return createHash('sha256')
      .update(
        JSON.stringify([actorId, financeIntent(action, payload, targetId)]),
      )
      .digest('hex');
  }
  async send(
    actorId: string,
    action: FinanceAction,
    payload: unknown,
    targetId?: string,
  ) {
    const actor = await this.actor(actorId);
    const binding = this.binding(actorId, action, payload, targetId);
    const result = await this.otp.sendOtp(
      actor.phone,
      'admin_finance',
      binding,
    );
    return { ...result, maskedPhone: `***${actor.phone.slice(-3)}` };
  }
  async verify(
    actorId: string,
    action: FinanceAction,
    payload: Record<string, unknown>,
    targetId?: string,
  ) {
    const actor = await this.actor(actorId);
    const binding = this.binding(actorId, action, payload, targetId);
    if (typeof payload.otpCode !== 'string' || !/^\d{6}$/.test(payload.otpCode))
      throw new ForbiddenException({
        code: 'FINANCE_OTP_REQUIRED',
        message:
          'Confirmez cette opération avec le code SMS envoyé au super administrateur.',
      });
    const result = await this.otp.verifyOtp(
      actor.phone,
      payload.otpCode,
      'admin_finance',
      binding,
    );
    if (!result.valid)
      throw new ForbiddenException({
        code: 'FINANCE_OTP_INVALID',
        message:
          'Code incorrect, expiré ou lié à une autre opération. Demandez un nouveau code.',
      });
  }
}
