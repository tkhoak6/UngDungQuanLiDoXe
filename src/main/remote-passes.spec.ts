// BE-040: map thiếu field không crash + import trùng bị chặn (logic thuần, không cần DB/PB thật).
// BE-047 REAL-CONTRACT v2: pending thật (status='pending' + customer/vehicle id
// thật + expand) map đủ field; GIỮ parse note làm fallback cho row legacy
// (suspended+unpaid+marker); expand thiếu/khuyết không crash.
import { describe, expect, it } from 'vitest';
import {
  buildPendingRemoteFilter,
  escapePbFilter,
  getRemoteImportedLocalId,
  mapRemotePass,
  mapRemotePaymentMethod,
  mapRemoteVehicleType,
  markRemoteImported,
  parsePendingNote,
  pbReadErrorMessage,
  REMOTE_PENDING_EXPAND,
  REMOTE_PENDING_NOTE_PREFIX,
} from './remote-passes';

const goodNote = `${REMOTE_PENDING_NOTE_PREFIX} code=MT-9-0007; name=Nguyen Van A; phone=0901234567; months=3; goi 3 thang`;

function goodRec(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'srv_abc123',
    license_plate: '51f-12345',
    vehicle_type: 'motorbike',
    price: 900000,
    start_date: '2026-12-06',
    end_date: '2027-03-06',
    status: 'suspended',
    payment_status: 'unpaid',
    payment_method: 'cash',
    pass_type: 'quarterly',
    note: goodNote,
    created: '2026-12-05 10:00:00',
    parking_lot: 'pbc_lot1',
    ...over,
  };
}

/** Record pending THẬT (REAL-CONTRACT v2): status pending + relation id + expand. */
function goodRealRec(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'srv_real001',
    customer: 'cust_001',
    vehicle: 'veh_001',
    license_plate: '51G-88888',
    vehicle_type: 'car',
    price: 1500000,
    start_date: '2026-12-06',
    end_date: '2027-12-06',
    status: 'pending',
    payment_status: 'unpaid',
    payment_method: 'vietqr',
    pass_type: 'yearly',
    note: `${REMOTE_PENDING_NOTE_PREFIX} code=MT-9-0100; goi 12 thang`,
    created: '2026-12-05 11:00:00',
    parking_lot: 'pbc_lot1',
    expand: {
      customer: { id: 'cust_001', full_name: 'Tran Thi B', phone: '0909999888' },
      vehicle: { id: 'veh_001', license_plate: '51g-88888', vehicle_type: 'car' },
    },
    ...over,
  };
}

describe('parsePendingNote', () => {
  it('parse đủ 4 key', () => {
    expect(parsePendingNote(goodNote)).toEqual({ code: 'MT-9-0007', name: 'Nguyen Van A', phone: '0901234567', months: 3 });
  });
  it('note thiếu marker → toàn null (không throw)', () => {
    expect(parsePendingNote('xin chao')).toEqual({ code: null, name: null, phone: null, months: null });
  });
  it('note null → toàn null', () => {
    expect(parsePendingNote(null)).toEqual({ code: null, name: null, phone: null, months: null });
  });
  it('months lạ → null, key khác giữ nguyên', () => {
    const p = parsePendingNote(`${REMOTE_PENDING_NOTE_PREFIX} code=X; months=5`);
    expect(p.months).toBeNull();
    expect(p.code).toBe('X');
  });
});

