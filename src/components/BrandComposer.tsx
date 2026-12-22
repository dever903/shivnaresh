import { useEffect, useRef, useState } from 'react';
import { BookmarkPlus, Plus, RotateCcw, Sparkles, Trash2, Type, Upload } from 'lucide-react';
import { api } from '../lib/api';
import type { BrandTextLayer, LogoPrintFinish } from '../lib/logoFabricBlend';

export const ATHLETIC_FONTS = [
  'Oswald',
  'Bebas Neue',
  'Anton',
  'Barlow Condensed',
  'Teko',
  'Russo One',
  'Rajdhani',
  'Montserrat',
  'Black Ops One',
  'Playfair Display',
  'Pacifico',
  'Inter',
];

type SavedTextPreset = {
  id: string;
  name: string;
  payload: Partial<BrandTextLayer>;
};

interface BrandComposerProps {
  layers: BrandTextLayer[];
  onChange: (next: BrandTextLayer[]) => void;
  printFinish: LogoPrintFinish;
  onPrintFinishChange: (finish: LogoPrintFinish) => void;
  activeImageUrl?: string | null;
  isLight?: boolean;
}

const makeLayer = (overrides: Partial<BrandTextLayer> = {}): BrandTextLayer => ({
  id: `txt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
  text: 'TEAM NAME',
  fontFamily: 'Oswald',
  fontWeight: 700,
  italic: false,
  uppercase: true,
  align: 'center',
  color: '#ffffff',
  outlineColor: '#000000',
  outlineWidth: 0,
  letterSpacing: 2,
  lineHeight: 1.15,
  x: 50,
  y: 38,
  widthPct: 26,
  angle: 0,
  turn: 0,
  tilt: 0,
  wrapX: 0,
  wrapY: 0,
  bend: 0,
  printFinish: 'screenprint',
  fabricBlend: true,
  autoSkinMask: false,
  enabled: true,
  ...overrides,
});

export function BrandComposer({
  layers,
  onChange,
  printFinish,
  onPrintFinishChange,
  activeImageUrl,
  isLight = false,
}: BrandComposerProps) {
  const [selectedId, setSelectedId] = useState<string>(layers[0]?.id || '');
  const [presets, setPresets] = useState<SavedTextPreset[]>([]);
  const [customFonts, setCustomFonts] = useState<string[]>([]);
  const [presetName, setPresetName] = useState('');
  const [savingPreset, setSavingPreset] = useState(false);
  const [detecting, setDetecting] = useState(false);
  const [notice, setNotice] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);

  const active = layers.find((l) => l.id === selectedId) || layers[0] || null;

  useEffect(() => {
    if (layers.length > 0 && !layers.some((l) => l.id === selectedId)) {
      setSelectedId(layers[0].id);
    }
  }, [layers, selectedId]);

  useEffect(() => {
    let cancelled = false;
    api
      .getBrandPresets('text')
      .then((res) => {
        if (cancelled || !Array.isArray(res?.items)) return;
        setPresets(
          res.items.map((it) => ({
            id: it.id,
            name: it.name,
            payload: (it.payload || {}) as Partial<BrandTextLayer>,
          }))
        );
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const flash = (msg: string) => {
    setNotice(msg);
    setTimeout(() => setNotice((cur) => (cur === msg ? '' : cur)), 3500);
  };

  const colorTimersRef = useRef<{ color?: ReturnType<typeof setTimeout>; outline?: ReturnType<typeof setTimeout> }>({});
  const [draftColor, setDraftColor] = useState<string | null>(null);
  const [draftOutline, setDraftOutline] = useState<string | null>(null);

  useEffect(() => {
    setDraftColor(null);
    setDraftOutline(null);
  }, [active?.id]);

  useEffect(() => {
    return () => {
      clearTimeout(colorTimersRef.current.color);
      clearTimeout(colorTimersRef.current.outline);
    };
  }, []);

  const updateActive = (patch: Partial<BrandTextLayer>) => {
    if (!active) return;
    onChange(layers.map((l) => (l.id === active.id ? { ...l, ...patch } : l)));
  };

  const queueColorPatch = (key: 'color' | 'outline', value: string) => {
    if (key === 'color') setDraftColor(value);
    else setDraftOutline(value);
    clearTimeout(colorTimersRef.current[key]);
    colorTimersRef.current[key] = setTimeout(() => {
      if (key === 'color') updateActive({ color: value });
      else updateActive({ outlineColor: value });
    }, 90);
  };

  const flushColorPatch = (key: 'color' | 'outline', value: string) => {
    clearTimeout(colorTimersRef.current[key]);
    if (key === 'color') {
      setDraftColor(null);
      updateActive({ color: value });
    } else {
      setDraftOutline(null);
      updateActive({ outlineColor: value });
    }
  };

  const handleAddLayer = (overrides: Partial<BrandTextLayer> = {}) => {
    const layer = makeLayer({ printFinish, ...overrides });
    onChange([...layers, layer]);
    setSelectedId(layer.id);
  };

  const handleDeleteLayer = (id: string) => {
    const next = layers.filter((l) => l.id !== id);
    onChange(next);
    if (selectedId === id) setSelectedId(next[0]?.id || '');
  };

  const handleUploadFont = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const cleanName = file.name.replace(/\.(ttf|otf|woff2?)$/i, '').replace(/[^a-zA-Z0-9 _-]/g, '').trim() || 'CustomFont';
    try {
      const buf = await file.arrayBuffer();
      const face = new FontFace(cleanName, buf);
      await face.load();
      document.fonts.add(face);
      setCustomFonts((prev) => (prev.includes(cleanName) ? prev : [...prev, cleanName]));
      if (active) updateActive({ fontFamily: cleanName });
      else handleAddLayer({ fontFamily: cleanName });
      flash(`Loaded font "${cleanName}"`);
    } catch {
      flash('Could not load font file (.ttf/.otf/.woff2)');
    }
  };

  const handleSavePreset = async () => {
    if (!active) return;
    const name = (presetName || active.text.split('\n')[0] || 'Saved Text').trim().slice(0, 60);
    setSavingPreset(true);
    try {
      const payload: Partial<BrandTextLayer> = {
        text: active.text,
        fontFamily: active.fontFamily,
        fontWeight: active.fontWeight,
        italic: active.italic,
        uppercase: active.uppercase,
        align: active.align,
        color: active.color,
        outlineColor: active.outlineColor,
        outlineWidth: active.outlineWidth,
        letterSpacing: active.letterSpacing,
        lineHeight: active.lineHeight,
        x: active.x,
        y: active.y,
        widthPct: active.widthPct,
        angle: active.angle,
        turn: active.turn,
        tilt: active.tilt,
        wrapX: active.wrapX,
        wrapY: active.wrapY,
        bend: active.bend,
        printFinish: active.printFinish,
        fabricBlend: active.fabricBlend,
        autoSkinMask: active.autoSkinMask,
      };
      const res = await api.saveBrandPreset({ kind: 'text', name, payload });
      if (res?.item) {
        setPresets((prev) => [
          { id: res.item.id, name: res.item.name, payload },
          ...prev.filter((p) => p.id !== res.item.id),
        ]);
        setPresetName('');
        flash(`Saved "${res.item.name}"`);
      }
    } catch (err: any) {
      flash(err?.message || 'Save failed (sign in required)');
    } finally {
      setSavingPreset(false);
    }
  };

  const handleApplyPreset = (preset: SavedTextPreset) => {
    if (active) {
      // Restore full saved style AND saved position, size, angle, and wrap
      updateActive({
        ...preset.payload,
      });
    } else {
      handleAddLayer(preset.payload);
    }
    flash(`Applied "${preset.name}"`);
  };

  const handleDeletePreset = async (id: string) => {
    try {
      await api.deleteBrandPreset(id);
      setPresets((prev) => prev.filter((p) => p.id !== id));
    } catch {
      flash('Could not delete preset');
    }
  };

  const handleDetectFont = async () => {
    if (!activeImageUrl) {
      flash('Load a garment image first');
      return;
    }
    setDetecting(true);
    try {
      const res = await api.detectTextAndFont(activeImageUrl);
      if (res?.ok) {
        const bestFont = res.suggestedFonts?.[0] || 'Oswald';
        const patch: Partial<BrandTextLayer> = {
          ...(res.text ? { text: res.text } : {}),
          fontFamily: bestFont,
          color: res.colorHex || '#ffffff',
          outlineColor: res.outlineColor || '#000000',
          outlineWidth: res.outlineWidth || 0,
          uppercase: res.uppercase,
          fontWeight: res.bold ? 800 : 600,
          italic: res.italic,
          letterSpacing: res.letterSpacing,
        };
        if (active) updateActive(patch);
        else handleAddLayer(patch);
        flash(`Match: ${res.suggestedFonts?.join(', ') || bestFont}`);
      }
    } catch (err: any) {
      flash(err?.message || 'Font detect unavailable');
    } finally {
      setDetecting(false);
    }
  };

  const cardCls = isLight
    ? 'border-[#C9A468]/35 bg-[#4E4139]/90 text-[#f5f0e7]'
    : 'border-white/10 bg-white/[0.03] text-white';
  const inputCls = isLight
    ? 'w-full rounded-lg border border-[#C9A468]/40 bg-[#263B32] px-2.5 py-1.5 text-xs text-[#f5f0e7] placeholder:text-[#f5f0e7]/45 focus:outline-none focus:ring-1 focus:ring-[#C9A468]'
    : 'w-full rounded-lg border border-white/15 bg-black/40 px-2.5 py-1.5 text-xs text-white placeholder:text-white/40 focus:outline-none focus:ring-1 focus:ring-emerald-400';

  const allFonts = [...customFonts, ...ATHLETIC_FONTS];

  return (
    <div className={`rounded-xl border p-3 space-y-3 ${cardCls}`}>
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1.5">
          <Type className="h-3.5 w-3.5 text-[#C9A468]" />
          <span className="text-[11px] font-bold tracking-wide">Brand Finish &amp; Text Layers</span>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={detecting || !activeImageUrl}
            onClick={() => void handleDetectFont()}
            className="inline-flex items-center gap-1 rounded-lg border border-[#C9A468]/40 bg-[#C9A468]/15 px-2 py-1 text-[10px] font-semibold text-[#f5f0e7] hover:bg-[#C9A468]/25 disabled:opacity-40 cursor-pointer"
            title="Detect text & closest font from current garment image"
          >
            <Sparkles className="h-3 w-3" />
            {detecting ? 'Detecting…' : 'Detect Font'}
          </button>
          <button
            type="button"
            onClick={() => {
              try {
                const raw = localStorage.getItem('pixeljadu_copied_text_format');
                if (!raw) { flash('No copied text format yet — use Color Swap → Auto Text first.'); return; }
                const fmt = JSON.parse(raw) as Partial<BrandTextLayer>;
                handleAddLayer({
                  text: fmt.text || 'SHIV-NARESH',
                  fontFamily: fmt.fontFamily || 'Oswald',
                  fontWeight: fmt.fontWeight || 800,
                  italic: Boolean(fmt.italic),
                  uppercase: fmt.uppercase !== false,
                  color: fmt.color || '#ffffff',
                  outlineColor: fmt.outlineColor || '#000000',
                  outlineWidth: Number(fmt.outlineWidth) || 0,
                  letterSpacing: Number.isFinite(fmt.letterSpacing) ? Number(fmt.letterSpacing) : 2,
                });
                flash('Pasted text & format!');
              } catch {
                flash('Could not paste copied format.');
              }
            }}
            className="inline-flex items-center gap-1 rounded-lg border border-white/20 bg-white/5 hover:bg-white/10 px-2 py-1 text-[10px] font-semibold cursor-pointer"
            title="Paste text & font format copied from Color Swap → Auto Text"
          >
            Paste Format
          </button>
          <button
            type="button"
            onClick={() => handleAddLayer()}
            className="inline-flex items-center gap-1 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] px-2.5 py-1 text-[10px] font-bold text-white cursor-pointer"
          >
            <Plus className="h-3 w-3" />
            Add Text
          </button>
        </div>
      </div>

      {/* Shared Print Finish for BOTH Logo + Text */}
      <div>
        <span className="text-[10px] opacity-70 block mb-1">Fabric Finish (Logo + Text)</span>
        <div className="grid grid-cols-3 gap-1.5">
          {([
            { id: 'screenprint' as LogoPrintFinish, label: 'Screenprint' },
            { id: 'sublimation' as LogoPrintFinish, label: 'Sublimation' },
            { id: 'embroidery' as LogoPrintFinish, label: 'Embroidery' },
          ]).map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => {
                onPrintFinishChange(f.id);
                if (active) updateActive({ printFinish: f.id });
              }}
              className={`rounded-lg py-1.5 text-[10px] font-semibold border transition cursor-pointer ${
                printFinish === f.id
                  ? 'border-[#C9A468] bg-[#C9A468] text-[#1A1408]'
                  : 'border-white/15 bg-black/20 hover:bg-white/10'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {notice && (
        <div className="rounded-lg bg-black/30 px-2.5 py-1 text-[10px] font-medium text-[#f5f0e7]/90">
          {notice}
        </div>
      )}

      {/* Saved Reusable Text Presets (MongoDB) */}
      {presets.length > 0 && (
        <div className="space-y-1">
          <span className="text-[10px] opacity-70 block">Saved Text Presets</span>
          <div className="flex flex-wrap gap-1.5">
            {presets.map((p) => (
              <div
                key={p.id}
                className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-black/25 px-2 py-1 text-[10px]"
              >
                <button
                  type="button"
                  onClick={() => handleApplyPreset(p)}
                  className="font-semibold hover:underline cursor-pointer"
                  title="Apply saved text/font/style at current position"
                >
                  {p.name}
                </button>
                <button
                  type="button"
                  onClick={() => void handleDeletePreset(p.id)}
                  className="opacity-50 hover:opacity-100 hover:text-red-400 cursor-pointer"
                  title="Delete preset"
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Active Text Layers Selector */}
      {layers.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {layers.map((l, idx) => (
            <button
              key={l.id}
              type="button"
              onClick={() => setSelectedId(l.id)}
              className={`rounded-lg px-2 py-1 text-[10px] font-semibold border cursor-pointer ${
                active?.id === l.id
                  ? 'border-[#2563EB] bg-[#2563EB]/25 text-white'
                  : 'border-white/15 bg-black/20 opacity-80'
              }`}
            >
              {l.text.split('\n')[0].slice(0, 14) || `Text ${idx + 1}`}
            </button>
          ))}
        </div>
      )}

      {/* Active Text Layer Editor */}
      {active && (
        <div className="space-y-2.5 pt-1 border-t border-white/10">
          <div className="flex items-start gap-2">
            <textarea
              rows={2}
              value={active.text}
              onChange={(e) => updateActive({ text: e.target.value })}
              placeholder="Type single or multi-line text (Enter for new line)"
              className={`${inputCls} resize-y`}
            />
            <button
              type="button"
              onClick={() => handleDeleteLayer(active.id)}
              className="rounded-lg border border-red-400/30 bg-red-500/10 p-2 text-red-300 hover:bg-red-500/20 cursor-pointer"
              title="Remove text layer"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <span className="text-[10px] opacity-70 block mb-1">Font</span>
              <select
                value={active.fontFamily}
                onChange={(e) => updateActive({ fontFamily: e.target.value })}
                className={inputCls}
                style={{ fontFamily: `"${active.fontFamily}", sans-serif` }}
              >
                {allFonts.map((f) => (
                  <option key={f} value={f} style={{ fontFamily: `"${f}", sans-serif` }}>
                    {f}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col justify-end">
              <label className="inline-flex items-center justify-center gap-1 rounded-lg border border-dashed border-white/25 py-1.5 px-2 text-[10px] font-semibold hover:bg-white/10 cursor-pointer">
                <Upload className="h-3 w-3" />
                Upload Font
                <input type="file" accept=".ttf,.otf,.woff,.woff2" onChange={(e) => void handleUploadFont(e)} className="hidden" />
              </label>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2 items-center">
            <label className="flex items-center gap-1.5 text-[10px]">
              <input
                type="color"
                value={draftColor ?? active.color ?? '#ffffff'}
                onChange={(e) => queueColorPatch('color', e.target.value)}
                onBlur={(e) => flushColorPatch('color', e.target.value)}
                className="h-6 w-8 rounded border border-white/20 bg-transparent cursor-pointer"
              />
              <span>Color</span>
            </label>
            <label className="flex items-center gap-1.5 text-[10px]">
              <input
                type="color"
                value={draftOutline ?? active.outlineColor ?? '#000000'}
                onChange={(e) => queueColorPatch('outline', e.target.value)}
                onBlur={(e) => flushColorPatch('outline', e.target.value)}
                className="h-6 w-8 rounded border border-white/20 bg-transparent cursor-pointer"
              />
              <span>Outline</span>
            </label>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => updateActive({ uppercase: !active.uppercase })}
                className={`flex-1 rounded py-1 text-[10px] font-bold border cursor-pointer ${active.uppercase ? 'border-[#C9A468] bg-[#C9A468]/25' : 'border-white/15 opacity-70'}`}
                title="Uppercase"
              >
                AA
              </button>
              <button
                type="button"
                onClick={() => updateActive({ italic: !active.italic })}
                className={`flex-1 rounded py-1 text-[10px] italic font-bold border cursor-pointer ${active.italic ? 'border-[#C9A468] bg-[#C9A468]/25' : 'border-white/15 opacity-70'}`}
                title="Italic"
              >
                I
              </button>
            </div>
          </div>

          {/* Basic Position & Size (Image-Relative % — zero screen-size drift) */}
          <div className="grid grid-cols-2 gap-2 text-[10px]">
            <label className="space-y-0.5">
              <span className="flex justify-between"><span>Size</span><span>{active.widthPct}%</span></span>
              <input type="range" min={2} max={85} step={0.5} value={active.widthPct} onChange={(e) => updateActive({ widthPct: Number(e.target.value) })} className="w-full accent-[#C9A468]" />
            </label>
            <label className="space-y-0.5">
              <span className="flex justify-between"><span>Rotate</span><span>{active.angle}°</span></span>
              <input type="range" min={-180} max={180} step={1} value={active.angle} onChange={(e) => updateActive({ angle: Number(e.target.value) })} className="w-full accent-[#C9A468]" />
            </label>
            <label className="space-y-0.5">
              <span className="flex justify-between"><span>Left / Right (X)</span><span>{active.x}%</span></span>
              <input type="range" min={5} max={95} step={0.5} value={active.x} onChange={(e) => updateActive({ x: Number(e.target.value) })} className="w-full accent-[#C9A468]" />
            </label>
            <label className="space-y-0.5">
              <span className="flex justify-between"><span>Up / Down (Y)</span><span>{active.y}%</span></span>
              <input type="range" min={5} max={95} step={0.5} value={active.y} onChange={(e) => updateActive({ y: Number(e.target.value) })} className="w-full accent-[#C9A468]" />
            </label>
          </div>

          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            className="text-[10px] font-semibold opacity-75 hover:opacity-100 underline cursor-pointer"
          >
            {showAdvanced ? 'Hide advanced controls' : 'More controls (outline, spacing, wrap, curve)'}
          </button>

          {showAdvanced && (
            <div className="grid grid-cols-2 gap-2 text-[10px] pt-1">
              <label className="space-y-0.5">
                <span className="flex justify-between"><span>Outline Width</span><span>{active.outlineWidth || 0}</span></span>
                <input type="range" min={0} max={10} step={0.5} value={active.outlineWidth || 0} onChange={(e) => updateActive({ outlineWidth: Number(e.target.value) })} className="w-full accent-[#C9A468]" />
              </label>
              <label className="space-y-0.5">
                <span className="flex justify-between"><span>Letter Spacing</span><span>{active.letterSpacing ?? 2}</span></span>
                <input type="range" min={-2} max={18} step={1} value={active.letterSpacing ?? 2} onChange={(e) => updateActive({ letterSpacing: Number(e.target.value) })} className="w-full accent-[#C9A468]" />
              </label>
              <label className="space-y-0.5">
                <span className="flex justify-between"><span>Line Height</span><span>{(active.lineHeight || 1.15).toFixed(2)}</span></span>
                <input type="range" min={0.9} max={1.9} step={0.05} value={active.lineHeight || 1.15} onChange={(e) => updateActive({ lineHeight: Number(e.target.value) })} className="w-full accent-[#C9A468]" />
              </label>
              <label className="space-y-0.5">
                <span className="flex justify-between"><span>Curve Arc</span><span>{active.bend || 0}</span></span>
                <input type="range" min={-30} max={30} step={1} value={active.bend || 0} onChange={(e) => updateActive({ bend: Number(e.target.value) })} className="w-full accent-[#C9A468]" />
              </label>
              <label className="space-y-0.5">
                <span className="flex justify-between"><span>Wrap X</span><span>{((active.wrapX || 0) * 100).toFixed(0)}%</span></span>
                <input type="range" min={-1} max={1} step={0.05} value={active.wrapX || 0} onChange={(e) => updateActive({ wrapX: Number(e.target.value) })} className="w-full accent-[#C9A468]" />
              </label>
              <label className="space-y-0.5">
                <span className="flex justify-between"><span>Turn L/R</span><span>{((active.turn || 0) * 100).toFixed(0)}%</span></span>
                <input type="range" min={-1} max={1} step={0.05} value={active.turn || 0} onChange={(e) => updateActive({ turn: Number(e.target.value) })} className="w-full accent-[#C9A468]" />
              </label>
              <div className="col-span-2 flex items-center justify-between gap-2 pt-1">
                <div className="flex gap-1">
                  {(['left', 'center', 'right'] as const).map((al) => (
                    <button
                      key={al}
                      type="button"
                      onClick={() => updateActive({ align: al })}
                      className={`rounded px-2 py-0.5 text-[10px] border capitalize cursor-pointer ${
                        (active.align || 'center') === al ? 'border-[#C9A468] bg-[#C9A468]/25' : 'border-white/15 opacity-70'
                      }`}
                    >
                      {al}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => updateActive({ angle: 0, turn: 0, tilt: 0, wrapX: 0, wrapY: 0, bend: 0 })}
                  className="inline-flex items-center gap-1 text-[10px] opacity-75 hover:opacity-100 cursor-pointer"
                >
                  <RotateCcw className="h-3 w-3" /> Reset warp
                </button>
              </div>
            </div>
          )}

          {/* Save Preset to MongoDB */}
          <div className="flex items-center gap-1.5 pt-1 border-t border-white/10">
            <input
              type="text"
              value={presetName}
              onChange={(e) => setPresetName(e.target.value)}
              placeholder="Preset name (e.g. Delhi FC Back)"
              className={inputCls}
            />
            <button
              type="button"
              disabled={savingPreset}
              onClick={() => void handleSavePreset()}
              className="shrink-0 inline-flex items-center gap-1 rounded-lg bg-[#C9A468] hover:bg-[#b89254] px-2.5 py-1.5 text-[10px] font-bold text-[#1A1408] disabled:opacity-50 cursor-pointer"
            >
              <BookmarkPlus className="h-3 w-3" />
              {savingPreset ? 'Saving…' : 'Save'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
