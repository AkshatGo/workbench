/** Line icons, 1.5px stroke, drawn on a 20px grid. */
type P = { size?: number };
const S = ({ size = 20, children }: P & { children: React.ReactNode }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="square" aria-hidden="true">
    {children}
  </svg>
);
export const IconMap = (p: P) => (
  <S {...p}>
    <rect x="2.5" y="3.5" width="5" height="4" />
    <rect x="12.5" y="3.5" width="5" height="4" />
    <rect x="12.5" y="12.5" width="5" height="4" />
    <path d="M7.5 5.5h5M10 5.5v9h2.5" />
  </S>
);
export const IconSteps = (p: P) => (
  <S {...p}>
    <rect x="3.5" y="3.5" width="13" height="4" />
    <rect x="3.5" y="10.5" width="13" height="6" />
  </S>
);
export const IconTimeline = (p: P) => (
  <S {...p}>
    <path d="M5 3v14" />
    <circle cx="5" cy="6" r="1.6" />
    <circle cx="5" cy="14" r="1.6" />
    <path d="M9 6h8M9 14h8" />
  </S>
);
export const IconSettings = (p: P) => (
  <S {...p}>
    <circle cx="10" cy="10" r="2.5" />
    <path d="M10 2.5v2.5M10 15v2.5M2.5 10H5M15 10h2.5M4.7 4.7l1.8 1.8M13.5 13.5l1.8 1.8M4.7 15.3l1.8-1.8M13.5 6.5l1.8-1.8" />
  </S>
);
export const IconSun = (p: P) => (
  <S {...p}>
    <circle cx="10" cy="10" r="3.5" />
    <path d="M10 2v2M10 16v2M2 10h2M16 10h2" />
  </S>
);
export const IconMoon = (p: P) => (
  <S {...p}>
    <path d="M15.5 12.5A6.5 6.5 0 0 1 7.5 4.5a6.5 6.5 0 1 0 8 8z" />
  </S>
);
export const IconClose = (p: P) => (
  <S {...p}>
    <path d="M5 5l10 10M15 5L5 15" />
  </S>
);
export const IconFolder = (p: P) => (
  <S {...p}>
    <path d="M2.5 5.5h5l1.5 2h8.5v8h-15z" />
  </S>
);
export const IconClean = (p: P) => (
  <S {...p}>
    <path d="M15.5 2.5l-5 7" />
    <path d="M7.5 8.5l5 3.5-2 5.5h-7z" />
    <path d="M6 17.5l1.5-3M9 17.5l1-2.5" />
  </S>
);
export const IconShip = (p: P) => (
  <S {...p}>
    <path d="M10 13.5V3M6 7l4-4 4 4" />
    <path d="M3 13.5v3.5h14v-3.5" />
  </S>
);
/** Idea Room: a compass over a sheet. */
export const IconIdea = (p: P) => (
  <S {...p}>
    <circle cx="10" cy="4.5" r="1.5" />
    <path d="M9.2 6L5 17M10.8 6L15 17M6.5 13h7" />
  </S>
);
/** Recap: a loop closing back on itself. */
export const IconRecap = (p: P) => (
  <S {...p}>
    <path d="M16 10a6 6 0 1 1-2-4.5" />
    <path d="M14.5 2.5v3.5H11" />
    <path d="M7.5 10l2 2 3.5-4" />
  </S>
);
/** The Workbench mark: a set square over a rule. */
export const Mark = ({ size = 28 }: P) => (
  <svg width={size} height={size} viewBox="0 0 28 28" fill="none" stroke="currentColor" strokeWidth={1.5} aria-label="Workbench">
    <path d="M5 23V5l18 18z" />
    <path d="M9.5 18.5v-5l5 5z" />
    <path d="M3 25.5h22" />
  </svg>
);