describe('mapRemotePass', () => {
  it('record đủ → importable + chuẩn hóa biển UPPERCASE', () => {
    const r = mapRemotePass(goodRec());
    expect(r?.importable).toBe(true);
    expect(r?.license_plate).toBe('51F-12345');
    expect(r?.vehicle_type).toBe('motorbike');
    expect(r?.package_months).toBe(3);
    expect(r?.zone_id).toBeNull();
    expect(r?.customer_phone).toBe('0901234567');
  });
  it('input rác (null/string/array) → null, không crash', () => {
    expect(mapRemotePass(null)).toBeNull();
    expect(mapRemotePass('x')).toBeNull();
    expect(mapRemotePass([])).toBeNull();
    expect(mapRemotePass(42)).toBeNull();
  });
  it('thiếu biển số → row vẫn trả, importable=false + lý do', () => {
    const r = mapRemotePass(goodRec({ license_plate: null }));
    expect(r).not.toBeNull();
    expect(r?.importable).toBe(false);
    expect(r?.import_block_reason).toMatch(/biển số/i);
  });
  it('thiếu note marker (legacy) → chặn (không phải hàng chờ)', () => {
    const r = mapRemotePass(goodRec({ note: 'ghi chu tu do' }));
    expect(r?.importable).toBe(false);
    expect(r?.import_block_reason).toMatch(/chờ duyệt/);
  });
  it('status active (vé đã duyệt ngoài) → chặn', () => {
    const r = mapRemotePass(goodRec({ status: 'active', payment_status: 'paid' }));
    expect(r?.importable).toBe(false);
  });
  it('loại xe truck → vehicle_type null + lý do rõ ràng', () => {
    const r = mapRemotePass(goodRec({ vehicle_type: 'truck' }));
    expect(r?.vehicle_type).toBeNull();
    expect(r?.vehicle_type_raw).toBe('truck');
    expect(r?.importable).toBe(false);
    expect(r?.import_block_reason).toMatch(/truck/);
  });
  it('price âm / ngày ngược → chặn, không crash', () => {
    expect(mapRemotePass(goodRec({ price: -5 }))?.importable).toBe(false);
    expect(mapRemotePass(goodRec({ start_date: '2027-01-01', end_date: '2026-01-01' }))?.importable).toBe(false);
    expect(mapRemotePass(goodRec({ price: '900000' }))?.importable).toBe(false);
  });
  it('thiếu months trong note → fallback pass_type quarterly=3', () => {
    const r = mapRemotePass(goodRec({ note: `${REMOTE_PENDING_NOTE_PREFIX} name=A` }));
    expect(r?.package_months).toBe(3);
    expect(r?.importable).toBe(true);
  });
  it('relation parking_lot dạng expand object không crash', () => {
    const r = mapRemotePass(goodRec({ parking_lot: { id: 'pbc_lot1' } }));
    expect(r?.importable).toBe(true);
  });
});

describe('mapping enum', () => {
  it('vehicle: chỉ car/motorbike qua', () => {
    expect(mapRemoteVehicleType('car')).toBe('car');
    expect(mapRemoteVehicleType('bicycle')).toBeNull();
    expect(mapRemoteVehicleType(null)).toBeNull();
  });
  it('payment: vietqr/bank_transfer → transfer, momo → e_wallet', () => {
    expect(mapRemotePaymentMethod('vietqr')).toBe('transfer');
    expect(mapRemotePaymentMethod('bank_transfer')).toBe('transfer');
    expect(mapRemotePaymentMethod('momo')).toBe('e_wallet');
    expect(mapRemotePaymentMethod('card')).toBeNull();
    expect(mapRemotePaymentMethod(null)).toBeNull();
  });
});

describe('filter + lỗi PB', () => {
  it('filter kèm lot + escape quote (pending thật + fallback legacy)', () => {
    const f = buildPendingRemoteFilter('lot"1');
    expect(f).toContain('parking_lot = "lot\\"1"');
    expect(f).toContain('status = "pending"');
    expect(f).toContain('status = "suspended"');
    expect(f).toContain(REMOTE_PENDING_NOTE_PREFIX);
    expect(REMOTE_PENDING_EXPAND).toContain('customer');
  });
  it('chưa cấu hình lot → không lọc lot (vẫn có cả 2 nhánh)', () => {
    const f = buildPendingRemoteFilter(null);
    expect(f).not.toContain('parking_lot');
    expect(f).toContain('status = "pending"');
  });
  it('escape backslash trước quote', () => {
    expect(escapePbFilter('a\\"b')).toBe('a\\\\\\"b');
  });
  it('401/403/404/timeout → message Việt, không lộ raw', () => {
    expect(pbReadErrorMessage({ status: 401 })).toMatch(/đăng nhập lại/);
    expect(pbReadErrorMessage({ status: 403 })).toMatch(/quyền/);
    expect(pbReadErrorMessage({ status: 404 })).toMatch(/monthly_passes/);
    expect(pbReadErrorMessage({ name: 'AbortError' })).toMatch(/8 giây/);
    expect(pbReadErrorMessage(new Error('boom'))).toMatch(/Không đọc được/);
  });
});

