import { useState } from 'react';
import { Check, AlertTriangle } from 'lucide-react';

export type SleeveOption = 'half' | 'full' | '';
export type LowerLengthOption = 'half' | 'full' | '';
export type LowerHemOption = 'rubber' | 'open' | '';
export type BinaryToggleOption = 'with' | 'none' | '';
export type ZipOption = 'open' | 'close' | '';
export type CapTypeOption = 'wear_on_model' | 'on_back' | 'same_as_model' | '';

export interface GarmentOptions {
  sleeve: SleeveOption;
  lowerLength: LowerLengthOption;
  lowerHem: LowerHemOption; // required only when lowerLength === 'full'
  logo: BinaryToggleOption;
  text: BinaryToggleOption;
  zip: ZipOption;
  capType: CapTypeOption;
}

export const EMPTY_GARMENT_OPTIONS: GarmentOptions = {
  sleeve: '',
  lowerLength: '',
  lowerHem: '',
  logo: '',
  text: '',
  zip: '',
  capType: '',
};

export function isGarmentOptionsComplete(opts?: GarmentOptions | null): boolean {
  if (!opts) return false;
  if (!opts.sleeve || !opts.lowerLength || !opts.logo || !opts.text || !opts.zip || !opts.capType) return false;
  if (opts.lowerLength === 'full' && !opts.lowerHem) return false;
  return true;
}

export function composeGarmentOptionsPrompt(opts?: GarmentOptions | null): string {
  if (!opts) return '';
  const parts: string[] = [];
  if (opts.sleeve === 'half') parts.push('SLEEVE LENGTH: half sleeves / short sleeves ending near the bicep or elbow');
  else if (opts.sleeve === 'full') parts.push('SLEEVE LENGTH: full-length long sleeves reaching all the way to the wrists');

  if (opts.lowerLength === 'half') {
    parts.push('LOWER LENGTH: half-length athletic shorts ending above or at the knee');
  } else if (opts.lowerLength === 'full') {
    if (opts.lowerHem === 'rubber') {
      parts.push('LOWER LENGTH & HEM: full-length athletic track pants with elastic rubber cuffed/jogger ankles gathered neatly above sneakers');
    } else if (opts.lowerHem === 'open') {
      parts.push('LOWER LENGTH & HEM: full-length athletic track pants with straight open-hem leg openings falling freely over sneakers (no elastic ankle cuff)');
    } else {
      parts.push('LOWER LENGTH: full-length athletic track pants reaching sneakers');
    }
  }

  if (opts.logo === 'with') parts.push('LOGO: keep authentic brand logo visible on the garment (no duplicate logos)');
  else if (opts.logo === 'none') parts.push('LOGO: remove all brand logos and emblems completely — render garment unbranded with clean matching fabric');

  if (opts.text === 'with') parts.push('TEXT: keep authentic printed/embroidered text graphics on the garment accurately');
  else if (opts.text === 'none') parts.push('TEXT: remove all printed/embroidered text, wordmarks, and lettering completely — clean matching fabric only');

  if (opts.zip === 'open') parts.push('ZIP: jacket/top zipper must be OPEN showing the neckline/inner layer naturally');
  else if (opts.zip === 'close') parts.push('ZIP: jacket/top zipper must be fully CLOSED neatly up to the collar');

  if (opts.capType === 'wear_on_model') parts.push('HOODIE CAP: attached hoodie cap worn UP over the model’s head naturally');
  else if (opts.capType === 'on_back') parts.push('HOODIE CAP: attached hoodie cap resting DOWN neatly on the model’s upper back/shoulders');
  else if (opts.capType === 'same_as_model') parts.push('HOODIE CAP / COLLAR: follow the exact hood/collar style shown on the garment/model reference');

  return parts.join('. ');
}

export interface GarmentOptionsPoseRef {
  key: string;
  label: string;
  url?: string;
}

interface GarmentOptionsPanelProps {
  poses: GarmentOptionsPoseRef[];
  poseOptionsMap: Record<string, GarmentOptions>;
  onChangePoseOptionsMap: (next: Record<string, GarmentOptions>) => void;
  isLight?: boolean;
}

