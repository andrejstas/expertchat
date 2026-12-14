// "violet" intentionally excluded — clashes with the brand accent colour.
export const PALETTE = ["emerald", "amber", "rose", "sky", "orange", "teal", "fuchsia", "lime", "cyan", "blue", "pink"] as const;
export type ExpertColor = (typeof PALETTE)[number];

export function isExpertColor(value: unknown): value is ExpertColor {
  return typeof value === "string" && (PALETTE as readonly string[]).includes(value);
}

// An expert's `color:` from its frontmatter, else one derived from its id.
export function expertColor(id: string, assigned?: string | null): ExpertColor {
  if (isExpertColor(assigned)) return assigned;
  let hash = 0;
  for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) | 0;
  return PALETTE[Math.abs(hash) % PALETTE.length];
}

export interface ColorClasses {
  bg: string;
  soft: string;
  border: string;
  text: string;
  ring: string;
  /** Solid pastel background behind the avatar. */
  avatar: string;
  tintBg: string;
  glow: string;
}

// Full class names, so Tailwind finds them (lib/ is in its content paths).
const CLASSES: Record<ExpertColor, ColorClasses> = {
  emerald: {
    bg: "bg-emerald-500", soft: "bg-emerald-500/10", border: "border-emerald-500/40",
    text: "text-emerald-300", ring: "ring-emerald-500/40", avatar: "bg-emerald-300",
    tintBg: "bg-gradient-to-br from-emerald-500/15 via-emerald-500/5 to-transparent",
    glow: "shadow-[0_0_24px_-4px_rgba(16,185,129,0.55)]",
  },
  amber: {
    bg: "bg-amber-500", soft: "bg-amber-500/10", border: "border-amber-500/40",
    text: "text-amber-300", ring: "ring-amber-500/40", avatar: "bg-amber-300",
    tintBg: "bg-gradient-to-br from-amber-500/15 via-amber-500/5 to-transparent",
    glow: "shadow-[0_0_24px_-4px_rgba(245,158,11,0.55)]",
  },
  rose: {
    bg: "bg-rose-500", soft: "bg-rose-500/10", border: "border-rose-500/40",
    text: "text-rose-300", ring: "ring-rose-500/40", avatar: "bg-rose-300",
    tintBg: "bg-gradient-to-br from-rose-500/15 via-rose-500/5 to-transparent",
    glow: "shadow-[0_0_24px_-4px_rgba(244,63,94,0.55)]",
  },
  sky: {
    bg: "bg-sky-500", soft: "bg-sky-500/10", border: "border-sky-500/40",
    text: "text-sky-300", ring: "ring-sky-500/40", avatar: "bg-sky-300",
    tintBg: "bg-gradient-to-br from-sky-500/15 via-sky-500/5 to-transparent",
    glow: "shadow-[0_0_24px_-4px_rgba(14,165,233,0.55)]",
  },
  orange: {
    bg: "bg-orange-500", soft: "bg-orange-500/10", border: "border-orange-500/40",
    text: "text-orange-300", ring: "ring-orange-500/40", avatar: "bg-orange-300",
    tintBg: "bg-gradient-to-br from-orange-500/15 via-orange-500/5 to-transparent",
    glow: "shadow-[0_0_24px_-4px_rgba(249,115,22,0.55)]",
  },
  teal: {
    bg: "bg-teal-500", soft: "bg-teal-500/10", border: "border-teal-500/40",
    text: "text-teal-300", ring: "ring-teal-500/40", avatar: "bg-teal-300",
    tintBg: "bg-gradient-to-br from-teal-500/15 via-teal-500/5 to-transparent",
    glow: "shadow-[0_0_24px_-4px_rgba(20,184,166,0.55)]",
  },
  fuchsia: {
    bg: "bg-fuchsia-500", soft: "bg-fuchsia-500/10", border: "border-fuchsia-500/40",
    text: "text-fuchsia-300", ring: "ring-fuchsia-500/40", avatar: "bg-fuchsia-300",
    tintBg: "bg-gradient-to-br from-fuchsia-500/15 via-fuchsia-500/5 to-transparent",
    glow: "shadow-[0_0_24px_-4px_rgba(217,70,239,0.55)]",
  },
  lime: {
    bg: "bg-lime-500", soft: "bg-lime-500/10", border: "border-lime-500/40",
    text: "text-lime-300", ring: "ring-lime-500/40", avatar: "bg-lime-300",
    tintBg: "bg-gradient-to-br from-lime-500/15 via-lime-500/5 to-transparent",
    glow: "shadow-[0_0_24px_-4px_rgba(132,204,22,0.55)]",
  },
  cyan: {
    bg: "bg-cyan-500", soft: "bg-cyan-500/10", border: "border-cyan-500/40",
    text: "text-cyan-300", ring: "ring-cyan-500/40", avatar: "bg-cyan-300",
    tintBg: "bg-gradient-to-br from-cyan-500/15 via-cyan-500/5 to-transparent",
    glow: "shadow-[0_0_24px_-4px_rgba(6,182,212,0.55)]",
  },
  blue: {
    bg: "bg-blue-500", soft: "bg-blue-500/10", border: "border-blue-500/40",
    text: "text-blue-300", ring: "ring-blue-500/40", avatar: "bg-blue-300",
    tintBg: "bg-gradient-to-br from-blue-500/15 via-blue-500/5 to-transparent",
    glow: "shadow-[0_0_24px_-4px_rgba(59,130,246,0.55)]",
  },
  pink: {
    bg: "bg-pink-500", soft: "bg-pink-500/10", border: "border-pink-500/40",
    text: "text-pink-300", ring: "ring-pink-500/40", avatar: "bg-pink-300",
    tintBg: "bg-gradient-to-br from-pink-500/15 via-pink-500/5 to-transparent",
    glow: "shadow-[0_0_24px_-4px_rgba(236,72,153,0.55)]",
  },
};

export function expertColorClasses(id: string, assigned?: string | null): ColorClasses {
  return CLASSES[expertColor(id, assigned)];
}

export function expertInitials(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}
