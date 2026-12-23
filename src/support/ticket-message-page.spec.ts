import { ForbiddenException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { SupportService } from './support.service';
import { ticketMessagePage } from './ticket-message-page';
import {
  AddSupportTicketMessageDto,
  CreateSupportTicketDto,
  TicketMessagesQueryDto,
} from './dto/support-ticket.dto';

const id = '00000000-0000-4000-8000-000000000001';
const at = '2026-01-02T12:00:00.123456';
const fixture = () => {
  const q = {
    leftJoin: jest.fn().mockReturnThis(),
    addSelect: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockReturnThis(),
    addOrderBy: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    getRawAndEntities: jest.fn().mockResolvedValue({
      entities: [{ id: 'new' }, { id }, { id: 'old' }],
      raw: [{}, { cursorTime: at }, {}],
    }),
  };
  return { q, repo: { createQueryBuilder: jest.fn(() => q) } as any };
};

describe('support message visibility and pagination', () => {
  it('filters notes before the limit and preserves microseconds in the cursor', async () => {
    const { repo, q } = fixture();
    const page = await ticketMessagePage(repo, 'ticket', false, { limit: 2 });
    expect(q.andWhere).toHaveBeenCalledWith('message.isInternal = false');
    expect(q.limit).toHaveBeenCalledWith(3);
    expect(page.messages.map((m) => m.id)).toEqual([id, 'new']);
    expect(
      JSON.parse(Buffer.from(page.nextCursor!, 'base64url').toString()),
    ).toEqual({ at, id });
  });
  it('binds only the timestamp and id from a cursor and bounds the admin page', async () => {
    const { repo, q } = fixture();
    const before = Buffer.from(
      JSON.stringify({ at, id, ticketId: 'other' }),
    ).toString('base64url');
    const page = await ticketMessagePage(repo, 'ticket', true, {
      limit: 5000,
      before,
    });
    expect(q.where).toHaveBeenCalledWith(expect.any(String), {
      ticketId: 'ticket',
    });
    expect(q.andWhere).toHaveBeenCalledTimes(1);
    expect(q.andWhere).toHaveBeenCalledWith(expect.any(String), { at, id });
    expect(q.limit).toHaveBeenCalledWith(101);
    expect(page.nextCursor).toBeNull();
  });
  it('checks ownership before reading a single message', async () => {
    const { repo } = fixture();
    const service = Object.assign(Object.create(SupportService.prototype), {
      ticketRepository: {
        findOne: jest.fn().mockResolvedValue({ userId: 'owner' }),
      },
      messageRepository: repo,
    });
    await expect(
      service.getUserTicket('stranger', 'ticket'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(repo.createQueryBuilder).not.toHaveBeenCalled();
  });
  it('rejects oversized or blank input, invalid booleans and excessive pages', () => {
    for (const message of ['  ', 'x'.repeat(4001)]) {
      expect(
        validateSync(
          plainToInstance(CreateSupportTicketDto, { subject: 'test', message }),
        ),
      ).not.toHaveLength(0);
      expect(
        validateSync(
          plainToInstance(AddSupportTicketMessageDto, { content: message }),
        ),
      ).not.toHaveLength(0);
    }
    expect(
      validateSync(
        plainToInstance(AddSupportTicketMessageDto, {
          content: 'ok',
          isInternal: 'false',
        }),
      ),
    ).not.toHaveLength(0);
    expect(
      validateSync(plainToInstance(TicketMessagesQueryDto, { limit: '101' })),
    ).not.toHaveLength(0);
  });
});
