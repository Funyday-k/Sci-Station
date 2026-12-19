export const DEFAULT_PROJECT_COLOR = "#4F7CAC";

export const PROJECT_COLOR_PRESETS = [
  { hex: "#4F46E5", zh: "靛蓝", en: "Indigo" },
  { hex: "#0D9488", zh: "青绿", en: "Teal" },
  { hex: "#D97706", zh: "琥珀", en: "Amber" },
  { hex: "#2563EB", zh: "蓝色", en: "Blue" },
  { hex: "#E11D48", zh: "玫红", en: "Rose" },
  { hex: "#7C3AED", zh: "紫色", en: "Violet" },
] as const;

export const PROJECT_BADGE_SHAPES = {
  rounded: {
    zh: "圆角方形",
    en: "Rounded square",
    path: "M8 2h8a6 6 0 0 1 6 6v8a6 6 0 0 1-6 6H8a6 6 0 0 1-6-6V8a6 6 0 0 1 6-6z",
  },
  circle: {
    zh: "圆形",
    en: "Circle",
    path: "M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20z",
  },
  hex: {
    zh: "六边形",
    en: "Hexagon",
    path: "M12 2l9 5v10l-9 5-9-5V7z",
  },
  shield: {
    zh: "盾牌",
    en: "Shield",
    path: "M12 2L4 5.5v6.2c0 5.1 3.4 9.6 8 10.8 4.6-1.2 8-5.7 8-10.8V5.5L12 2z",
  },
  cat: {
    zh: "猫耳",
    en: "Cat",
    path: "M4 9l2-5.5 4.2 3.2h3.6L18 3.5 20 9v6.5A6.5 6.5 0 0 1 13.5 22h-3A6.5 6.5 0 0 1 4 15.5V9z",
  },
  cloud: {
    zh: "云朵",
    en: "Cloud",
    path: "M7.5 19h9.5a4.2 4.2 0 0 0 .5-8.35A5.5 5.5 0 0 0 6.8 9.4 4.3 4.3 0 0 0 7.5 19z",
  },
} as const;

export type ProjectBadgeShape = keyof typeof PROJECT_BADGE_SHAPES;

export function normalizeProjectColor(value?: string): string {
  return /^#[0-9a-f]{6}$/i.test(value || "") ? (value as string).toUpperCase() : DEFAULT_PROJECT_COLOR;
}

export function normalizeProjectBadgeLabel(value?: string): string {
  return Array.from((value || "").trim())[0] || "";
}

export function textColorForHex(hex: string): string {
  const lum = [0.2126, 0.7152, 0.0722].reduce((sum, weight, idx) => {
    const channel = parseInt(hex.slice(1 + 2 * idx, 3 + 2 * idx), 16) / 255;
    return sum + weight * (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
  }, 0);
  return lum > Math.sqrt(0.0525) - 0.05 ? "#111111" : "#FFFFFF";
}

export function ProjectBadge({
  colorHex,
  badgeShape = "rounded",
  badgeLabel,
  size = 18,
}: {
  colorHex?: string;
  badgeShape?: string;
  badgeLabel?: string;
  size?: number;
}) {
  const color = normalizeProjectColor(colorHex);
  const shapeKey: ProjectBadgeShape =
    badgeShape && Object.prototype.hasOwnProperty.call(PROJECT_BADGE_SHAPES, badgeShape)
      ? (badgeShape as ProjectBadgeShape)
      : "rounded";
  const glyph = normalizeProjectBadgeLabel(badgeLabel);

  return (
    <span
      aria-hidden="true"
      className="relative inline-grid shrink-0 place-items-center"
      style={{ width: size, height: size }}
    >
      <svg viewBox="0 0 24 24" width={size} height={size} className="block">
        <path d={PROJECT_BADGE_SHAPES[shapeKey].path} fill={color} />
      </svg>
      {glyph && (
        <span
          className="pointer-events-none absolute inset-0 grid place-items-center font-semibold leading-none"
          style={{
            color: textColorForHex(color),
            fontSize: Math.max(9, Math.round(size * 0.5)),
          }}
        >
          {glyph}
        </span>
      )}
    </span>
  );
}
