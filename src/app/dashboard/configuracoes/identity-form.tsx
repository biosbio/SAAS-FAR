'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { Palette } from '@/lib/branding';

type Props = {
  palettes: Palette[];
  currentPaletteId: string;
  paletteChosen: boolean;
  hasLogo: boolean;
  logoVersion: number | null;
  tenantName: string;
};

export function IdentityForm({
  palettes,
  currentPaletteId,
  paletteChosen,
  hasLogo,
  logoVersion,
  tenantName,
}: Props) {
  const router = useRouter();
  const [selected, setSelected] = useState(currentPaletteId);
  const [preview, setPreview] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const palette = palettes.find((p) => p.id === selected) ?? palettes[0];
  const logoSrc =
    preview ?? (hasLogo ? `/api/branding/logo?v=${logoVersion ?? 0}` : null);

  async function call(method: string, body?: unknown) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch('/api/settings/branding', {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
      };
      if (!response.ok) {
        setError(data.error ?? 'Não foi possível guardar.');
        return false;
      }
      router.refresh();
      return true;
    } catch {
      setError('Falha de ligação ao servidor.');
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function savePalette() {
    if (await call('PUT', { paletteId: selected })) {
      setNotice(`Paleta «${palette.name}» aplicada à farmácia.`);
    }
  }

  async function resetDefault() {
    setSelected(palettes[0].id);
    setPreview(null);
    if (await call('PUT', { paletteId: null })) {
      if (hasLogo) await call('DELETE');
      setNotice('Identidade padrão SAAS-FAR reposta.');
    }
  }

  function onFile(file: File | undefined) {
    setError(null);
    if (!file) return;
    if (file.size > 512 * 1024) {
      setError('Logo demasiado grande (máximo 512 KB).');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => setPreview(String(reader.result));
    reader.readAsDataURL(file);
  }

  async function saveLogo() {
    if (!preview) return;
    if (await call('POST', { dataUrl: preview })) {
      setPreview(null);
      setNotice('Logo guardado.');
    }
  }

  async function removeLogo() {
    setPreview(null);
    if (await call('DELETE')) setNotice('Logo removido. Volta o padrão SAAS-FAR.');
  }

  return (
    <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <div>
        <h2 className="text-base font-semibold">Identidade visual</h2>
        <p className="mt-1 text-sm text-slate-500">
          Escolha a cor e o logo da farmácia. Se não escolher, o sistema
          continua com a identidade SAAS-FAR.
          {!paletteChosen && !hasLogo
            ? ' Neste momento está a usar o padrão.'
            : ''}
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {palettes.map((p) => (
          <button
            key={p.id}
            type="button"
            onClick={() => setSelected(p.id)}
            aria-pressed={selected === p.id}
            className={`rounded-xl border p-3 text-left transition ${
              selected === p.id
                ? 'border-slate-900 ring-2 ring-slate-900/10'
                : 'border-slate-200 hover:border-slate-400'
            }`}
          >
            <span className="flex overflow-hidden rounded-lg">
              {['100', '300', '500', '600', '800'].map((k) => (
                <span
                  key={k}
                  className="h-7 flex-1"
                  style={{ backgroundColor: p.shades[k] }}
                />
              ))}
            </span>
            <span className="mt-2 block text-sm font-medium">{p.name}</span>
          </button>
        ))}
      </div>

      {/* Prévia ao vivo */}
      <div className="overflow-hidden rounded-xl border border-slate-200">
        <div className="flex items-center gap-3 border-b border-slate-200 bg-white px-4 py-3">
          {logoSrc ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={logoSrc}
              alt="Logo da farmácia"
              className="h-9 w-9 rounded-xl object-contain"
            />
          ) : (
            <span
              className="flex h-9 w-9 items-center justify-center rounded-xl text-sm font-bold text-white"
              style={{ backgroundColor: palette.shades['600'] }}
            >
              SF
            </span>
          )}
          <span className="text-sm font-semibold">
            {logoSrc ? tenantName : 'SAAS-FAR'}
          </span>
          <span
            className="ml-auto rounded-lg px-3 py-1.5 text-sm font-semibold text-white"
            style={{ backgroundColor: palette.shades['600'] }}
          >
            Nova venda
          </span>
        </div>
        <div
          className="bg-white px-4 py-3"
          style={{ borderTop: `3px solid ${palette.shades['600']}` }}
        >
          <p className="text-sm font-bold">{tenantName}</p>
          <p className="text-xs text-slate-500">Fatura — prévia do documento</p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          disabled={busy}
          onClick={savePalette}
          className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-brand-700 disabled:opacity-60"
        >
          Aplicar paleta
        </button>
        <label className="cursor-pointer rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium transition hover:bg-slate-50">
          Escolher logo (PNG/JPG/WebP/SVG, máx. 512 KB)
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp,image/svg+xml"
            className="hidden"
            onChange={(e) => onFile(e.target.files?.[0])}
          />
        </label>
        {preview ? (
          <button
            type="button"
            disabled={busy}
            onClick={saveLogo}
            className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-brand-700 disabled:opacity-60"
          >
            Guardar logo
          </button>
        ) : null}
        {hasLogo && !preview ? (
          <button
            type="button"
            disabled={busy}
            onClick={removeLogo}
            className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium transition hover:bg-slate-50"
          >
            Remover logo
          </button>
        ) : null}
        <button
          type="button"
          disabled={busy}
          onClick={resetDefault}
          className="text-sm font-medium text-slate-600 underline-offset-2 hover:underline"
        >
          Repor identidade SAAS-FAR
        </button>
      </div>

      {error ? (
        <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>
      ) : null}
      {notice ? (
        <p className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          {notice}
        </p>
      ) : null}
    </section>
  );
}
