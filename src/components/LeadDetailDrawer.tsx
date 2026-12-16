import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import { X, ExternalLink, Link2, Check, Upload, Trash2, FileText } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { formatJakartaDateTime, formatLifecycleStatusLabel } from '../shared/scoring';
import type {
  CommentRecord,
  EvidenceAssetRecord,
  LeadLifecycleStatus,
  LeadProfileRecord,
} from '../shared/types';
import { ScoreDisplay } from './ScoreBadge';

interface LeadDetailDrawerProps {
  lead: LeadProfileRecord;
  allLeads: LeadProfileRecord[];
  comments: CommentRecord[];
  threshold: number;
  cloudinaryConfigured: boolean;
  onClose: () => void;
  onUpdated: () => Promise<void>;
}

const STATUS_OPTIONS: LeadLifecycleStatus[] = [
  'Baru',
  'Ditinjau',
  'Dihubungi Manual',
  'Potensial',
  'Tertarik',
  'Tidak Tertarik',
  'Konversi',
];

export function LeadDetailDrawer({
  lead,
  allLeads,
  comments,
  threshold,
  cloudinaryConfigured,
  onClose,
  onUpdated,
}: LeadDetailDrawerProps) {
  const [status, setStatus] = useState<LeadLifecycleStatus>(lead.lifecycleStatus);
  const [notes, setNotes] = useState(lead.adminNotes);
  const [mergeSourceId, setMergeSourceId] = useState('');
  const [saving, setSaving] = useState(false);
  const [merging, setMerging] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [evidenceAssets, setEvidenceAssets] = useState<EvidenceAssetRecord[]>([]);
  const [evidenceCaption, setEvidenceCaption] = useState('');
  const [selectedDataUrl, setSelectedDataUrl] = useState<string | null>(null);
  const [selectedFileName, setSelectedFileName] = useState('');
  const [uploadingEvidence, setUploadingEvidence] = useState(false);

  const leadComments = comments.filter((c) => c.leadProfileId === lead.id);
  const mergeCandidates = allLeads.filter((l) => l.id !== lead.id && l.isDemo === lead.isDemo);

  const loadEvidence = useCallback(async () => {
    try {
      const res = await apiRequest<{ assets: EvidenceAssetRecord[] }>(
        `/api/evidence?leadProfileId=${encodeURIComponent(lead.id)}`
      );
      setEvidenceAssets(res.assets);
    } catch {
      // Abaikan diam-diam bila endpoint belum tersedia
    }
  }, [lead.id]);

  useEffect(() => {
    setStatus(lead.lifecycleStatus);
    setNotes(lead.adminNotes);
    void loadEvidence();
  }, [lead.id, lead.lifecycleStatus, lead.adminNotes, loadEvidence]);

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);
    try {
      await apiRequest(`/api/leads/${lead.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ lifecycleStatus: status, adminNotes: notes }),
      });
      await onUpdated();
      setFeedback('Status dan catatan prospek tersimpan.');
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Gagal menyimpan perubahan.');
    } finally {
      setSaving(false);
    }
  };

  const handleManualMerge = async () => {
    if (!mergeSourceId) return;
    setMerging(true);
    setFeedback(null);
    try {
      await apiRequest('/api/leads/manual-link', {
        method: 'POST',
        body: JSON.stringify({ targetLeadId: lead.id, sourceLeadId: mergeSourceId }),
      });
      setMergeSourceId('');
      await onUpdated();
      setFeedback('Identitas lintas akun berhasil ditautkan secara manual.');
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Gagal menautkan identitas.');
    } finally {
      setMerging(false);
    }
  };

  const handleSelectEvidenceFile = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) {
      setSelectedDataUrl(null);
      setSelectedFileName('');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setFeedback('Ukuran berkas bukti maksimal 5 MB.');
      setSelectedDataUrl(null);
      setSelectedFileName('');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setSelectedDataUrl(reader.result);
        setSelectedFileName(file.name);
        setFeedback(null);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleUploadEvidence = async () => {
    if (!selectedDataUrl) return;
    setUploadingEvidence(true);
    setFeedback(null);
    try {
      await apiRequest('/api/evidence/upload', {
        method: 'POST',
        body: JSON.stringify({
          leadProfileId: lead.id,
          dataUrl: selectedDataUrl,
          caption: evidenceCaption,
        }),
      });
      setSelectedDataUrl(null);
      setSelectedFileName('');
      setEvidenceCaption('');
      await loadEvidence();
      setFeedback('Aset bukti publik berhasil diunggah ke Cloudinary.');
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Gagal mengunggah bukti.');
    } finally {
      setUploadingEvidence(false);
    }
  };

  const handleDeleteEvidence = async (assetId: string) => {
    try {
      await apiRequest(`/api/evidence/${assetId}`, { method: 'DELETE' });
      await loadEvidence();
      setFeedback('Aset bukti dihapus.');
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Gagal menghapus aset bukti.');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-slate-950/60"
      role="dialog"
      aria-modal="true"
      aria-label={`Detail prospek ${lead.displayLabel}`}
    >
      <div className="w-full max-w-2xl bg-white dark:bg-[#0F172A] border-l border-slate-200 dark:border-slate-800 h-full overflow-y-auto p-6 flex flex-col gap-6">
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
          <div>
            <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
              <span>{lead.platformName}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">{lead.commentCount} komentar</span>
              <span aria-hidden="true">·</span>
              <span>{lead.isDemo ? 'DEMO' : 'Data Aktual'}</span>
            </div>
            <h2 className="mt-1 font-display text-xl font-semibold text-slate-900 dark:text-white">
              {lead.displayLabel}
            </h2>
            {lead.profileUrl && /^https?:\/\//i.test(lead.profileUrl) && (
              <a
                href={lead.profileUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-1 inline-flex items-center gap-1.5 text-xs font-medium text-[#9A7B3E] dark:text-[#C9A96E] hover:underline"
              >
                <span>Buka profil publik</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={`Tutup detail ${lead.displayLabel}`}
            className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4 p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120]">
          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Skor Prioritas Tertinggi</div>
            <div className="mt-1">
              <ScoreDisplay
                score={lead.latestScore}
                label={lead.scoreLabel}
                threshold={threshold}
              />
            </div>
          </div>
          <div className="text-right">
            <div className="text-xs text-slate-500 dark:text-slate-400">Wilayah Eksplisit</div>
            <div className="mt-1 text-sm font-medium text-slate-900 dark:text-slate-100">
              {lead.explicitRegion || 'Unknown (tidak disebut)'}
            </div>
          </div>
        </div>

        <form onSubmit={handleSave} className="space-y-4">
          <div>
            <label
              htmlFor="lead-status-select"
              className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
            >
              Status Tindak Lanjut
            </label>
            <select
              id="lead-status-select"
              value={status}
              onChange={(e) => setStatus(e.target.value as LeadLifecycleStatus)}
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1120] text-slate-900 dark:text-slate-100"
            >
              {STATUS_OPTIONS.map((s) => (
                <option key={s} value={s}>
                  {formatLifecycleStatusLabel(s)}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="lead-admin-notes"
              className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
            >
              Catatan Admin Internal
            </label>
            <textarea
              id="lead-admin-notes"
              rows={3}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Catat hasil peninjauan atau tindak lanjut manual..."
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1120] text-slate-900 dark:text-slate-100"
            />
          </div>

          <div className="flex items-center justify-between gap-4">
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold rounded-lg bg-[#0F172A] dark:bg-[#C9A96E] text-white dark:text-[#0B1120] hover:opacity-90 disabled:opacity-60 whitespace-nowrap"
            >
              <Check className="w-4 h-4" />
              <span>{saving ? 'Menyimpan...' : 'Simpan Perubahan'}</span>
            </button>
            {feedback && (
              <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
                {feedback}
              </span>
            )}
          </div>
        </form>

        <div className="border-t border-slate-200 dark:border-slate-800 pt-5">
          <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
            Bukti Aset Publik (Cloudinary)
          </h3>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Unggah tangkapan layar publik atau PDF prospek yang sah (PNG, JPG, WEBP, PDF maks 5 MB).
            Dilarang mengunggah kata sandi, cookie, atau data sensitif media sosial.
          </p>

          {!cloudinaryConfigured ? (
            <div className="mt-3 p-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B1120] text-xs text-slate-600 dark:text-slate-300">
              Cloudinary belum aktif di server. Setel{' '}
              <code className="font-mono">CLOUDINARY_CLOUD_NAME</code>,{' '}
              <code className="font-mono">CLOUDINARY_API_KEY</code>, dan{' '}
              <code className="font-mono">CLOUDINARY_API_SECRET</code> untuk mengaktifkan unggahan bukti.
            </div>
          ) : (
            <div className="mt-3 space-y-2.5">
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp,application/pdf"
                  aria-label="Pilih berkas bukti publik"
                  onChange={handleSelectEvidenceFile}
                  className="text-xs text-slate-600 dark:text-slate-300 file:mr-2 file:px-3 file:py-1.5 file:rounded-lg file:border file:border-slate-300 dark:file:border-slate-700 file:bg-slate-50 dark:file:bg-[#0B1120] file:text-xs file:font-medium"
                />
                <input
                  type="text"
                  value={evidenceCaption}
                  onChange={(e) => setEvidenceCaption(e.target.value)}
                  placeholder="Keterangan singkat bukti publik..."
                  className="flex-1 px-3 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1120]"
                />
                <button
                  type="button"
                  onClick={handleUploadEvidence}
                  disabled={!selectedDataUrl || uploadingEvidence}
                  className="inline-flex items-center justify-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-lg bg-[#C9A96E] text-[#0B1120] disabled:opacity-50 whitespace-nowrap"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>{uploadingEvidence ? 'Mengunggah...' : 'Unggah'}</span>
                </button>
              </div>
              {selectedFileName && (
                <div className="text-[11px] font-mono text-slate-500">
                  Siap unggah: {selectedFileName}
                </div>
              )}
            </div>
          )}

          {evidenceAssets.length > 0 && (
            <div className="mt-3 space-y-2">
              {evidenceAssets.map((asset) => (
                <div
                  key={asset.id}
                  className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120] flex items-center justify-between gap-3 text-xs"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <FileText className="w-4 h-4 text-[#C9A96E] shrink-0" />
                    <div className="min-w-0">
                      <a
                        href={asset.secureUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-medium text-[#9A7B3E] dark:text-[#C9A96E] hover:underline truncate block"
                      >
                        {asset.caption || asset.cloudinaryPublicId}
                      </a>
                      <div className="text-[11px] font-mono text-slate-500">
                        {asset.format.toUpperCase()} · {Math.max(1, Math.round(asset.bytes / 1024))} KB
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    aria-label="Hapus aset bukti"
                    onClick={() => handleDeleteEvidence(asset.id)}
                    className="p-1.5 text-slate-400 hover:text-red-600"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="border-t border-slate-200 dark:border-slate-800 pt-5">
          <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
            Penggabungan Identitas Manual (Verifikasi Admin)
          </h3>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Sistem tidak menggabungkan akun lintas platform secara otomatis berdasarkan kemiripan nama.
            Tautkan hanya jika ada bukti kuat.
          </p>
          <div className="mt-3 flex flex-col sm:flex-row gap-2">
            <select
              aria-label="Pilih profil sumber untuk digabungkan"
              value={mergeSourceId}
              onChange={(e) => setMergeSourceId(e.target.value)}
              className="flex-1 px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B1120] text-slate-900 dark:text-slate-100"
            >
              <option value="">Pilih profil lain untuk digabungkan ke profil ini...</option>
              {mergeCandidates.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.displayLabel} ({c.platformName})
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={handleManualMerge}
              disabled={!mergeSourceId || merging}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
            >
              <Link2 className="w-3.5 h-3.5" />
              <span>{merging ? 'Menautkan...' : 'Tautkan Manual'}</span>
            </button>
          </div>
        </div>

        <div className="border-t border-slate-200 dark:border-slate-800 pt-5">
          <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-white mb-3">
            Riwayat Komentar Profil ({leadComments.length})
          </h3>
          <div className="space-y-3">
            {leadComments.map((c) => (
              <div
                key={c.id}
                className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B1120]"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                  <span className="font-mono tabular-nums">
                    {formatJakartaDateTime(c.publishedAt)}
                  </span>
                  <span>
                    Capture: {c.captureStatus} · {c.timestampStatus}
                  </span>
                </div>
                <p className="mt-2 text-sm text-slate-900 dark:text-slate-100 leading-relaxed">
                  {c.text}
                </p>
                <div className="mt-2 text-xs text-slate-500 dark:text-slate-400">
                  Sumber:{' '}
                  {/^https?:\/\//i.test(c.contentUrl) ? (
                    <a
                      href={c.contentUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[#9A7B3E] dark:text-[#C9A96E] hover:underline"
                    >
                      {c.contentTitle}
                    </a>
                  ) : (
                    c.contentTitle
                  )}
                </div>
                {c.analysis && (
                  <div className="mt-3 pt-2.5 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <ScoreDisplay
                      score={c.analysis.totalScore}
                      label={c.analysis.scoreLabel}
                      threshold={threshold}
                    />
                    <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      Isi {c.analysis.contentScore ?? 'N/A'} · Wil {c.analysis.locationScore ?? 'N/A'} · Wkt{' '}
                      {c.analysis.recencyScore ?? 'N/A'} · Conf {c.analysis.confidence.toFixed(2)}
                    </span>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