function PillRow<T extends string>({
  label,
  value,
  options,
  onSelect,
  isLight,
}: {
  label: string;
  value: T;
  options: Array<{ id: T; label: string }>;
  onSelect: (id: T) => void;
  isLight: boolean;
}) {
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-[10px]">
        <span className={`font-semibold uppercase tracking-wide ${isLight ? 'text-slate-700' : 'text-white/75'}`}>
          {label} <span className="text-red-400">*</span>
        </span>
        {!value && <span className="text-[9px] text-amber-400 font-semibold">Required</span>}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {options.map((opt) => {
          const active = value === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              onClick={() => onSelect(opt.id)}
              className={`flex-1 min-w-[82px] rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition cursor-pointer ${
                active
                  ? 'border-[#C9A468] bg-[#C9A468] text-[#1A1408] shadow-sm'
                  : isLight
                    ? 'border-gray-300 bg-white text-gray-800 hover:bg-gray-100'
                    : 'border-white/15 bg-black/30 text-white/80 hover:bg-white/10'
              }`}
            >
              {opt.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function GarmentOptionsPanel({
  poses,
  poseOptionsMap,
  onChangePoseOptionsMap,
  isLight = false,
}: GarmentOptionsPanelProps) {
  const [scope, setScope] = useState<'all' | 'selective'>('all');
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [draft, setDraft] = useState<GarmentOptions>(() => {
    const first = poses[0] ? poseOptionsMap[poses[0].key] : undefined;
    return first ? { ...first } : { ...EMPTY_GARMENT_OPTIONS };
  });

  if (poses.length === 0) return null;

  const missingPoses = poses.filter((p) => !isGarmentOptionsComplete(poseOptionsMap[p.key]));
  const allComplete = missingPoses.length === 0;

  const updateDraft = (patch: Partial<GarmentOptions>) => {
    const nextDraft: GarmentOptions = { ...draft, ...patch };
    if (patch.lowerLength === 'half') nextDraft.lowerHem = '';
    setDraft(nextDraft);
    if (scope === 'all') {
      const nextMap: Record<string, GarmentOptions> = { ...poseOptionsMap };
      for (const p of poses) nextMap[p.key] = { ...nextDraft };
      onChangePoseOptionsMap(nextMap);
    }
  };

  const togglePoseSelection = (key: string) => {
    setSelectedKeys((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  };

  const handleApplySelective = () => {
    if (selectedKeys.length === 0 || !isGarmentOptionsComplete(draft)) return;
    const nextMap: Record<string, GarmentOptions> = { ...poseOptionsMap };
    for (const k of selectedKeys) nextMap[k] = { ...draft };
    onChangePoseOptionsMap(nextMap);
    // Keep only still-incomplete poses ready so user can quickly finish the remaining ones
    const remainingKeys = poses.filter((p) => !isGarmentOptionsComplete(nextMap[p.key])).map((p) => p.key);
    setSelectedKeys(remainingKeys);
  };

  const handleSelectMissing = () => {
    setSelectedKeys(missingPoses.map((p) => p.key));
  };

  return (
    <div
      id="garment-options-panel"
      className={`rounded-2xl border p-3.5 space-y-3 ${
        allComplete
          ? isLight
            ? 'border-emerald-300 bg-emerald-50/40'
            : 'border-emerald-500/35 bg-emerald-950/20'
          : isLight
            ? 'border-amber-300 bg-amber-50/50'
            : 'border-amber-500/40 bg-amber-950/15'
      }`}
    >
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div>
          <h4 className={`text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 ${isLight ? 'text-slate-900' : 'text-white'}`}>
            {allComplete ? (
              <Check className="h-3.5 w-3.5 text-emerald-500" />
            ) : (
              <AlertTriangle className="h-3.5 w-3.5 text-amber-400" />
            )}
            Garment Style Options (Mandatory)
          </h4>
          <p className={`text-[10px] mt-0.5 ${isLight ? 'text-slate-600' : 'text-white/60'}`}>
            {allComplete
              ? `Ready for all ${poses.length} pose${poses.length > 1 ? 's' : ''} — auto-added to prompt in background.`
              : `${missingPoses.length} of ${poses.length} pose${poses.length > 1 ? 's' : ''} still need all options selected.`}
          </p>
        </div>

        {poses.length > 1 && (
          <div className={`inline-flex rounded-lg border p-0.5 text-[10px] font-semibold ${isLight ? 'border-gray-300 bg-white' : 'border-white/15 bg-black/40'}`}>
            <button
              type="button"
              onClick={() => {
                setScope('all');
                if (isGarmentOptionsComplete(draft)) {
                  const nextMap: Record<string, GarmentOptions> = { ...poseOptionsMap };
                  for (const p of poses) nextMap[p.key] = { ...draft };
                  onChangePoseOptionsMap(nextMap);
                }
              }}
              className={`px-2.5 py-1 rounded-md cursor-pointer transition ${
                scope === 'all' ? 'bg-[#2563EB] text-white font-bold' : isLight ? 'text-gray-700' : 'text-white/70'
              }`}
            >
              All Poses ({poses.length})
            </button>
            <button
              type="button"
              onClick={() => {
                setScope('selective');
                setSelectedKeys((prev) => (prev.length > 0 ? prev : missingPoses.map((p) => p.key)));
              }}
              className={`px-2.5 py-1 rounded-md cursor-pointer transition ${
                scope === 'selective' ? 'bg-[#2563EB] text-white font-bold' : isLight ? 'text-gray-700' : 'text-white/70'
              }`}
            >
              Selective
            </button>
          </div>
        )}
      </div>

      {/* Selective per-pose picker */}
      {poses.length > 1 && scope === 'selective' && (
        <div className="space-y-1.5 pt-1 border-t border-white/10">
          <div className="flex items-center justify-between text-[10px]">
            <span className="opacity-75 font-semibold">Select poses to apply these options to:</span>
            <div className="flex items-center gap-2">
              {missingPoses.length > 0 && (
                <button
                  type="button"
                  onClick={handleSelectMissing}
                  className="text-amber-400 hover:underline font-semibold cursor-pointer"
                >
                  Select pending ({missingPoses.length})
                </button>
              )}
              <button
                type="button"
                onClick={() => setSelectedKeys(poses.map((p) => p.key))}
                className="opacity-75 hover:underline cursor-pointer"
              >
                All
              </button>
            </div>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {poses.map((p, idx) => {
              const done = isGarmentOptionsComplete(poseOptionsMap[p.key]);
              const picked = selectedKeys.includes(p.key);
              return (
                <button
                  key={p.key}
                  type="button"
                  onClick={() => togglePoseSelection(p.key)}
                  className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[10px] font-semibold cursor-pointer transition ${
                    picked
                      ? 'border-[#2563EB] bg-[#2563EB]/25 text-white ring-1 ring-[#2563EB]'
                      : done
                        ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                        : 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                  }`}
                >
                  <span>{done ? '✓' : '○'}</span>
                  <span className="max-w-[120px] truncate">#{idx + 1} {p.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Mandatory Option Groups */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
        <PillRow
          label="Sleeve"
          value={draft.sleeve}
          options={[
            { id: 'half', label: 'Half Sleeve' },
            { id: 'full', label: 'Full Sleeve' },
          ]}
          onSelect={(sleeve) => updateDraft({ sleeve })}
          isLight={isLight}
        />

        <PillRow
          label="Lower"
          value={draft.lowerLength}
          options={[
            { id: 'half', label: 'Half (Shorts)' },
            { id: 'full', label: 'Full (Pants)' },
          ]}
          onSelect={(lowerLength) => updateDraft({ lowerLength })}
          isLight={isLight}
        />

        {draft.lowerLength === 'full' && (
          <div className="sm:col-span-2">
            <PillRow
              label="Lower Ankle / Hem"
              value={draft.lowerHem}
              options={[
                { id: 'rubber', label: 'Rubber (Elastic Cuff)' },
                { id: 'open', label: 'Open from Ankle' },
              ]}
              onSelect={(lowerHem) => updateDraft({ lowerHem })}
              isLight={isLight}
            />
          </div>
        )}

        <PillRow
          label="Logo"
          value={draft.logo}
          options={[
            { id: 'with', label: 'With Logo' },
            { id: 'none', label: 'No Logo' },
          ]}
          onSelect={(logo) => updateDraft({ logo })}
          isLight={isLight}
        />

        <PillRow
          label="Text"
          value={draft.text}
          options={[
            { id: 'with', label: 'With Text' },
            { id: 'none', label: 'No Text' },
          ]}
          onSelect={(text) => updateDraft({ text })}
          isLight={isLight}
        />

        <PillRow
          label="Zip"
          value={draft.zip}
          options={[
            { id: 'open', label: 'Zip Open' },
            { id: 'close', label: 'Zip Close' },
          ]}
          onSelect={(zip) => updateDraft({ zip })}
          isLight={isLight}
        />

        <PillRow
          label="Cap / Hoodie Type"
          value={draft.capType}
          options={[
            { id: 'wear_on_model', label: 'Cap Wear on Model' },
            { id: 'on_back', label: 'Cap on Back' },
            { id: 'same_as_model', label: 'Same as Model' },
          ]}
          onSelect={(capType) => updateDraft({ capType })}
          isLight={isLight}
        />
      </div>

      {poses.length > 1 && scope === 'selective' && (
        <div className="flex items-center justify-between gap-2 pt-2 border-t border-white/10">
          <span className="text-[10px] opacity-75">
            {selectedKeys.length === 0
              ? 'Pick one or more poses above.'
              : `${selectedKeys.length} pose(s) selected`}
          </span>
          <button
            type="button"
            disabled={selectedKeys.length === 0 || !isGarmentOptionsComplete(draft)}
            onClick={handleApplySelective}
            className="rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 disabled:cursor-not-allowed px-3 py-1.5 text-[11px] font-bold text-white cursor-pointer transition"
          >
            Apply to Selected ({selectedKeys.length})
          </button>
        </div>
      )}
    </div>
  );
}
