// Unit test cho normalizeDiscountReason (BE-025, nối FE-030 C4).
import { describe, expect, it } from 'vitest';
import { DiscountReasonError, normalizeDiscountReason } from './discount-reason';

describe('normalizeDiscountReason', () => {
  it('giảm = 0 → null (bỏ qua cả khi client gửi kèm lý do)', () => {
    expect(normalizeDiscountReason(0, 'Khách quen')).toBeNull();
    expect(normalizeDiscountReason(0, undefined)).toBeNull();
  });

  it('giảm âm/NaN → null', () => {
    expect(normalizeDiscountReason(-1000, 'x')).toBeNull();
    expect(normalizeDiscountReason(NaN, 'x')).toBeNull();
  });

  it('giảm > 0 thiếu lý do → lỗi message Việt', () => {
    for (const raw of [undefined, null, '', '   ']) {
      try {
        normalizeDiscountReason(5000, raw);
        expect.unreachable(`phải ném lỗi với input ${JSON.stringify(raw)}`);
      } catch (e) {
        expect(e).toBeInstanceOf(DiscountReasonError);
        expect((e as Error).message).toBe('Vui lòng nhập lý do giảm giá khi có giảm giá.');
      }
    }
  });

  it('lý do > 200 ký tự → lỗi message Việt', () => {
    try {
      normalizeDiscountReason(5000, 'a'.repeat(201));
      expect.unreachable('phải ném lỗi khi quá 200 ký tự');
    } catch (e) {
      expect(e).toBeInstanceOf(DiscountReasonError);
      expect((e as Error).message).toBe('Lý do giảm giá tối đa 200 ký tự.');
    }
  });

  it('lý do hợp lệ → trim + giữ nguyên nội dung', () => {
    expect(normalizeDiscountReason(5000, '  Khách quen  ')).toBe('Khách quen');
    expect(normalizeDiscountReason(5000, 'a'.repeat(200))).toBe('a'.repeat(200));
  });

  it('input không phải string khi giảm > 0 → lỗi thiếu lý do', () => {
    expect(() => normalizeDiscountReason(1000, 123)).toThrow(DiscountReasonError);
  });
});
