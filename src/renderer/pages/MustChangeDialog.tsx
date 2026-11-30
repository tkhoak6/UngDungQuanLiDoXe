// FE-032 C1 (nối BE C1): màn chặn full-screen khi pass còn là seed mặc định.
// Backend trả `must_change` lúc login → App dựng cờ, dialog này chặn toàn bộ
// app (không Esc, không đóng) tới khi đổi pass thành công. Đổi qua IPC
// `users:update` self-path (backend verify current_password — cùng luật H1).

import { useState, type JSX } from 'react';
import { Eye, EyeOff, TriangleAlert } from 'lucide-react';
import { Alert, Button, Dialog } from '../components/ui';
import { callApi } from '../lib/api';
import { mockApi } from '../lib/mockApi';
import { useAuth } from '../store/auth';

export function MustChangeDialog(): JSX.Element {
  const { userId, logout, clearMustChange, refreshMe } = useAuth();
  const [currentPw, setCurrentPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [confirm, setConfirm] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [saving, setSaving] = useState(false);
  const [fieldErr, setFieldErr] = useState('');
  const [done, setDone] = useState(false);

  const pwShort = newPw.length > 0 && newPw.length < 6;
  const mismatch = confirm.length > 0 && confirm !== newPw;
  const incomplete = newPw.length > 0 && confirm.length === 0;
  const canSave =
    userId !== null &&
    !saving &&
    currentPw.length > 0 &&
    newPw.length >= 6 &&
    confirm === newPw &&
    confirm.length > 0 &&
    newPw !== currentPw;

  async function handleSave(): Promise<void> {
    if (userId === null || !canSave) return;
    setSaving(true);
    setFieldErr('');
    const res = await callApi(
      (a) => a.updateUser(userId, { new_password: newPw, current_password: currentPw }),
      () => mockApi.updateUser(userId, { new_password: newPw, current_password: currentPw }),
    );
    setSaving(false);
    if (!res.ok) {
      // Lỗi field backend (ValidationError current_password/new_password) → inline.
      setFieldErr(res.fields?.current_password ?? res.fields?.new_password ?? res.error ?? 'Đổi mật khẩu thất bại');
      return;
    }
    setDone(true);
    clearMustChange();
    void refreshMe();
  }

  return (
    <div className="login-wrap">
      <Dialog title="Đổi mật khẩu bắt buộc" onClose={() => { /* chặn đóng — phải đổi xong mới vào app */ }} label="Đổi mật khẩu bắt buộc trước khi dùng app">
        <Alert tone="warning">
          <TriangleAlert size={16} strokeWidth={2} aria-hidden="true" /> Tài khoản đang dùng mật khẩu mặc định —
          đổi ngay để bảo vệ bãi xe. Không thể dùng app trước khi đổi xong.
        </Alert>
        {done ? (
          <Alert tone="success">Đổi mật khẩu thành công — đang mở app…</Alert>
        ) : (
          <>
            <div className="field">
              <label htmlFor="must-current">Mật khẩu hiện tại *</label>
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  id="must-current"
                  className="input"
                  type={showPw ? 'text' : 'password'}
                  value={currentPw}
                  autoComplete="current-password"
                  onChange={(e) => { setCurrentPw(e.target.value); setFieldErr(''); }}
                  aria-invalid={fieldErr !== ''}
                  aria-describedby={fieldErr !== '' ? 'must-current-desc' : undefined}
                />
                <button type="button" className="btn btn-neutral" aria-pressed={showPw} onClick={() => setShowPw((v) => !v)} aria-label={showPw ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}>
                  {showPw ? <EyeOff size={16} strokeWidth={2} aria-hidden="true" /> : <Eye size={16} strokeWidth={2} aria-hidden="true" />}
                </button>
              </div>
              {fieldErr !== '' && <span id="must-current-desc" className="field-error">{fieldErr}</span>}
            </div>
            <div className="field">
              <label htmlFor="must-new">Mật khẩu mới *</label>
              <input
                id="must-new"
                className="input"
                type={showPw ? 'text' : 'password'}
                value={newPw}
                autoComplete="new-password"
                aria-invalid={pwShort}
                onChange={(e) => { setNewPw(e.target.value); setFieldErr(''); }}
              />
              {pwShort
                ? <span className="field-error">Mật khẩu tối thiểu 6 ký tự.</span>
                : <span className="field-hint">≥6 ký tự, khác mật khẩu hiện tại.</span>}
            </div>
            <div className="field">
              <label htmlFor="must-confirm">Xác nhận mật khẩu mới *</label>
              <input
                id="must-confirm"
                className="input"
                type={showPw ? 'text' : 'password'}
                value={confirm}
                autoComplete="new-password"
                aria-invalid={mismatch || incomplete}
                onChange={(e) => { setConfirm(e.target.value); setFieldErr(''); }}
              />
              {mismatch && <span className="field-error">Mật khẩu xác nhận chưa khớp.</span>}
            </div>
            {newPw === currentPw && newPw.length > 0 && (
              <Alert tone="warning">Mật khẩu mới phải khác mật khẩu hiện tại.</Alert>
            )}
            <div className="dialog-foot">
              <button className="btn btn-ghost" disabled={saving} onClick={logout}>Đăng xuất</button>
              <Button onClick={() => void handleSave()} disabled={!canSave} aria-busy={saving}>
                {saving ? 'Đang đổi…' : 'Đổi mật khẩu & vào app'}
              </Button>
            </div>
          </>
        )}
      </Dialog>
    </div>
  );
}
