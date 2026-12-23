import { DataSource } from 'typeorm';
import { IsolatedPostgres } from '../../test/isolated-postgres';
import { typeOrmEntities } from '../database/entities';
import { User, UserRole, UserStatus } from '../users/entities/user.entity';
import { Booking } from '../bookings/entities/booking.entity';
import { Notification } from '../notifications/entities/notification.entity';
import { SupportTicket } from '../support/entities/support-ticket.entity';
import { SupportTicketMessage } from '../support/entities/support-ticket-message.entity';
import { ticketMessagePage } from '../support/ticket-message-page';
import { Conversation, ConversationType } from './entities/conversation.entity';
import { ConversationParticipant } from './entities/conversation-participant.entity';
import { Message } from './entities/message.entity';
import { ChatService } from './chat.service';

const bin = process.env.AUDIT_TEST_POSTGRES_BIN;
(bin ? describe : describe.skip)(
  'isolated chat outbox and support visibility',
  () => {
    const cluster = new IsolatedPostgres(bin!);
    let db: DataSource, user: User, agent: User;
    beforeAll(async () => {
      db = await cluster.start();
      db.setOptions({ entities: typeOrmEntities });
      await (db as any).buildMetadatas();
      await db.query('CREATE EXTENSION postgis; CREATE EXTENSION "uuid-ossp"');
      await db.synchronize();
      [user, agent] = await db.getRepository(User).save(
        [UserRole.PASSENGER, UserRole.ADMIN].map((role) => ({
          firstName: 'Synthetic',
          lastName: 'Test',
          status: UserStatus.ACTIVE,
          role,
          isActive: true,
        })),
      );
    }, 120000);
    afterAll(() => cluster.stop(), 40000);

    it('commits chat with exactly one safe notification and rolls back on outbox failure', async () => {
      const realtime = { publish: jest.fn() };
      const service = new ChatService(
        db.getRepository(Message),
        db.getRepository(Conversation),
        db.getRepository(ConversationParticipant),
        db.getRepository(Booking),
        db.getRepository(User),
        {} as any,
        realtime as any,
      );
      const chat = await db
        .getRepository(Conversation)
        .save({ type: ConversationType.SUPPORT, title: 'private subject' });
      await db
        .getRepository(ConversationParticipant)
        .insert(
          [user, agent].map((p) => ({ conversationId: chat.id, userId: p.id })),
        );
      const sent = await service.sendConversationMessage(
        chat.id,
        user.id,
        'private text',
      );
      const notices = await db.getRepository(Notification).find();
      expect(notices).toHaveLength(1);
      expect(notices[0]).toMatchObject({
        userId: agent.id,
        eventKey: `chat:${sent.id}:${agent.id}`,
        fcmToken: '',
      });
      expect(JSON.stringify(notices)).not.toContain('private');
      await db.query(
        'ALTER TABLE notifications ADD CONSTRAINT synthetic_failure CHECK (false) NOT VALID',
      );
      try {
        await expect(
          service.sendConversationMessage(chat.id, user.id, 'another'),
        ).rejects.toThrow();
        expect(await db.getRepository(Message).count()).toBe(1);
        expect(realtime.publish).toHaveBeenCalledTimes(1);
      } finally {
        await db.query(
          'ALTER TABLE notifications DROP CONSTRAINT synthetic_failure',
        );
      }
    });

    it('hides support messages, previews and counts after a legacy customer invitation', async () => {
      const service = new ChatService(
        db.getRepository(Message), db.getRepository(Conversation),
        db.getRepository(ConversationParticipant), db.getRepository(Booking),
        db.getRepository(User), {} as any,
      );
      const chat = await db.getRepository(Conversation).save({ type: ConversationType.SUPPORT });
      const outsider = await db.getRepository(User).save({
        firstName: 'New', lastName: 'Customer', role: UserRole.PASSENGER,
        status: UserStatus.ACTIVE, isActive: true,
      });
      const members = db.getRepository(ConversationParticipant);
      await members.insert([user, agent].map(p => ({ conversationId: chat.id, userId: p.id })));
      const before = await service.listConversations(user.id, {});
      expect(before.data.map(item => item.id)).toContain(chat.id);
      await members.insert({ conversationId: chat.id, userId: outsider.id });
      await expect(service.getConversationMessages(chat.id, outsider.id)).rejects.toMatchObject({ status: 403 });
      await expect(service.getConversation(user.id, chat.id)).rejects.toMatchObject({ status: 403 });
      expect(await service.listConversations(outsider.id, {})).toMatchObject({ data: [], meta: { total: 0 } });
      const after = await service.listConversations(user.id, {});
      expect(after.meta.total).toBe(before.meta.total - 1);
      expect(after.data.map(item => item.id)).not.toContain(chat.id);
    });

    it('returns a stable cursor across timestamp ties and hides internal notes before paging', async () => {
      const ticket = await db
        .getRepository(SupportTicket)
        .save({ userId: user.id, subject: 'Test' });
      const repo = db.getRepository(SupportTicketMessage);
      await repo.insert(
        ['one', 'two', 'three', 'note'].map((content) => ({
          content,
          ticketId: ticket.id,
          senderId: user.id,
          isInternal: content === 'note',
          createdAt: new Date('2026-01-01T01:01:01Z'),
        })),
      );
      const first = await ticketMessagePage(repo, ticket.id, false, {
        limit: 2,
      });
      expect(first.messages).toHaveLength(2);
      expect(first.messages[0].sender.id).toBe(user.id);
      expect(first.nextCursor).toBeTruthy();
      const second = await ticketMessagePage(repo, ticket.id, false, {
        limit: 2,
        before: first.nextCursor!,
      });
      expect(second.nextCursor).toBeNull();
      expect(
        [...first.messages, ...second.messages].map((m) => m.content).sort(),
      ).toEqual(['one', 'three', 'two']);
      expect(
        (await ticketMessagePage(repo, ticket.id, true, {})).messages,
      ).toHaveLength(4);
    });
  },
);
