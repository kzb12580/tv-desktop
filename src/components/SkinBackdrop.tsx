import { useEffect, useState } from 'react';
import { SKIN_PRESETS, type SkinSettings } from '@/lib/skin';

interface SkinBackdropProps {
  skin: SkinSettings;
  customImageUrl: string | null;
}

export default function SkinBackdrop({ skin, customImageUrl }: SkinBackdropProps) {
  const preset = SKIN_PRESETS.find((p) => p.id === skin.presetId) || SKIN_PRESETS[0];
  const [presetImgFailed, setPresetImgFailed] = useState(false);

  useEffect(() => {
    setPresetImgFailed(false);
  }, [preset.image]);

  const activeImage =
    skin.mode === 'custom' && customImageUrl
      ? customImageUrl
      : !presetImgFailed && preset.image
      ? preset.image
      : null;

  return (
    <div
      aria-hidden="true"
      className="fixed inset-0 z-0 overflow-hidden pointer-events-none select-none"
      style={{ background: preset.gradient }}
    >
      {activeImage && (
        <img
          key={activeImage}
          src={activeImage}
          alt=""
          onError={() => {
            if (skin.mode !== 'custom') setPresetImgFailed(true);
          }}
          className="absolute inset-0 w-full h-full object-cover transition-opacity duration-300"
          style={{
            filter: skin.bgBlur > 0 ? `blur(${skin.bgBlur}px)` : undefined,
            transform: skin.bgBlur > 0 ? 'scale(1.06)' : undefined,
          }}
        />
      )}

      {/* Subtle atmospheric geometric grid for non-custom preset */}
      {skin.mode === 'preset' && (
        <div className="absolute inset-0 sci-fi-grid opacity-70" />
      )}

      {/* Adaptive dark scrim so frosted panels stay legible on any wallpaper */}
      <div
        className="absolute inset-0 transition-opacity duration-200"
        style={{
          background:
            'radial-gradient(circle at 50% 0%, rgba(5, 9, 18, 0.35), rgba(4, 7, 14, 0.92))',
          opacity: skin.bgDim,
        }}
      />
    </div>
  );
}
