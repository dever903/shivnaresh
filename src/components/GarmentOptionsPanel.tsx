import { useState } from 'react';
import { Check, AlertTriangle, SkipForward } from 'lucide-react';

export type TryOnTargetKind = 'upper' | 'lower' | 'both' | null | undefined;
export type SleeveOption = 'half' | 'full' | 'same_as_model' | 'skip' | '';
export type LowerLengthOption = 'half' | 'full' | 'same_as_model' | 'skip' | '';
export type LowerHemOption = 'rubber' | 'open' | 'same_as_model' | 'skip' | '';
export type BinaryToggleOption = 'with' | 'none' | 'same_as_model' | 'skip' | '';
export type ZipOption = 'open' | 'close' | 'same_as_model' | 'skip' | '';
export type CapTypeOption = 'wear_on_model' | 'on_back' | 'same_as_model' | 'skip' | '';
export type CollarTypeOption = string;

export const COLLAR_OPTIONS: ReadonlyArray<{ id: string; label: string; img: string; promptText: string }> = [
  { id: 'round-neck', label: 'Round Neck', img: '/garment-options/collar/round-neck.jpg', promptText: 'classic round circular neckline' },
  { id: 'crew-neck', label: 'Crew Neck', img: '/garment-options/collar/crew-neck.jpg', promptText: 'close-fitting crew neck ribbed round neckline' },
  { id: 'scoop-neck', label: 'Scoop Neck', img: '/garment-options/collar/scoop-neck.jpg', promptText: 'wider and deeper scoop round neckline' },
  { id: 'v-neck', label: 'V-Neck', img: '/garment-options/collar/v-neck.jpg', promptText: 'V-shaped V-neck collar' },
  { id: 'deep-v-neck', label: 'Deep V-Neck', img: '/garment-options/collar/deep-v-neck.jpg', promptText: 'pronounced deep V-neck collar' },
  { id: 'double-v-neck', label: 'Double V-Neck', img: '/garment-options/collar/double-v-neck.jpg', promptText: 'double-layered striped V-neck collar' },
  { id: 'funnel-neck', label: 'Funnel Neck', img: '/garment-options/collar/funnel-neck.jpg', promptText: 'high snug funnel neck collar' },
  { id: 'turtleneck', label: 'Turtleneck', img: '/garment-options/collar/turtleneck.jpg', promptText: 'high folded turtleneck collar covering the neck' },
  { id: 'mock-neck', label: 'Mock Neck', img: '/garment-options/collar/mock-neck.jpg', promptText: 'short stand-up mock neck collar' },
  { id: 'stand-collar', label: 'Stand Collar', img: '/garment-options/collar/stand-collar.jpg', promptText: 'neat upright mandarin/stand collar without folds' },
  { id: 'hooded-neck', label: 'Hooded Neck', img: '/garment-options/collar/hooded-neck.jpg', promptText: 'attached hooded neckline with hoodie cap' },
  { id: 'cowl-neck', label: 'Cowl Neck', img: '/garment-options/collar/cowl-neck.jpg', promptText: 'loose draped cowl neckline' },
  { id: 'polo-collar', label: 'Polo Collar', img: '/garment-options/collar/polo-collar.jpg', promptText: 'sporty folded polo collar with button placket' },
  { id: 'shirt-collar', label: 'Shirt Collar', img: '/garment-options/collar/shirt-collar.jpg', promptText: 'classic pointed shirt collar' },
  { id: 'henley-neck', label: 'Henley Neck', img: '/garment-options/collar/henley-neck.jpg', promptText: 'round henley neckline with front button placket' },
  { id: 'spread-collar', label: 'Spread Collar', img: '/garment-options/collar/spread-collar.jpg', promptText: 'wide spread collar' },
];

export interface GarmentOptions {
  sleeve: SleeveOption;
  lowerLength: LowerLengthOption;
  lowerHem: LowerHemOption;
  logo: BinaryToggleOption;
  text: BinaryToggleOption;
  zip: ZipOption;
  capType: CapTypeOption;
  collarType: CollarTypeOption;
}

export const EMPTY_GARMENT_OPTIONS: GarmentOptions = {
  sleeve: '',
  lowerLength: '',
  lowerHem: '',
  logo: '',
  text: '',
  zip: '',
  capType: '',
  collarType: '',
};

