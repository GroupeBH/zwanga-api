import { NEVER, of, throwError } from 'rxjs';
import { MessagingService } from './messaging.service';

describe('bounded provider messaging', () => {
  function fixture() {
    const post = jest.fn();
    const settings = {
      WHATSAPP_ENABLED: 'false',
      KECCEL_TOKEN: 'test',
      KECCEL_FROM: 'test',
    };
    return {
      post,
      service: new MessagingService(
        { post } as any,
        { get: (key) => settings[key] } as any,
        { sendGuestText: jest.fn() } as any,
      ),
    };
  }
  it('sends guest invites and codes through the selected transport without falling back or retrying', async () => {
    const post = jest.fn();
    const sendGuestText = jest.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('timeout'));
    const settings = { GUEST_SMS_PROVIDER: 'mobishastra', KECCEL_TOKEN: 'test', KECCEL_FROM: 'test' };
    const service = new MessagingService({ post } as any, { get: key => settings[key] } as any, { sendGuestText } as any);
    expect(await service.sendGuestMessage('sms', '+243810000000', 'Invitation')).toBe(true);
    expect(sendGuestText).toHaveBeenCalledWith('243810000000', 'Invitation');
    expect(await service.sendGuestMessage('sms', '+243810000000', 'Code')).toBe(false);
    expect(await service.sendGuestMessage('sms', '+33100000000', 'Code')).toBe(false);
    settings.GUEST_SMS_PROVIDER = 'unknown';
    expect(await service.sendGuestMessage('sms', '+243810000000', 'Invitation')).toBe(false);
    expect(sendGuestText).toHaveBeenCalledTimes(2);
    expect(post).not.toHaveBeenCalled();
  });

  it('keeps guest channel receipts separate and sends an approved WhatsApp template', async () => {
    const post = jest.fn()
      .mockReturnValueOnce(of({ data: { status: 'SENT' } }))
      .mockReturnValueOnce(of({ data: { messages: [{ status: { groupId: 1 } }] } }))
      .mockReturnValueOnce(of({ data: { messages: [{ status: { groupId: 5 } }] } }));
    const settings = { KECCEL_TOKEN: 'test', KECCEL_FROM: 'test', INFOBIP_BASE_URL: 'https://example.invalid',
      INFOBIP_API_KEY: 'test', GUEST_WHATSAPP_TEMPLATE: 'guest_invite' };
    const service = new MessagingService({ post } as any, { get: (key) => settings[key] } as any,
      { sendGuestText: jest.fn() } as any);
    expect(await service.sendGuestMessage('sms', '+243810000000', 'test')).toBe(true);
    expect(await service.sendGuestMessage('whatsapp', '+243810000000', 'test')).toBe(true);
    expect(post.mock.calls[1][0]).toBe('https://example.invalid/whatsapp/1/message/template');
    expect(post.mock.calls[1][1].messages[0].content).toMatchObject({
      templateName: 'guest_invite', templateData: { body: { placeholders: ['test'] } },
    });
    expect(await service.sendGuestMessage('whatsapp', '+243810000000', 'test')).toBe(false);
    expect(await service.sendGuestMessage('sms', 'invalid', 'test')).toBe(false);
    for (const channel of ['sms', 'whatsapp'] as const)
      expect(await service.sendGuestMessage(channel, '+33100000000', 'test')).toBe(false);
    expect(post).toHaveBeenCalledTimes(3);
  });
  it('times out a stalled provider and never retries an ambiguous delivery', async () => {
    jest.useFakeTimers();
    try {
      const { post, service } = fixture();
      post.mockReturnValue(NEVER);
      const result = service.sendMessage('+243000000000', 'test');
      await jest.advanceTimersByTimeAsync(5501);
      expect(await result).toBe(false);
      expect(post).toHaveBeenCalledTimes(1);
      expect(post).toHaveBeenCalledWith(
        expect.any(String),
        expect.anything(),
        expect.objectContaining({ timeout: 5000 }),
      );
    } finally {
      jest.useRealTimers();
    }
  });
  it.each([401, 429, 500, undefined])(
    'does not replay a POST on provider/network failure %s',
    async (status) => {
      const { post, service } = fixture();
      post.mockReturnValue(
        throwError(() => ({ response: status ? { status } : undefined })),
      );
      expect(await service.sendMessage('+243000000000', 'test')).toBe(false);
      expect(post).toHaveBeenCalledTimes(1);
    },
  );
  it('preserves the encoding fallback on an explicit unsupported-format rejection', async () => {
    const { post, service } = fixture();
    post
      .mockReturnValueOnce(throwError(() => ({ response: { status: 415 } })))
      .mockReturnValueOnce(of({ data: { status: 'SENT' } }));
    expect(await service.sendMessage('+243000000000', 'test')).toBe(true);
    expect(post).toHaveBeenCalledTimes(2);
  });
});
