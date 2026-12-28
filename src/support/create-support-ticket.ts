import { BadRequestException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import type { CreateSupportTicketDto } from './dto/support-ticket.dto';
import { SupportTicket, SupportTicketStatus } from './entities/support-ticket.entity';
import { SupportTicketMessage } from './entities/support-ticket-message.entity';

export async function createSupportTicket(
  manager: EntityManager,
  userId: string,
  dto: CreateSupportTicketDto,
): Promise<SupportTicket> {
  if (!dto.message?.trim() || Array.from(dto.message).length > 4000) {
    throw new BadRequestException('Le message doit contenir entre 1 et 4 000 caractères.');
  }
  const tickets = manager.getRepository(SupportTicket);
  const messages = manager.getRepository(SupportTicketMessage);
  const now = new Date();

  const ticket = tickets.create({
    userId,
    subject: dto.subject.trim(),
    category: dto.category,
    priority: dto.priority,
    status: SupportTicketStatus.OPEN,
    lastMessageAt: now,
  });

  const savedTicket = await tickets.save(ticket);

  const initialMessage = messages.create({
    ticketId: savedTicket.id,
    senderId: userId,
    content: dto.message.trim(),
    isInternal: false,
  });

  await messages.save(initialMessage);

  return savedTicket;
}