describe('registry import trùng (memory)', () => {
  it('chưa mark → null; mark rồi → trả localId', () => {
    expect(getRemoteImportedLocalId('nope')).toBeNull();
    markRemoteImported('srv_x', 77);
    expect(getRemoteImportedLocalId('srv_x')).toBe(77);
  });
});

describe('BE-047 pending thật (REAL-CONTRACT v2)', () => {
  it('pending thật + expand đủ → importable, field thật (không cần parse note)', () => {
    const r = mapRemotePass(goodRealRec());
    expect(r?.importable).toBe(true);
    expect(r?.server_customer_id).toBe('cust_001');
    expect(r?.server_vehicle_id).toBe('veh_001');
    expect(r?.license_plate).toBe('51G-88888');
    expect(r?.vehicle_type).toBe('car');
    expect(r?.customer_name).toBe('Tran Thi B');
    expect(r?.customer_phone).toBe('0909999888');
    expect(r?.mobile_code).toBe('MT-9-0100');
    expect(r?.price).toBe(1500000);
  });
  it('expand ưu tiên hơn note (note tên cũ → lấy tên expand)', () => {
    const r = mapRemotePass(
      goodRealRec({
        note: `${REMOTE_PENDING_NOTE_PREFIX} code=X; name=Ten Cu; phone=0901111111`,
      }),
    );
    expect(r?.importable).toBe(true);
    expect(r?.customer_name).toBe('Tran Thi B');
    expect(r?.customer_phone).toBe('0909999888');
  });
  it('relation dạng object nhúng trực tiếp (không qua expand) vẫn map được', () => {
    const r = mapRemotePass(
      goodRealRec({
        customer: { id: 'cust_002', full_name: 'Le Van C', phone: '0902222333' },
        vehicle: { id: 'veh_002', license_plate: '59a-11111', vehicle_type: 'motorbike' },
        expand: undefined,
      }),
    );
    expect(r?.server_customer_id).toBe('cust_002');
    expect(r?.server_vehicle_id).toBe('veh_002');
    expect(r?.customer_name).toBe('Le Van C');
    expect(r?.importable).toBe(true);
  });
  it('pending thật thiếu expand (chỉ id string) → vẫn importable, tên/SĐT fallback note', () => {
    const r = mapRemotePass(
      goodRealRec({ customer: 'cust_003', vehicle: 'veh_003', expand: undefined }),
    );
    expect(r?.importable).toBe(true);
    expect(r?.server_customer_id).toBe('cust_003');
    expect(r?.server_vehicle_id).toBe('veh_003');
    expect(r?.license_plate).toBe('51G-88888'); // top-level vẫn đủ biển
  });
  it('expand thiếu/khuyết không crash (customer null, vehicle sai kiểu)', () => {
    const r = mapRemotePass(
      goodRealRec({ customer: null, vehicle: 42, expand: { customer: null } }),
    );
    expect(r).not.toBeNull();
    expect(r?.server_customer_id).toBeNull();
    expect(r?.server_vehicle_id).toBeNull();
    expect(r?.license_plate).toBe('51G-88888'); // top-level cứu biển
    expect(r?.importable).toBe(true);
  });
  it('pending thật không cần marker (note tự do vẫn qua)', () => {
    const r = mapRemotePass(goodRealRec({ note: 'ghi chu tu do cua khach' }));
    expect(r?.importable).toBe(true);
    expect(r?.mobile_code).toBeNull();
  });
  it('pending thật thiếu biển cả top-level + expand → chặn', () => {
    const r = mapRemotePass(
      goodRealRec({
        license_plate: null,
        expand: {
          customer: { id: 'cust_001', full_name: 'Tran Thi B', phone: '0909999888' },
          vehicle: { id: 'veh_001', vehicle_type: 'car' },
        },
      }),
    );
    expect(r?.importable).toBe(false);
    expect(r?.import_block_reason).toMatch(/biển số/i);
  });
  it('legacy fallback (suspended+unpaid+marker) vẫn importable như BE-040', () => {
    const r = mapRemotePass(goodRec());
    expect(r?.importable).toBe(true);
    expect(r?.server_customer_id).toBeNull();
    expect(r?.customer_name).toBe('Nguyen Van A');
  });
  it('trùng server_id đã mark → caller nhận already (registry, chống đẻ vé thứ hai)', () => {
    markRemoteImported('srv_real001', 1234);
    expect(getRemoteImportedLocalId('srv_real001')).toBe(1234);
  });
});
