import { ApiError } from './api';

function readCookie(name: string): string {
  const match = document.cookie.split('; ').find((c) => c.startsWith(`${name}=`));
  return match ? decodeURIComponent(match.slice(name.length + 1)) : '';
}

/**
 * Multipart dosya yükleme. İlerleme bildirimi için XMLHttpRequest kullanılır;
 * CSRF başlıkları api() ile aynıdır.
 */
export function uploadWithProgress<T>(url: string, file: File, onProgress: (pct: number) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    xhr.withCredentials = true;
    xhr.setRequestHeader('x-orion-client', 'web');
    xhr.setRequestHeader('x-csrf-token', readCookie('orion_csrf'));
    xhr.setRequestHeader('accept', 'application/json');
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onerror = () => reject(new ApiError(0, 'NETWORK_ERROR', 'Yükleme sırasında bağlantı koptu.'));
    xhr.onload = () => {
      let data: unknown = null;
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        /* boş */
      }
      if (xhr.status >= 200 && xhr.status < 300) return resolve(data as T);
      const e = (data as { error?: { code?: string; message?: string } } | null)?.error;
      const msg =
        xhr.status === 413
          ? 'Dosya çok büyük. Panel Nginx yapılandırmasındaki client_max_body_size veya UPLOAD_MAX_MB sınırını aşıyor.'
          : (e?.message ?? `Yükleme başarısız (HTTP ${xhr.status}).`);
      reject(new ApiError(xhr.status, e?.code ?? 'HTTP_ERROR', msg));
    };
    const fd = new FormData();
    fd.append('file', file);
    xhr.send(fd);
  });
}
