export type SkinMode = 'preset' | 'custom';
export type SkinPresetId = 'obsidian' | 'glacial' | 'titanium';
export type AccentId = 'cyan' | 'teal' | 'indigo' | 'silver';

export interface SkinSettings {
  mode: SkinMode;
  presetId: SkinPresetId;
  accent: AccentId;
  bgBlur: number;
  bgDim: number;
  glassOpacity: number;
  glassBlur: number;
  customName: string;
}

export const DEFAULT_SKIN: SkinSettings = {
  mode: 'preset',
  presetId: 'obsidian',
  accent: 'cyan',
  bgBlur: 0,
  bgDim: 0.24,
  glassOpacity: 0.54,
  glassBlur: 22,
  customName: '',
};

export interface SkinPresetMeta {
  id: SkinPresetId;
  label: string;
  desc: string;
  image?: string;
  gradient: string;
}

export const SKIN_PRESETS: SkinPresetMeta[] = [
  {
    id: 'obsidian',
    label: '星轨曜黑',
    desc: '深空弧光，高对比度毛玻璃',
    image: '/wallpapers/obsidian-horizon.webp',
    gradient:
      'radial-gradient(ellipse at 18% 12%, rgba(56, 189, 248, 0.22), transparent 46%), radial-gradient(ellipse at 85% 88%, rgba(99, 102, 241, 0.18), transparent 48%), linear-gradient(150deg, #060911 0%, #0a101d 52%, #05080f 100%)',
  },
  {
    id: 'glacial',
    label: '极光冰棱',
    desc: '冷冽青蓝，通透折射光影',
    image: '/wallpapers/glacial-prism.webp',
    gradient:
      'radial-gradient(ellipse at 20% 25%, rgba(45, 212, 191, 0.2), transparent 45%), radial-gradient(ellipse at 82% 20%, rgba(56, 189, 248, 0.22), transparent 50%), linear-gradient(160deg, #050d14 0%, #091824 55%, #050c12 100%)',
  },
  {
    id: 'titanium',
    label: '钛灰静雾',
    desc: '无图片极简石墨与银雾光泽',
    gradient:
      'radial-gradient(circle at 22% 18%, rgba(226, 232, 240, 0.11), transparent 44%), radial-gradient(circle at 78% 82%, rgba(148, 163, 184, 0.12), transparent 46%), linear-gradient(145deg, #0b0d12 0%, #12161f 52%, #0a0c10 100%)',
  },
];

export const ACCENT_OPTIONS: Array<{
  id: AccentId;
  label: string;
  hex: string;
  rgb: string;
  ink: string;
}> = [
  { id: 'cyan', label: '冰川蓝', hex: '#38bdf8', rgb: '56, 189, 248', ink: '#04131c' },
  { id: 'teal', label: '量子青', hex: '#2dd4bf', rgb: '45, 212, 191', ink: '#041816' },
  { id: 'indigo', label: '星云靛', hex: '#818cf8', rgb: '129, 140, 248', ink: '#0b0e24' },
  { id: 'silver', label: '钛白银', hex: '#e2e8f0', rgb: '226, 232, 240', ink: '#0b0f17' },
];

const STORAGE_KEY = 'vpsmootv_skin_v1';
const DB_NAME = 'vpsmootv_skin_db';
const STORE_NAME = 'wallpapers';
const CUSTOM_KEY = 'custom_bg';

export function loadSkinSettings(): SkinSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_SKIN;
    const parsed = JSON.parse(raw) as Partial<SkinSettings>;
    return {
      mode: parsed.mode === 'custom' ? 'custom' : 'preset',
      presetId:
        parsed.presetId === 'glacial' || parsed.presetId === 'titanium'
          ? parsed.presetId
          : 'obsidian',
      accent:
        parsed.accent === 'teal' || parsed.accent === 'indigo' || parsed.accent === 'silver'
          ? parsed.accent
          : 'cyan',
      bgBlur: clampNum(parsed.bgBlur, 0, 24, DEFAULT_SKIN.bgBlur),
      bgDim: clampNum(parsed.bgDim, 0, 0.85, DEFAULT_SKIN.bgDim),
      glassOpacity: clampNum(parsed.glassOpacity, 0.24, 0.86, DEFAULT_SKIN.glassOpacity),
      glassBlur: clampNum(parsed.glassBlur, 6, 36, DEFAULT_SKIN.glassBlur),
      customName: typeof parsed.customName === 'string' ? parsed.customName : '',
    };
  } catch {
    return DEFAULT_SKIN;
  }
}

export function saveSkinSettings(next: SkinSettings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore quota errors
  }
}

export function applySkinTokens(skin: SkinSettings): void {
  const accent = ACCENT_OPTIONS.find((a) => a.id === skin.accent) || ACCENT_OPTIONS[0];
  const root = document.documentElement;
  root.style.setProperty('--accent', accent.hex);
  root.style.setProperty('--accent-rgb', accent.rgb);
  root.style.setProperty('--accent-ink', accent.ink);
  root.style.setProperty('--glass-alpha', skin.glassOpacity.toFixed(2));
  root.style.setProperty('--glass-alpha-strong', Math.min(0.92, skin.glassOpacity + 0.16).toFixed(2));
  root.style.setProperty('--glass-blur', `${skin.glassBlur}px`);
  root.style.setProperty('--bg-blur', `${skin.bgBlur}px`);
  root.style.setProperty('--bg-dim', skin.bgDim.toFixed(2));
}

function clampNum(v: unknown, min: number, max: number, fallback: number): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function openSkinDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveCustomWallpaperBlob(blob: Blob): Promise<void> {
  const db = await openSkinDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(blob, CUSTOM_KEY);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

export async function loadCustomWallpaperBlob(): Promise<Blob | null> {
  try {
    const db = await openSkinDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(CUSTOM_KEY);
      req.onsuccess = () => {
        db.close();
        resolve(req.result instanceof Blob ? req.result : null);
      };
      req.onerror = () => {
        db.close();
        resolve(null);
      };
    });
  } catch {
    return null;
  }
}

export async function clearCustomWallpaperBlob(): Promise<void> {
  try {
    const db = await openSkinDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(CUSTOM_KEY);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    });
  } catch {
    // ignore
  }
}