export function getVisibleGarmentFields(target: TryOnTargetKind): Array<keyof GarmentOptions> {
  if (target === 'upper') return ['sleeve', 'collarType', 'logo', 'text', 'zip', 'capType'];
  if (target === 'lower') return ['lowerLength', 'lowerHem', 'logo', 'text'];
  return ['sleeve', 'collarType', 'lowerLength', 'lowerHem', 'logo', 'text', 'zip', 'capType'];
}

export function isGarmentOptionsComplete(opts?: GarmentOptions | null, target: TryOnTargetKind = 'both'): boolean {
  if (!opts) return false;
  const fields = getVisibleGarmentFields(target);
  for (const k of fields) {
    // Only skip bottom hem check if user explicitly picked half shorts
    if (k === 'lowerHem' && opts.lowerLength === 'half') continue;
    if (!opts[k]) return false;
  }
  return true;
}

export function composeGarmentOptionsPrompt(opts?: GarmentOptions | null, target: TryOnTargetKind = 'both'): string {
  if (!opts) return '';
  const visible = new Set(getVisibleGarmentFields(target));
  const parts: string[] = [];

  if (visible.has('sleeve')) {
    if (opts.sleeve === 'half') parts.push('SLEEVE LENGTH: half sleeves / short sleeves ending near the bicep or elbow');
    else if (opts.sleeve === 'full') parts.push('SLEEVE LENGTH: full-length long sleeves reaching all the way to the wrists');
    else if (opts.sleeve === 'same_as_model') parts.push('SLEEVE LENGTH: follow the exact sleeve length shown on the model/garment reference');
  }

  if (visible.has('lowerLength')) {
    if (opts.lowerLength === 'half') {
      parts.push('LOWER LENGTH: half-length athletic shorts ending above or at the knee');
    } else if (opts.lowerLength === 'full') {
      parts.push('LOWER LENGTH: full-length athletic track pants reaching sneakers');
    } else if (opts.lowerLength === 'same_as_model') {
      parts.push('LOWER LENGTH: follow the exact lower length shown on the model/garment reference');
    }
  }

  if (visible.has('lowerHem') && opts.lowerLength !== 'half') {
    if (opts.lowerHem === 'rubber') {
      parts.push('LOWER BOTTOM HEM: elastic rubber cuffed/jogger ankles gathered snugly above sneakers');
    } else if (opts.lowerHem === 'open') {
      parts.push('LOWER BOTTOM HEM: straight open-hem leg openings falling freely over sneakers (no elastic ankle cuff)');
    } else if (opts.lowerHem === 'same_as_model') {
      parts.push('LOWER BOTTOM HEM: keep the exact bottom ankle hem style shown on the model/garment reference');
    }
  }

  if (visible.has('logo')) {
    if (opts.logo === 'with') parts.push('LOGO: keep authentic brand logo visible on the garment (no duplicate logos)');
    else if (opts.logo === 'none') parts.push('LOGO: remove all brand logos and emblems completely — render garment unbranded with clean matching fabric');
    else if (opts.logo === 'same_as_model') parts.push('LOGO: match the exact logo placement and presence shown on the reference garment/model');
  }

  if (visible.has('text')) {
    if (opts.text === 'with') parts.push('TEXT: keep authentic printed/embroidered text graphics on the garment accurately');
    else if (opts.text === 'none') parts.push('TEXT: remove all printed/embroidered text, wordmarks, and lettering completely — clean matching fabric only');
    else if (opts.text === 'same_as_model') parts.push('TEXT: match the exact text graphics shown on the reference garment/model');
  }

  if (visible.has('zip')) {
    if (opts.zip === 'open') parts.push('ZIP: jacket/top zipper must be OPEN showing the neckline/inner layer naturally');
    else if (opts.zip === 'close') parts.push('ZIP: jacket/top zipper must be fully CLOSED neatly up to the collar');
    else if (opts.zip === 'same_as_model') parts.push('ZIP: follow the exact zipper opening/closure state shown on the model/garment reference');
  }

  if (visible.has('capType')) {
    if (opts.capType === 'wear_on_model') parts.push('HOODIE CAP: attached hoodie cap worn UP over the model’s head naturally');
    else if (opts.capType === 'on_back') parts.push('HOODIE CAP: attached hoodie cap resting DOWN neatly on the model’s upper back/shoulders');
    else if (opts.capType === 'same_as_model') parts.push('HOODIE CAP / COLLAR: follow the exact hood/collar style shown on the garment/model reference');
  }

  if (visible.has('collarType') && opts.collarType && opts.collarType !== 'skip') {
    if (opts.collarType === 'same_as_model') {
      parts.push('COLLAR / NECKLINE TYPE: keep the exact collar/neckline style shown on the reference model/garment');
    } else {
      const found = COLLAR_OPTIONS.find((c) => c.id === opts.collarType);
      const collarDesc = found ? `${found.label} (${found.promptText})` : opts.collarType;
      parts.push(`COLLAR / NECKLINE TYPE: ${collarDesc}`);
    }
  }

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
  tryOnTarget?: TryOnTargetKind;
  isLight?: boolean;
}

