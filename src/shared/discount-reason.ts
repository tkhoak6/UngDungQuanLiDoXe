// Lý do giảm giá lúc check-out — pure validator (BE-025, nối FE-030 C4).
// Dùng chung cho handler `sessions:check-out` (main) và unit test (vitest).
// Quy tắc: discount <= 0 → null (bỏ qua mọi input, kể cả khi client gửi kèm);
// discount > 0 → bắt buộc non-empty (sau trim), tối đa 200 ký tự.
// Lỗi mang message tiếng Việt để handler map thẳng vào fail().

export const DISCOUNT_REASON_MAX_LENGTH = 200;

export class DiscountReasonError extends Error {
  readonly field = 'discount_reason' as const;
  constructor(message: string) {
    super(message);
    this.name = 'DiscountReasonError';
  }
}

/**
 * Chuẩn hóa lý do giảm giá đã tính discount (số nguyên VND >= 0).
 * Trả về `string` đã trim hoặc `null` (không giảm). Ném `DiscountReasonError`
 * khi giảm > 0 mà thiếu/quá dài lý do.
 */
export function normalizeDiscountReason(discount: number, raw: unknown): string | null {
  if (!Number.isFinite(discount) || discount <= 0) return null;
  const reason = typeof raw === 'string' ? raw.trim() : '';
  if (!reason) {
    throw new DiscountReasonError('Vui lòng nhập lý do giảm giá khi có giảm giá.');
  }
  if (reason.length > DISCOUNT_REASON_MAX_LENGTH) {
    throw new DiscountReasonError(
      `Lý do giảm giá tối đa ${DISCOUNT_REASON_MAX_LENGTH} ký tự.`,
    );
  }
  return reason;
}
