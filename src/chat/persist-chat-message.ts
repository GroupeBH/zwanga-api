import { ForbiddenException } from '@nestjs/common';
import { EntityManager, In } from 'typeorm';
import { enqueueTransactionalNotifications } from '../notifications/transactional-notification';
import { ConversationParticipant } from './entities/conversation-participant.entity';
import { Conversation } from './entities/conversation.entity';
import { Message } from './entities/message.entity';
import { messageResponse } from './message-response';

export function persistChatMessage(
  db: EntityManager,
  conversation: Conversation,
  authorized: ConversationParticipant[],
  senderId: string,
  content: string,
) {
  return db.transaction(async (manager) => {
    const { id: conversationId, bookingId } = conversation;
    const messages = manager.getRepository(Message);
    const saved = await messages.save(
      messages.create({
        conversationId,
        bookingId,
        senderId,
        content,
      }),
    );
    await manager.update(Conversation, conversationId, {
      lastMessageAt: saved.createdAt,
    });
    const membership = await manager.update(
      ConversationParticipant,
      { conversationId, userId: senderId },
      { lastReadAt: saved.createdAt },
    );
    if (!membership.affected)
      throw new ForbiddenException('Conversation quittée.');

    const recipients = await manager
      .getRepository(ConversationParticipant)
      .find({
        where: { conversationId, userId: In(authorized.map((p) => p.userId)) },
        select: ['userId', 'isMuted'],
      });
    const notifications = recipients
      .filter((p) => !p.isMuted && p.userId !== senderId)
      .map(({ userId }) => ({
        eventKey: `chat:${saved.id}:${userId}`,
        userId,
        title: 'Nouveau message sur Zwanga',
        body: 'Ouvrez la conversation pour lire le message.',
        data: {
          conversationId,
          messageId: saved.id,
          bookingId: bookingId ?? '',
        },
      }));
    for (let i = 0; i < notifications.length; i += 100) {
      await enqueueTransactionalNotifications(
        manager,
        notifications.slice(i, i + 100),
      );
    }
    const message = await messages.findOneOrFail({
      where: { id: saved.id },
      relations: ['sender'],
    });
    return {
      recipients: recipients.map((p) => p.userId),
      response: messageResponse(message),
    };
  });
}
