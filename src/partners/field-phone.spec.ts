import {
  canonicalFieldPhone,
  fieldPhoneVariants,
  whatsappNumber,
} from './field-phone';

describe('field lead phone matching', () => {
  it.each([
    '0812345678',
    '+243812345678',
    '243812345678',
    '00243812345678',
    '812345678',
  ])('normalizes %s', (value) => {
    expect(canonicalFieldPhone(value)).toBe('+243812345678');
  });
  it('matches every accepted Zwanga account spelling', () => {
    expect(fieldPhoneVariants('+243812345678')).toEqual(
      expect.arrayContaining(['0812345678', '+243812345678', '00243812345678']),
    );
  });
});

describe('whatsapp number', () => {
  it.each(['0812345678', '+243 81 234 5678', '00243812345678', '812345678'])(
    'turns the RDC number %s into wa.me digits',
    (value) => {
      expect(whatsappNumber(value)).toBe('243812345678');
    },
  );
  it.each([
    ['+33 6 12 34 56 78', '33612345678'],
    ['0032470123456', '32470123456'],
  ])('keeps the explicit international number %s', (value, expected) => {
    expect(whatsappNumber(value)).toBe(expected);
  });
  it.each([null, undefined, '', '12345', '0612345678', '+1234', 'whatsapp'])(
    'rejects %p',
    (value) => {
      expect(whatsappNumber(value)).toBeNull();
    },
  );
});
