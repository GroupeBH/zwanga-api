import type { Repository } from 'typeorm';
import { decodeMessageCursor } from '../chat/message-page';
import type { TicketMessagesQueryDto } from './dto/support-ticket.dto';
import type { SupportTicketMessage } from './entities/support-ticket-message.entity';

export async function ticketMessagePage(
  repository: Repository<SupportTicketMessage>,
  ticketId: string,
  admin: boolean,
  options: TicketMessagesQueryDto,
) {
  const size = options.limit ?? 50;
  const limit = Number.isInteger(size) ? Math.max(1, Math.min(100, size)) : 50;
  const cursor = decodeMessageCursor(options.before);
  const query = repository
    .createQueryBuilder('message')
    .leftJoin('message.sender', 'sender')
    .addSelect([
      'sender.id',
      'sender.firstName',
      'sender.lastName',
      'sender.role',
    ])
    .addSelect(
      `to_char(message.createdAt, 'YYYY-MM-DD"T"HH24:MI:SS.US')`,
      'cursorTime',
    )
    .where('message.ticketId = :ticketId', { ticketId });
  if (!admin) query.andWhere('message.isInternal = false');
  if (cursor) {
    query.andWhere(
      '(message.createdAt, message.id) < (:at::timestamp, :id::uuid)',
      cursor,
    );
  }
  // The sender join is many-to-one, so each limited SQL row is one message.
  const { entities, raw } = await query
    .orderBy('message.createdAt', 'DESC')
    .addOrderBy('message.id', 'DESC')
    .limit(limit + 1)
    .getRawAndEntities();
  const nextCursor =
    entities.length > limit
      ? Buffer.from(
          JSON.stringify({
            at: raw[limit - 1].cursorTime,
            id: entities[limit - 1].id,
          }),
        ).toString('base64url')
      : null;
  return { messages: entities.slice(0, limit).reverse(), nextCursor };
}
