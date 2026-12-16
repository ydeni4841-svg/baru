import { useState, type FormEvent } from 'react';
import { ShieldCheck, Lock, ArrowRight } from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { AuthUser } from '../shared/types';

interface AuthScreenProps {
  bootstrapped: boolean;
  envPasscodeActive: boolean;
  storageMode: 'neon_postgres' | 'demo_memory';
  onSuccess: (user: AuthUser, token: string) => void;
}

export function AuthScreen({
  bootstrapped,
  envPasscodeActive,
  storageMode,
  onSuccess,
}: AuthScreenProps) {
  const [email, setEmail] = useState('admin@leadhunter.local');
  const [displayName, setDisplayName] = useState('Super Admin');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isBootstrapMode = !bootstrapped;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const endpoint = isBootstrapMode ? '/api/auth/bootstrap' : '/api/auth/login';
      const body = isBootstrapMode ? { email, displayName, password } : { email, password };
      const res = await apiRequest<{ user: AuthUser; token: string }>(endpoint, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      onSuccess(res.user, res.token);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Autentikasi gagal.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#0B1120] text-slate-100 flex items-center justify-center p-6">
      <div className="w-full max-w-4xl grid grid-cols-1 lg:grid-cols-12 border border-slate-800 rounded-xl overflow-hidden bg-[#111827]">
        <div className="lg:col-span-5 p-8 lg:p-10 bg-[#0B1120] border-b lg:border-b-0 lg:border-r border-slate-800 flex flex-col justify-between">
          <div>
            <div className="flex items-center gap-2.5 text-[#C9A96E] mb-6">
              <ShieldCheck className="w-5 h-5" />
              <span className="font-display font-semibold tracking-tight text-sm">
                AI Social Media Lead Hunter
              </span>
            </div>
            <h1 className="font-display text-2xl font-semibold text-white tracking-tight leading-snug">
              Konsol Intelijen & Penyaringan Prospek Publik
            </h1>
            <p className="mt-3 text-sm text-slate-400 leading-relaxed">
              Pantau konten dan komentar publik secara patuh, analisis minat beli dengan
              bobot terukur, dan kelola tindak lanjut prospek dari satu pusat kendali.
            </p>
          </div>

          <div className="mt-8 pt-6 border-t border-slate-800 space-y-2 text-xs text-slate-400">
            <div className="flex items-center justify-between">
              <span>Penyimpanan</span>
              <span className="font-mono text-slate-200">
                {storageMode === 'neon_postgres' ? 'Neon PostgreSQL' : 'Mode DEMO Lokal'}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span>Ambang Skor Hijau</span>
              <span className="font-mono text-[#C9A96E]">&ge; 70%</span>
            </div>
            <div className="flex items-center justify-between">
              <span>Kebijakan Kredensial</span>
              <span className="text-slate-300">Tanpa simpan sandi medsos</span>
            </div>
          </div>
        </div>

        <div className="lg:col-span-7 p-8 lg:p-10">
          <div className="flex items-center gap-2 text-xs font-medium text-[#C9A96E] mb-2">
            <Lock className="w-3.5 h-3.5" />
            <span>
              {isBootstrapMode
                ? 'Pengaturan Awal Super Admin'
                : 'Masuk ke Control Plane'}
            </span>
          </div>
          <h2 className="font-display text-xl font-semibold text-white">
            {isBootstrapMode ? 'Klaim Akun Super Admin Perdana' : 'Autentikasi Admin & Operator'}
          </h2>
          <p className="mt-1.5 text-sm text-slate-400">
            {isBootstrapMode
              ? 'Belum ada akun terdaftar. Buat akun Super Admin pertama untuk mengaktifkan dashboard.'
              : envPasscodeActive
                ? 'Masukkan email dan password Anda (atau ADMIN_BOOTSTRAP_PASSCODE untuk Super Admin).'
                : 'Masukkan kredensial akun Anda untuk mengakses dashboard.'}
          </p>

          <form onSubmit={handleSubmit} className="mt-6 space-y-4">
            <div>
              <label
                htmlFor="auth-email"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                Alamat Email
              </label>
              <input
                id="auth-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full px-3.5 py-2.5 text-sm bg-[#0B1120] border border-slate-700 rounded-lg text-white placeholder-slate-500 focus:outline-none focus:border-[#C9A96E]"
                placeholder="admin@perusahaan.id"
              />
            </div>

            {isBootstrapMode && (
              <div>
                <label
                  htmlFor="auth-name"
                  className="block text-xs font-medium text-slate-300 mb-1.5"
                >
                  Nama Tampilan
                </label>
                <input
                  id="auth-name"
                  type="text"
                  required
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  className="w-full px-3.5 py-2.5 text-sm bg-[#0B1120] border border-slate-700 rounded-lg text-white placeholder-slate-500 focus:outline-none focus:border-[#C9A96E]"
                  placeholder="Super Admin"
                />
              </div>
            )}

            <div>
              <label
                htmlFor="auth-password"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                Password {isBootstrapMode ? '(minimal 8 karakter)' : ''}
              </label>
              <input
                id="auth-password"
                type="password"
                required
                minLength={isBootstrapMode ? 8 : 1}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full px-3.5 py-2.5 text-sm bg-[#0B1120] border border-slate-700 rounded-lg text-white placeholder-slate-500 focus:outline-none focus:border-[#C9A96E]"
                placeholder="••••••••"
              />
            </div>

            {error && (
              <div
                role="alert"
                className="px-3.5 py-2.5 rounded-lg bg-red-950/60 border border-red-800 text-xs text-red-200"
              >
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold rounded-lg bg-[#C9A96E] text-[#0B1120] hover:bg-[#d6b87f] transition-colors disabled:opacity-60 whitespace-nowrap"
            >
              <span>
                {loading
                  ? 'Memproses...'
                  : isBootstrapMode
                    ? 'Buat Akun Super Admin'
                    : 'Masuk Dashboard'}
              </span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
