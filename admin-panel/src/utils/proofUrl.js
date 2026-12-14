import api from '../api/axios';

export const resolveProofUrl = (f) => {
  if (!f) return '';
  if (typeof f === 'string') return f.trim();
  return String(f.url || f.secure_url || f.fileUrl || f.path || f.uri || '').trim();
};

export const isPdfProof = (item, fallbackName = '') => {
  const url = resolveProofUrl(item);
  const name = (typeof item === 'object' && item ? (item.name || item.fileName || item.originalName) : '') || fallbackName || '';
  const type = typeof item === 'object' && item ? String(item.type || item.mimeType || '').toLowerCase() : '';
  return (
    type === 'application/pdf' ||
    type.includes('pdf') ||
    String(name).toLowerCase().endsWith('.pdf') ||
    String(url).toLowerCase().split('?')[0].endsWith('.pdf') ||
    (/res\.cloudinary\.com/i.test(url) && /\/raw\/upload\//i.test(url))
  );
};

export const isCloudinaryDocumentUrl = (rawUrl) => /^https?:\/\/res\.cloudinary\.com\//i.test(String(rawUrl || '').trim());

export const getViewableProofUrl = (item, fallbackName = '') => {
  const rawUrl = resolveProofUrl(item);
  if (!rawUrl) return '';
  const isPdf = isPdfProof(item, fallbackName);
  const isCloudinaryRawOrPdf = isCloudinaryDocumentUrl(rawUrl) && (isPdf || /\/raw\/upload\//i.test(rawUrl));
  if (!isCloudinaryRawOrPdf) return rawUrl;
  const base = String(api?.defaults?.baseURL || '').replace(/\/+$/, '');
  const token = typeof window !== 'undefined' ? (localStorage.getItem('token') || '') : '';
  const name = (typeof item === 'object' && item ? (item.name || item.fileName || item.originalName) : '') || fallbackName || 'document.pdf';
  const params = new URLSearchParams({ url: rawUrl, name });
  if (token) params.set('token', token);
  return `${base}/expense/uploads/view?${params.toString()}`;
};

/**
 * Opens a PDF or proof document reliably in a new browser tab.
 * For Cloudinary PDFs/raw documents, fetches via authenticated Axios (sending Bearer JWT + x-company-id)
 * and renders via an in-origin Blob URL — completely bypassing Cloudinary ACL 401 and Helmet CSP restrictions.
 */
export const openProofDocument = async (item, fallbackName = 'document.pdf', event = null) => {
  const rawUrl = resolveProofUrl(item);
  const docId = typeof item === 'object' && item ? (item.documentId || null) : null;
  const name = (typeof item === 'object' && item ? (item.name || item.fileName || item.originalName) : '') || fallbackName || 'document.pdf';
  const isPdf = isPdfProof(item, name);

  if (!docId && !rawUrl) {
    if (event) event.preventDefault();
    return;
  }

  const shouldProxyBlob = Boolean(docId && isPdf) || (isCloudinaryDocumentUrl(rawUrl) && (isPdf || /\/raw\/upload\//i.test(rawUrl)));
  if (!shouldProxyBlob) {
    // Non-PDF normal image or external URL: let native <a target="_blank"> or window.open handle it
    if (!event && rawUrl) window.open(rawUrl, '_blank', 'noopener,noreferrer');
    return;
  }

  if (event) event.preventDefault();

  // Open tab synchronously during click event so browser popup blockers never block it
  const popup = window.open('', '_blank');
  if (popup) {
    try {
      popup.document.title = `Loading ${name}...`;
      popup.document.body.innerHTML =
        '<div style="font-family:system-ui,-apple-system,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#0f172a;color:#e2e8f0;font-size:14px;font-weight:600;">Loading PDF document...</div>';
    } catch (_) {}
  }

  const showError = (msg) => {
    if (popup && !popup.closed) {
      try {
        popup.document.title = 'Unable to load PDF';
        popup.document.body.innerHTML = `<div style="font-family:system-ui,-apple-system,sans-serif;display:flex;flex-direction:column;align-items:center;justify-content:center;height:100vh;margin:0;padding:24px;text-align:center;background:#0f172a;color:#f8fafc;"><div style="font-size:16px;font-weight:700;color:#f87171;margin-bottom:8px;">Unable to load PDF document</div><div style="font-size:13px;color:#cbd5e1;max-width:440px;">${String(msg || 'Please retry or check your permissions.').replace(/[<>&]/g, '')}</div></div>`;
      } catch (_) {}
    } else {
      window.alert(msg || 'Unable to load PDF document.');
    }
  };

  try {
    let response;
    if (docId) {
      try {
        response = await api.get(`/expense/uploads/documents/${docId}/stream`, {
          responseType: 'blob',
          timeout: 60000,
        });
      } catch (_) {
        if (!rawUrl) throw _;
        response = await api.get('/expense/uploads/view', {
          params: { url: rawUrl, name },
          responseType: 'blob',
          timeout: 60000,
        });
      }
    } else {
      response = await api.get('/expense/uploads/view', {
        params: { url: rawUrl, name },
        responseType: 'blob',
        timeout: 60000,
      });
    }

    const rawBlob = response?.data;
    if (!rawBlob || rawBlob.size === 0) {
      showError('The PDF file returned empty content.');
      return;
    }

    // If the backend returned a JSON error payload inside the blob, surface its message cleanly
    const respType = String(rawBlob.type || response?.headers?.['content-type'] || '').toLowerCase();
    if (respType.includes('application/json') || respType.includes('text/plain') || respType.includes('text/html')) {
      const errText = await rawBlob.text().catch(() => '');
      let errMsg = 'Could not load PDF document.';
      try {
        const parsed = JSON.parse(errText);
        if (parsed?.message) errMsg = parsed.message;
      } catch (_) {}
      showError(errMsg);
      return;
    }

    const pdfBlob = new Blob([rawBlob], { type: isPdf ? 'application/pdf' : (respType || 'application/octet-stream') });
    const blobUrl = URL.createObjectURL(pdfBlob);

    if (popup && !popup.closed) {
      popup.location.href = blobUrl;
    } else {
      window.open(blobUrl, '_blank', 'noopener,noreferrer');
    }
    setTimeout(() => {
      try { URL.revokeObjectURL(blobUrl); } catch (_) {}
    }, 5 * 60 * 1000);
  } catch (err) {
    let errMsg = err?.response?.data?.message || err?.message || 'Failed to load PDF document.';
    if (err?.response?.data instanceof Blob) {
      try {
        const parsed = JSON.parse(await err.response.data.text());
        if (parsed?.message) errMsg = parsed.message;
      } catch (_) {}
    }
    showError(errMsg);
  }
};
