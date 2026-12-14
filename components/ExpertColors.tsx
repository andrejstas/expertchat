"use client";

import { createContext, useContext } from "react";
import { expertColorClasses, type ColorClasses } from "@/lib/expertColor";

// Each expert's `color:` from its frontmatter, by id; provided by ChatPanel once experts load.
const AssignedColors = createContext<Record<string, string | null>>({});

export const ExpertColorsProvider = AssignedColors.Provider;

export function useExpertColors(): (id: string) => ColorClasses {
  const assigned = useContext(AssignedColors);
  return (id) => expertColorClasses(id, assigned[id]);
}
