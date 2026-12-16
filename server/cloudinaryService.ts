import { v2 as cloudinary } from 'cloudinary';

const ALLOWED_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'application/pdf',
]);

const MAX_EVIDENCE_BYTES = 5 * 1024 * 1024; // 5 MB

const SENSITIVE_CAPTION_PATTERN =
  /(cookie|set-cookie|sessionid|csrftoken|password|kata sandi|bearer\s+[a-z0-9._-]{12,}|localstorage)/i;

export function isCloudinaryConfigured(): boolean {
  return Boolean(
    process.env.CLOUDINARY_CLOUD_NAME?.trim() &&
      process.env.CLOUDINARY_API_KEY?.trim() &&
      process.env.CLOUDINARY_API_SECRET?.trim()
  );
}

function verifyMagicBytes(mime: string, buf: Buffer): boolean {
  if (buf.length < 4) return false;
  if (mime === 'image/png') {
    return buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  }
  if (mime === 'image/jpeg') {
    return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  if (mime === 'image/webp') {
    return (
      buf.length >= 12 &&
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  if (mime === 'application/pdf') {
    return buf.subarray(0, 4).toString('ascii') === '%PDF';
  }
  return false;
}

export function validateEvidenceUploadInput(params: {
  dataUrl?: string;
  caption?: string;
}): {
  valid: boolean;
  error?: string;
  mime?: string;
  buffer?: Buffer;
  cleanCaption?: string;
} {
  const caption = String(params.caption ?? '').trim().slice(0, 240);
  if (SENSITIVE_CAPTION_PATTERN.test(caption)) {
    return {
      valid: false,
      error:
        'Keterangan bukti terindikasi memuat kata sandi, cookie, atau token sensitif. Dilarang menyimpan data sensitif.',
    };
  }

  const raw = String(params.dataUrl ?? '').trim();
  const match = raw.match(/^data:([a-z0-9/+.-]+);base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!match) {
    return {
      valid: false,
      error: 'Format unggahan harus berupa Data URL base64 yang valid (PNG, JPG, WEBP, atau PDF).',
    };
  }

  const mime = match[1].toLowerCase();
  if (!ALLOWED_MIME_TYPES.has(mime)) {
    return {
      valid: false,
      error: 'Hanya gambar PNG, JPEG, WEBP, atau PDF bukti publik yang diizinkan.',
    };
  }

  const base64Body = match[2].replace(/\s+/g, '');
  const buffer = Buffer.from(base64Body, 'base64');
  if (buffer.length === 0 || buffer.length > MAX_EVIDENCE_BYTES) {
    return {
      valid: false,
      error: 'Ukuran berkas bukti maksimal 5 MB.',
    };
  }

  if (!verifyMagicBytes(mime, buffer)) {
    return {
      valid: false,
      error: 'Isi berkas tidak sesuai dengan format MIME yang dideklarasikan.',
    };
  }

  return {
    valid: true,
    mime,
    buffer,
    cleanCaption: caption,
  };
}

function configureCloudinary() {
  cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME?.trim(),
    api_key: process.env.CLOUDINARY_API_KEY?.trim(),
    api_secret: process.env.CLOUDINARY_API_SECRET?.trim(),
    secure: true,
  });
}

export async function uploadEvidenceToCloudinary(params: {
  buffer: Buffer;
  mime: string;
}): Promise<{
  publicId: string;
  secureUrl: string;
  resourceType: 'image' | 'raw';
  format: string;
  bytes: number;
}> {
  if (!isCloudinaryConfigured()) {
    throw new Error(
      'Cloudinary belum dikonfigurasi di server (CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET).'
    );
  }

  configureCloudinary();
  const resourceType: 'image' | 'raw' = params.mime === 'application/pdf' ? 'raw' : 'image';

  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      {
        folder: 'lead-hunter-evidence',
        resource_type: resourceType,
        use_filename: false,
        unique_filename: true,
        overwrite: false,
      },
      (err, result) => {
        if (err || !result) {
          reject(new Error(err?.message || 'Gagal mengunggah aset bukti ke Cloudinary.'));
          return;
        }
        resolve({
          publicId: result.public_id,
          secureUrl: result.secure_url,
          resourceType,
          format: result.format || (params.mime === 'application/pdf' ? 'pdf' : 'png'),
          bytes: result.bytes ?? params.buffer.length,
        });
      }
    );
    stream.end(params.buffer);
  });
}

export async function deleteEvidenceFromCloudinary(
  publicId: string,
  resourceType: 'image' | 'raw' = 'image'
): Promise<void> {
  if (!isCloudinaryConfigured()) return;
  configureCloudinary();
  await cloudinary.uploader.destroy(publicId, { resource_type: resourceType }).catch(() => {});
}