type VisualOpt<T extends string> = {
  id: T;
  label: string;
  img?: string;
};

function OptionCardRow<T extends string>({
  label,
  value,
  options,
  onSelect,
  isLight,
}: {
  label: string;
  value: T;
  options: Array<VisualOpt<T>>;
  onSelect: (id: T) => void;
  isLight: boolean;
}) {
  const visualOpts = options.filter((o) => Boolean(o.img));
  const textOpts = options.filter((o) => !o.img);
  const isSkipped = value === 'skip';

  return (
    <div
      className={`rounded-xl border p-2.5 space-y-2 transition-colors ${
        isSkipped
          ? isLight
            ? 'border-gray-200 bg-gray-100/60 opacity-75'
            : 'border-white/10 bg-black/20 opacity-75'
          : isLight
            ? 'border-gray-200 bg-white'
            : 'border-white/10 bg-black/25'
      }`}
    >
      <div className="flex items-center justify-between gap-2 text-[10px]">
        <span className={`font-semibold uppercase tracking-wide ${isLight ? 'text-slate-800' : 'text-white/85'}`}>
          {label} {!isSkipped && <span className="text-red-400">*</span>}
        </span>
        {isSkipped ? (
          <span className="text-[9px] font-semibold text-white/55">Skipped (no prompt text)</span>
        ) : !value ? (
          <span className="text-[9px] text-amber-400 font-semibold">Required</span>
        ) : (
          <span className="text-[9px] text-emerald-400 font-semibold inline-flex items-center gap-0.5">
            <Check className="h-2.5 w-2.5" /> Selected
          </span>
        )}
      </div>

      {/* Visual reference cards (real product images with uniform aspect & fit) */}
      <div className="grid grid-cols-2 gap-2">
        {visualOpts.map((opt) => {
          const active = value === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              onClick={() => onSelect(opt.id)}
              className={`group relative overflow-hidden rounded-lg border text-left transition active:scale-[0.98] cursor-pointer ${
                active
                  ? 'border-[#C9A468] ring-2 ring-[#C9A468] bg-[#C9A468]/10'
                  : isLight
                    ? 'border-gray-200 bg-gray-50 hover:border-gray-400'
                    : 'border-white/15 bg-black/40 hover:border-white/35'
              }`}
            >
              <div className="aspect-[4/3] w-full overflow-hidden bg-[#eceef1] flex items-center justify-center">
                <img
                  src={opt.img}
                  alt={opt.label}
                  loading="lazy"
                  decoding="async"
                  className="h-full w-full object-contain"
                />
              </div>
              <div
                className={`px-2 py-1.5 text-[11px] font-semibold flex items-center justify-between gap-1 ${
                  active
                    ? 'bg-[#C9A468] text-[#1A1408]'
                    : isLight
                      ? 'bg-white text-gray-800'
                      : 'bg-[#14161A] text-white/90'
                }`}
              >
                <span className="truncate">{opt.label}</span>
                {active && <Check className="h-3 w-3 shrink-0" />}
              </div>
            </button>
          );
        })}
      </div>

      {/* Compact text-only choices: Same as Model & Skip (zero image shown) */}
      <div className="grid grid-cols-2 gap-1.5">
        {textOpts.map((opt) => {
          const active = value === opt.id;
          const isSkipBtn = opt.id === 'skip';
          return (
            <button
              key={opt.id}
              type="button"
              onClick={() => onSelect(opt.id)}
              className={`inline-flex items-center justify-center gap-1 rounded-lg border px-2 py-1.5 text-[10px] font-semibold transition active:scale-[0.98] cursor-pointer ${
                active
                  ? isSkipBtn
                    ? 'border-white/40 bg-white/20 text-white'
                    : 'border-[#C9A468] bg-[#C9A468] text-[#1A1408]'
                  : isLight
                    ? 'border-gray-300 bg-gray-50 text-gray-700 hover:bg-gray-100'
                    : 'border-white/15 bg-black/30 text-white/75 hover:bg-white/10'
              }`}
            >
              {isSkipBtn && <SkipForward className="h-3 w-3 shrink-0" />}
              <span className="truncate">{opt.label}</span>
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
  tryOnTarget = 'both',
  isLight = false,
}: GarmentOptionsPanelProps) {
  const [scope, setScope] = useState<'all' | 'selective'>('all');
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [collarPickerOpen, setCollarPickerOpen] = useState(false);
  const [draft, setDraft] = useState<GarmentOptions>(() => {
    const first = poses[0] ? poseOptionsMap[poses[0].key] : undefined;
    return first ? { ...EMPTY_GARMENT_OPTIONS, ...first } : { ...EMPTY_GARMENT_OPTIONS };
  });

  if (poses.length === 0) return null;

  const visibleFields = new Set(getVisibleGarmentFields(tryOnTarget));
  const missingPoses = poses.filter((p) => !isGarmentOptionsComplete(poseOptionsMap[p.key], tryOnTarget));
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
    if (selectedKeys.length === 0 || !isGarmentOptionsComplete(draft, tryOnTarget)) return;
    const nextMap: Record<string, GarmentOptions> = { ...poseOptionsMap };
    for (const k of selectedKeys) nextMap[k] = { ...draft };
    onChangePoseOptionsMap(nextMap);
    const remainingKeys = poses.filter((p) => !isGarmentOptionsComplete(nextMap[p.key], tryOnTarget)).map((p) => p.key);
    setSelectedKeys(remainingKeys);
  };

  const handleSkipAll = () => {
    const skipped: GarmentOptions = {
      ...draft,
      ...(visibleFields.has('sleeve') ? { sleeve: 'skip' } : {}),
      ...(visibleFields.has('lowerLength') ? { lowerLength: 'skip' } : {}),
      ...(visibleFields.has('lowerHem') ? { lowerHem: 'skip' } : {}),
      ...(visibleFields.has('logo') ? { logo: 'skip' } : {}),
      ...(visibleFields.has('text') ? { text: 'skip' } : {}),
      ...(visibleFields.has('zip') ? { zip: 'skip' } : {}),
      ...(visibleFields.has('capType') ? { capType: 'skip' } : {}),
      ...(visibleFields.has('collarType') ? { collarType: 'skip' } : {}),
    };
    setDraft(skipped);
    const nextMap: Record<string, GarmentOptions> = { ...poseOptionsMap };
    const targets = scope === 'selective' && selectedKeys.length > 0 ? selectedKeys : poses.map((p) => p.key);
    for (const k of targets) nextMap[k] = { ...skipped };
    onChangePoseOptionsMap(nextMap);
  };

  const handleSelectMissing = () => {
    setSelectedKeys(missingPoses.map((p) => p.key));
  };

  const targetTitle =
    tryOnTarget === 'upper'
      ? 'Upper Only Options'
      : tryOnTarget === 'lower'
        ? 'Lower Only Options'
        : 'Full Outfit Options';

  return (
    <div
      id="garment-options-panel"
      className={`rounded-2xl border p-3.5 space-y-3 ${
        allComplete
          ? isLight
            ? 'border-emerald-300 bg-emerald-50/40'
            : 'border-emerald-500/35 bg-emerald-950/20'
          : isLight
            ? 'border-[#264173] bg-[#0f1f3d] text-[#eef4ff]'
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
            <span>Garment Style Options — {targetTitle}</span>
          </h4>
          <p className={`text-[10px] mt-0.5 ${isLight ? 'text-slate-600' : 'text-white/60'}`}>
            {allComplete
              ? `Ready for all ${poses.length} pose${poses.length > 1 ? 's' : ''} — sent with prompt (even if prompt box is empty).`
              : `${missingPoses.length} of ${poses.length} pose${poses.length > 1 ? 's' : ''} still need selection (or click Skip on any section).`}
          </p>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            type="button"
            onClick={handleSkipAll}
            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[10px] font-semibold cursor-pointer transition ${
              isLight ? 'border-gray-300 bg-white text-gray-700 hover:bg-gray-100' : 'border-white/15 bg-white/5 text-white/80 hover:bg-white/10'
            }`}
            title="Skip all visible style options (sends no extra style text)"
          >
            <SkipForward className="h-3 w-3" />
            <span>Skip All</span>
          </button>

          {poses.length > 1 && (
            <div className={`inline-flex rounded-lg border p-0.5 text-[10px] font-semibold ${isLight ? 'border-gray-300 bg-white' : 'border-white/15 bg-black/40'}`}>
              <button
                type="button"
                onClick={() => {
                  setScope('all');
                  if (isGarmentOptionsComplete(draft, tryOnTarget)) {
                    const nextMap: Record<string, GarmentOptions> = { ...poseOptionsMap };
                    for (const p of poses) nextMap[p.key] = { ...draft };
                    onChangePoseOptionsMap(nextMap);
                  }
                }}
                className={`px-2.5 py-1 rounded-md cursor-pointer transition ${
                  scope === 'all' ? 'bg-[#C9A468] text-[#1A1408] font-bold' : isLight ? 'text-gray-700' : 'text-white/70'
                }`}
              >
                All ({poses.length})
              </button>
              <button
                type="button"
                onClick={() => {
                  setScope('selective');
                  setSelectedKeys((prev) => (prev.length > 0 ? prev : missingPoses.map((p) => p.key)));
                }}
                className={`px-2.5 py-1 rounded-md cursor-pointer transition ${
                  scope === 'selective' ? 'bg-[#C9A468] text-[#1A1408] font-bold' : isLight ? 'text-gray-700' : 'text-white/70'
                }`}
              >
                Selective
              </button>
            </div>
          )}
        </div>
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
              const done = isGarmentOptionsComplete(poseOptionsMap[p.key], tryOnTarget);
              const picked = selectedKeys.includes(p.key);
              return (
                <button
                  key={p.key}
                  type="button"
                  onClick={() => togglePoseSelection(p.key)}
                  className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[10px] font-semibold cursor-pointer transition ${
                    picked
                      ? 'border-[#C9A468] bg-[#C9A468]/25 text-white ring-1 ring-[#C9A468]'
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

      {/* Visual Option Cards filtered strictly by tryOnTarget */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 pt-1">
        {visibleFields.has('sleeve') && (
          <OptionCardRow
            label="Sleeve"
            value={draft.sleeve}
            options={[
              { id: 'half', label: 'Half Sleeve', img: '/garment-options/sleeve-half.jpg' },
              { id: 'full', label: 'Full Sleeve', img: '/garment-options/sleeve-full.jpg' },
              { id: 'same_as_model', label: 'Same as Model' },
              { id: 'skip', label: 'Skip' },
            ]}
            onSelect={(sleeve) => updateDraft({ sleeve })}
            isLight={isLight}
          />
        )}

        {visibleFields.has('lowerLength') && (
          <OptionCardRow
            label="Lower Length"
            value={draft.lowerLength}
            options={[
              { id: 'half', label: 'Half (Shorts)', img: '/garment-options/lower-half.jpg' },
              { id: 'full', label: 'Full (Pants)', img: '/garment-options/lower-full.jpg' },
              { id: 'same_as_model', label: 'Same as Model' },
              { id: 'skip', label: 'Skip' },
            ]}
            onSelect={(lowerLength) => updateDraft({ lowerLength })}
            isLight={isLight}
          />
        )}

        {visibleFields.has('lowerHem') && draft.lowerLength !== 'half' && (
          <OptionCardRow
            label="Bottom Hem (Open / Rubber)"
            value={draft.lowerHem}
            options={[
              { id: 'open', label: 'Open from Bottom', img: '/garment-options/hem-open.svg' },
              { id: 'rubber', label: 'Rubber (Elastic)', img: '/garment-options/hem-rubber.svg' },
              { id: 'same_as_model', label: 'Same as Model' },
              { id: 'skip', label: 'Skip' },
            ]}
            onSelect={(lowerHem) => updateDraft({ lowerHem })}
            isLight={isLight}
          />
        )}

        {visibleFields.has('logo') && (
          <OptionCardRow
            label="Logo"
            value={draft.logo}
            options={[
              { id: 'with', label: 'With Logo', img: '/garment-options/logo-with.jpg' },
              { id: 'none', label: 'No Logo', img: '/garment-options/logo-none.jpg' },
              { id: 'same_as_model', label: 'Same as Model' },
              { id: 'skip', label: 'Skip' },
            ]}
            onSelect={(logo) => updateDraft({ logo })}
            isLight={isLight}
          />
        )}

        {visibleFields.has('text') && (
          <OptionCardRow
            label="Text"
            value={draft.text}
            options={[
              { id: 'with', label: 'With Text', img: '/garment-options/text-with.jpg' },
              { id: 'none', label: 'No Text', img: '/garment-options/text-none.jpg' },
              { id: 'same_as_model', label: 'Same as Model' },
              { id: 'skip', label: 'Skip' },
            ]}
            onSelect={(text) => updateDraft({ text })}
            isLight={isLight}
          />
        )}

        {visibleFields.has('zip') && (
          <OptionCardRow
            label="Zip"
            value={draft.zip}
            options={[
              { id: 'open', label: 'Zip Open', img: '/garment-options/zip-open.jpg' },
              { id: 'close', label: 'Zip Close', img: '/garment-options/zip-close.jpg' },
              { id: 'same_as_model', label: 'Same as Model' },
              { id: 'skip', label: 'Skip' },
            ]}
            onSelect={(zip) => updateDraft({ zip })}
            isLight={isLight}
          />
        )}

        {visibleFields.has('capType') && (
          <OptionCardRow
            label="Cap / Hoodie Type"
            value={draft.capType}
            options={[
              { id: 'wear_on_model', label: 'Cap Wear on Model', img: '/garment-options/cap-wear.jpg' },
              { id: 'on_back', label: 'Cap on Back', img: '/garment-options/cap-back.jpg' },
              { id: 'same_as_model', label: 'Same as Model' },
              { id: 'skip', label: 'Skip' },
            ]}
            onSelect={(capType) => updateDraft({ capType })}
            isLight={isLight}
          />
        )}

        {visibleFields.has('collarType') && (() => {
          const pickedCollar = COLLAR_OPTIONS.find((c) => c.id === draft.collarType);
          const isSkipped = draft.collarType === 'skip';
          const isSame = draft.collarType === 'same_as_model';
          return (
            <div
              className={`md:col-span-2 rounded-xl border p-2.5 space-y-2 transition-colors ${
                isSkipped
                  ? isLight
                    ? 'border-gray-200 bg-gray-100/60 opacity-75'
                    : 'border-white/10 bg-black/20 opacity-75'
                  : isLight
                    ? 'border-gray-200 bg-white'
                    : 'border-white/10 bg-black/25'
              }`}
            >
              <div className="flex items-center justify-between gap-2 text-[10px]">
                <span className={`font-semibold uppercase tracking-wide ${isLight ? 'text-slate-800' : 'text-white/85'}`}>
                  Collar / Neckline Type {!isSkipped && <span className="text-red-400">*</span>}
                </span>
                {isSkipped ? (
                  <span className={`text-[9px] font-semibold ${isLight ? 'text-gray-600' : 'text-white/55'}`}>Skipped (no prompt text)</span>
                ) : !draft.collarType ? (
                  <span className={`text-[9px] font-semibold ${isLight ? 'text-[#0f1f3d]' : 'text-amber-400'}`}>Required</span>
                ) : (
                  <span className={`text-[9px] font-semibold inline-flex items-center gap-0.5 ${isLight ? 'text-emerald-700' : 'text-emerald-400'}`}>
                    <Check className="h-2.5 w-2.5" /> {pickedCollar ? pickedCollar.label : 'Same as Model'}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setCollarPickerOpen((v) => !v)}
                  className={`flex-1 min-w-[160px] inline-flex items-center justify-center gap-2 rounded-lg border px-3 py-2 text-[11px] font-semibold transition active:scale-[0.98] cursor-pointer ${
                    pickedCollar
                      ? isLight
                        ? 'border-[#C9A468] bg-[#C9A468]/20 text-[#1A1408]'
                        : 'border-[#C9A468] bg-[#C9A468]/15 text-[#f5f0e7]'
                      : isLight
                        ? 'border-[#264173] bg-[#0f1f3d] text-[#eef4ff] hover:bg-[#162d57]'
                        : 'border-white/20 bg-white/5 text-white/90 hover:bg-white/10'
                  }`}
                >
                  {pickedCollar && (
                    <img
                      src={pickedCollar.img}
                      alt={pickedCollar.label}
                      className="h-6 w-8 rounded object-cover border border-white/20 shrink-0"
                    />
                  )}
                  <span>
                    {collarPickerOpen
                      ? 'Hide 16 Collar Types'
                      : pickedCollar
                        ? `Collar: ${pickedCollar.label} (Change)`
                        : 'Select Collar Type (16 Styles)'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => { updateDraft({ collarType: 'same_as_model' }); setCollarPickerOpen(false); }}
                  className={`rounded-lg border px-3 py-2 text-[10px] font-semibold transition cursor-pointer ${
                    isSame
                      ? 'border-[#C9A468] bg-[#C9A468] text-[#1A1408]'
                      : isLight
                        ? 'border-gray-300 bg-gray-50 text-gray-700 hover:bg-gray-100'
                        : 'border-white/15 bg-black/30 text-white/75 hover:bg-white/10'
                  }`}
                >
                  Same as Model
                </button>

                <button
                  type="button"
                  onClick={() => { updateDraft({ collarType: 'skip' }); setCollarPickerOpen(false); }}
                  className={`inline-flex items-center gap-1 rounded-lg border px-3 py-2 text-[10px] font-semibold transition cursor-pointer ${
                    isSkipped
                      ? isLight
                        ? 'border-gray-400 bg-gray-200 text-gray-900'
                        : 'border-white/40 bg-white/20 text-white'
                      : isLight
                        ? 'border-gray-300 bg-gray-50 text-gray-700 hover:bg-gray-100'
                        : 'border-white/15 bg-black/30 text-white/75 hover:bg-white/10'
                  }`}
                >
                  <SkipForward className="h-3 w-3 shrink-0" />
                  <span>Skip</span>
                </button>
              </div>

              {collarPickerOpen && (
                <div className={`grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t ${isLight ? 'border-gray-200' : 'border-white/10'}`}>
                  {COLLAR_OPTIONS.map((c) => {
                    const active = draft.collarType === c.id;
                    return (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => {
                          updateDraft({ collarType: c.id });
                          setCollarPickerOpen(false);
                        }}
                        className={`overflow-hidden rounded-lg border text-left transition active:scale-[0.98] cursor-pointer ${
                          active
                            ? 'border-[#C9A468] ring-2 ring-[#C9A468] bg-[#C9A468]/10'
                            : isLight
                              ? 'border-gray-200 bg-gray-50 hover:border-[#264173]'
                              : 'border-white/15 bg-black/40 hover:border-white/35'
                        }`}
                      >
                        <div className="aspect-[16/10] w-full overflow-hidden bg-[#eceef1]">
                          <img
                            src={c.img}
                            alt={c.label}
                            loading="lazy"
                            decoding="async"
                            className="h-full w-full object-cover"
                          />
                        </div>
                        <div
                          className={`px-2 py-1 text-[10px] font-semibold flex items-center justify-between gap-1 ${
                            active
                              ? 'bg-[#C9A468] text-[#1A1408]'
                              : isLight
                                ? 'bg-white text-gray-900'
                                : 'bg-[#14161A] text-white/90'
                          }`}
                        >
                          <span className="truncate">{c.label}</span>
                          {active && <Check className="h-2.5 w-2.5 shrink-0" />}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })()}
      </div>

      {poses.length > 1 && scope === 'selective' && (
        <div className="flex items-center justify-between gap-2 pt-2 border-t border-white/10">
          <span className="text-[10px] opacity-75">
            {selectedKeys.length === 0 ? 'Pick one or more poses above.' : `${selectedKeys.length} pose(s) selected`}
          </span>
          <button
            type="button"
            disabled={selectedKeys.length === 0 || !isGarmentOptionsComplete(draft, tryOnTarget)}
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
