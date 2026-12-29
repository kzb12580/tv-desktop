import { ImagePlus, RotateCcw, Trash2, X } from 'lucide-react';
import { useRef, useState } from 'react';
import {
  ACCENT_OPTIONS,
  DEFAULT_SKIN,
  SKIN_PRESETS,
  type SkinSettings,
} from '@/lib/skin';

interface SkinDrawerProps {
  open: boolean;
  skin: SkinSettings;
  hasCustomImage: boolean;
  onClose: () => void;
  onUpdate: (patch: Partial<SkinSettings>) => void;
  onUploadImage: (file: File) => Promise<void>;
  onClearCustomImage: () => Promise<void>;
  onReset: () => Promise<void>;
}

export default function SkinDrawer({
  open,
  skin,
  hasCustomImage,
  onClose,
  onUpdate,
  onUploadImage,
  onClearCustomImage,
  onReset,
}: SkinDrawerProps) {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [uploadErr, setUploadErr] = useState('');
  const [uploading, setUploading] = useState(false);

  if (!open) return null;

  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadErr('');
    if (!file.type.startsWith('image/')) {
      setUploadErr('请选择图片文件（JPG / PNG / WebP / GIF）');
      e.target.value = '';
      return;
    }
    if (file.size > 20 * 1024 * 1024) {
      setUploadErr('图片过大，请选择 20MB 以内的图片');
      e.target.value = '';
      return;
    }
    setUploading(true);
    try {
      await onUploadImage(file);
    } catch (err) {
      setUploadErr(`壁纸保存失败：${String(err)}`);
    } finally {
      setUploading(false);
      e.target.value = '';
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/30 backdrop-blur-[2px]" onClick={onClose}>
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[360px] h-full glass-sidebar m-0 rounded-l-2xl rounded-r-none border-r-0 p-4 flex flex-col gap-3.5 overflow-y-auto"
      >
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-white">皮肤与毛玻璃</h2>
            <p className="text-xs text-slate-400 mt-0.5">实时预览，自动保存在本地</p>
          </div>
          <button
            onClick={onClose}
            className="w-8 h-8 rounded-xl glass-control flex items-center justify-center"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Built-in Presets */}
        <section className="space-y-2">
          <div className="text-xs font-medium text-slate-300">内置主题壁纸</div>
          <div className="grid grid-cols-1 gap-1.5">
            {SKIN_PRESETS.map((preset) => {
              const selected = skin.mode === 'preset' && skin.presetId === preset.id;
              return (
                <button
                  key={preset.id}
                  onClick={() => onUpdate({ mode: 'preset', presetId: preset.id })}
                  className={`flex items-center gap-3 p-2 rounded-xl border text-left transition-[background-color,border-color] duration-150 ${
                    selected ? 'glass-control-active' : 'glass-control'
                  }`}
                >
                  <div
                    className="w-16 h-10 rounded-lg overflow-hidden shrink-0 border border-white/15"
                    style={{ background: preset.gradient }}
                  >
                    {preset.image && (
                      <img
                        src={preset.image}
                        alt={preset.label}
                        className="w-full h-full object-cover"
                      />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-semibold text-white truncate">
                      {preset.label}
                    </div>
                    <div className="text-[11px] text-slate-400 truncate mt-0.5">
                      {preset.desc}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        {/* Custom Wallpaper */}
        <section className="space-y-2 pt-2.5 border-t border-white/[0.08]">
          <div className="text-xs font-medium text-slate-300">自定义图片皮肤</div>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            onChange={handleFile}
            className="hidden"
          />
          <div className="flex items-center gap-2">
            <button
              onClick={() => fileRef.current?.click()}
              disabled={uploading}
              className="flex-1 h-9 px-3 rounded-xl accent-btn text-xs flex items-center justify-center gap-1.5 disabled:opacity-50"
            >
              <ImagePlus className="w-4 h-4" />
              {uploading ? '正在保存...' : hasCustomImage ? '更换本地图片' : '选择本地图片'}
            </button>
            {hasCustomImage && (
              <button
                onClick={onClearCustomImage}
                title="清除自定义图片"
                className="h-9 w-9 rounded-xl glass-control flex items-center justify-center hover:text-rose-300"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            )}
          </div>
          {hasCustomImage && (
            <button
              onClick={() => onUpdate({ mode: 'custom' })}
              className={`w-full px-3 py-2 rounded-xl border text-xs text-left truncate ${
                skin.mode === 'custom' ? 'glass-control-active' : 'glass-control'
              }`}
            >
              当前自定义：{skin.customName || '本地壁纸'}
            </button>
          )}
          {uploadErr && <div className="text-[11px] text-rose-300">{uploadErr}</div>}
        </section>

        {/* Accent Color */}
        <section className="space-y-2 pt-2.5 border-t border-white/[0.08]">
          <div className="text-xs font-medium text-slate-300">光效主色调</div>
          <div className="grid grid-cols-2 gap-2">
            {ACCENT_OPTIONS.map((opt) => {
              const selected = skin.accent === opt.id;
              return (
                <button
                  key={opt.id}
                  onClick={() => onUpdate({ accent: opt.id })}
                  className={`h-9 px-3 rounded-xl border flex items-center gap-2 text-xs ${
                    selected ? 'glass-control-active' : 'glass-control'
                  }`}
                >
                  <span
                    className="w-3.5 h-3.5 rounded-full shrink-0 border border-white/25"
                    style={{
                      background: opt.hex,
                      boxShadow: selected ? `0 0 10px ${opt.hex}` : undefined,
                    }}
                  />
                  <span>{opt.label}</span>
                </button>
              );
            })}
          </div>
        </section>

        {/* Glass Physics Sliders */}
        <section className="space-y-2.5 pt-2.5 border-t border-white/[0.08]">
          <div className="text-xs font-medium text-slate-300">毛玻璃与背景参数</div>

          <SliderRow
            label="面板模糊度"
            value={skin.glassBlur}
            min={6}
            max={36}
            step={1}
            display={`${skin.glassBlur}px`}
            onChange={(v) => onUpdate({ glassBlur: v })}
          />
          <SliderRow
            label="面板不透明度"
            value={skin.glassOpacity}
            min={0.24}
            max={0.86}
            step={0.02}
            display={`${Math.round(skin.glassOpacity * 100)}%`}
            onChange={(v) => onUpdate({ glassOpacity: v })}
          />
          <SliderRow
            label="背景暗化遮罩"
            value={skin.bgDim}
            min={0}
            max={0.85}
            step={0.02}
            display={`${Math.round(skin.bgDim * 100)}%`}
            onChange={(v) => onUpdate({ bgDim: v })}
          />
          <SliderRow
            label="背景虚化"
            value={skin.bgBlur}
            min={0}
            max={24}
            step={1}
            display={`${skin.bgBlur}px`}
            onChange={(v) => onUpdate({ bgBlur: v })}
          />
        </section>

        <div className="pt-3 mt-auto border-t border-white/[0.08]">
          <button
            onClick={() => onReset()}
            className="w-full h-9 rounded-xl glass-control text-xs flex items-center justify-center gap-1.5"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            恢复默认皮肤（{SKIN_PRESETS.find((p) => p.id === DEFAULT_SKIN.presetId)?.label}）
          </button>
        </div>
      </div>
    </div>
  );
}

function SliderRow({
  label,
  value,
  min,
  max,
  step,
  display,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  display: string;
  onChange: (val: number) => void;
}) {
  return (
    <label className="block space-y-1.5">
      <div className="flex items-center justify-between text-xs">
        <span className="text-slate-300">{label}</span>
        <span className="text-slate-400 num-tabular">{display}</span>
      </div>
      <input
        type="range"
        className="w-full skin-slider"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </label>
  );
}
