// BE-038: test builder/parser VietQR EMVCo (round-trip + CRC + validation).
import { describe, expect, it } from 'vitest';
import { buildVietqrPayload, crc16Ccitt, normalizeVietqrContent, parseVietqrPayload } from './vietqr';

describe('vietqr emvco', () => {
  it('build → parse lại được amount + content, CRC hợp lệ', () => {
    const payload = buildVietqrPayload({
      bankBin: '970436',
      bankAccount: '19038888',
      amount: 125000,
      content: 'T-2026-000123',
    });
    const parsed = parseVietqrPayload(payload);
    expect(parsed.crcValid).toBe(true);
    expect(parsed.amount).toBe(125000);
    expect(parsed.content).toBe('T-2026-000123');
  });

  it('payload chứa BIN+STK và mã tiền tệ VND', () => {
    const payload = buildVietqrPayload({
      bankBin: '970422',
      bankAccount: '1234567890',
      amount: 10000,
      content: 'TEST',
    });
    expect(payload).toContain('9704221234567890');
    expect(payload).toContain('5303704');
    expect(payload).toContain('A000000727');
  });

  it('CRC16-CCITT vector chuẩn (123456789 → 29B1)', () => {
    expect(crc16Ccitt('123456789')).toBe('29B1');
  });

  it('từ chối BIN sai / STK sai / amount 0', () => {
    expect(() => buildVietqrPayload({ bankBin: '12345', bankAccount: '19038888', amount: 1000, content: 'T-1' })).toThrow();
    expect(() => buildVietqrPayload({ bankBin: '970436', bankAccount: 'ABC', amount: 1000, content: 'T-1' })).toThrow();
    expect(() => buildVietqrPayload({ bankBin: '970436', bankAccount: '19038888', amount: 0, content: 'T-1' })).toThrow();
  });

  it('normalize content: uppercase + bỏ space + cắt 25 ký tự', () => {
    expect(normalizeVietqrContent('t-2026-000123')).toBe('T-2026-000123');
    expect(normalizeVietqrContent('T 2026 000123')).toBe('T2026000123');
    expect(normalizeVietqrContent('A'.repeat(30)).length).toBe(25);
  });
});
