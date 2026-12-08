import { PlateElement, type PlateElementProps } from "platejs/react";

// Sizes are in em so they follow the page's container-unit font size (screen = print).
const STYLE = {
  h1: { as: "h1", className: "mb-1 text-[1.6em] font-bold leading-tight", color: "var(--doc-accent, inherit)" },
  h2: { as: "h2", className: "mb-1 text-[1.3em] font-bold leading-tight", color: undefined },
  h3: { as: "h3", className: "mb-1 text-[1.1em] font-bold leading-tight", color: undefined },
} as const;

export const headingElement = (level: keyof typeof STYLE) =>
  function HeadingElement(props: PlateElementProps) {
    const s = STYLE[level];
    return <PlateElement {...props} as={s.as} className={s.className} style={{ color: s.color }} />;
  };
