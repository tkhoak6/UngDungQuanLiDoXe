// VietQR EMVCo builder — BE-038 (payment-upgrade.md §1 + §3 BE-6 option B).
// BE build sẵn `qr_payload` trả kèm `sessions:preview-fee` (FE chỉ render,
// KHÔNG nhúng logic EMVCo). Chuẩn VietQR tĩnh: field 26 (GUID A000000727 +
// BIN+STK + QRIBFTTA), 54 = số tiền, 62-08 = nội dung (ticket_code, ≤25 ký tự).
// CRC16-CCITT (0xFFFF/poly 0x1021) ở field 63. Không gọi API ngân hàng (offline-first).
// Test vector xem `vietqr.spec.ts`.

export interface VietqrBuildInput {
  bankBin: string; // 6 số (VD '970436')
  bankAccount: string; // 6–19 số (đã strip space/dấu '-')
  amount: number; // VND nguyên > 0
  content: string; // nội dung ≤ 25 ký tự (ticket_code uppercase)
}

const BIN_RE = /^\d{6}$/;
const ACCT_RE = /^\d{6,19}$/;

function tlv(id: string, value: string): string {
  return `${id}${String(value.length).padStart(2, '0')}${value}`;
}

/** CRC16-CCITT: init 0xFFFF, poly 0x1021 — theo chuẩn EMVCo. */
export function crc16Ccitt(data: string): string {
  let crc = 0xffff;
  for (let i = 0; i < data.length; i++) {
    crc ^= data.charCodeAt(i) << 8;
    for (let j = 0; j < 8; j++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

/** Chuẩn hóa nội dung QR: uppercase, bỏ space, cắt 25 ký tự. */
export function normalizeVietqrContent(raw: string): string {
  return (raw ?? '').toUpperCase().replace(/\s+/g, '').slice(0, 25);
}

/** Validate đầu vào — throw Error message Việt (handler map sang AppError). */
export function assertVietqrInput(input: VietqrBuildInput): void {
  if (!BIN_RE.test(input.bankBin)) throw new Error('Mã BIN ngân hàng phải đúng 6 số.');
  if (!ACCT_RE.test(input.bankAccount)) throw new Error('Số tài khoản phải 6–19 chữ số.');
  if (!Number.isInteger(input.amount) || input.amount <= 0) {
    throw new Error('Số tiền VietQR phải > 0 — vé miễn phí không hiện QR.');
  }
  if (input.amount > 999999999) throw new Error('Số tiền vượt giới hạn VietQR (999.999.999₫).');
  if (!input.content.trim()) throw new Error('Nội dung chuyển khoản là bắt buộc.');
}

/** Build payload EMVCo hoàn chỉnh (kèm CRC). */
export function buildVietqrPayload(input: VietqrBuildInput): string {
  assertVietqrInput(input);
  const acct = input.bankBin + input.bankAccount;
  const field26 = tlv('00', 'A000000727') + tlv('01', acct) + tlv('02', 'QRIBFTTA');
  let payload =
    tlv('00', '01') + // version
    tlv('01', '11') + // static QR (có sẵn số tiền — quầy offline-first)
    tlv('26', field26) +
    tlv('52', '0000') +
    tlv('53', '704') + // VND
    tlv('54', String(input.amount)) +
    tlv('58', 'VN') +
    tlv('62', tlv('08', input.content));
  payload += '6304' + crc16Ccitt(payload + '6304');
  return payload;
}

/** Parse tối thiểu để verify round-trip: trích amount (54), content (62-08), CRC hợp lệ. */
export function parseVietqrPayload(payload: string): {
  amount: number | null;
  content: string | null;
  crcValid: boolean;
} {
  const out: { amount: number | null; content: string | null; crcValid: boolean } = {
    amount: null,
    content: null,
    crcValid: false,
  };
  if (typeof payload !== 'string' || payload.length < 20) return out;
  // CRC: 4 ký tự cuối phải khớp CRC của phần trước '6304'.
  const body = payload.slice(0, -4);
  const crc = payload.slice(-4).toUpperCase();
  if (body.endsWith('6304')) {
    out.crcValid = crc16Ccitt(body) === crc;
  }
  // Walk TLV top-level.
  let i = 0;
  let field62 = '';
  while (i + 4 <= body.length) {
    const id = body.slice(i, i + 2);
    const len = Number(body.slice(i + 2, i + 4));
    if (!Number.isInteger(len) || len < 0 || i + 4 + len > body.length) break;
    const val = body.slice(i + 4, i + 4 + len);
    if (id === '54') {
      const n = Number(val);
      out.amount = Number.isInteger(n) && n >= 0 ? n : null;
    } else if (id === '62') {
      field62 = val;
    }
    i += 4 + len;
  }
  // Walk sub-TLV field 62 → 08 = nội dung.
  let j = 0;
  while (j + 4 <= field62.length) {
    const id = field62.slice(j, j + 2);
    const len = Number(field62.slice(j + 2, j + 4));
    if (!Number.isInteger(len) || len < 0 || j + 4 + len > field62.length) break;
    if (id === '08') out.content = field62.slice(j + 4, j + 4 + len);
    j += 4 + len;
  }
  return out;
}
