"use client";

import { ExpertAvatar } from "./ExpertAvatar";

interface HomeExpert {
  id: string;
  name: string;
  description: string;
}

// /home: every expert as a card, opened from the logo in the sidebar.
export default function HomeView({
  experts,
  onOpen,
  menu,
}: {
  experts: HomeExpert[];
  onOpen: (expertId: string) => void;
  menu?: React.ReactNode;
}) {
  return (
    <main className="flex-1 flex flex-col min-w-0 chat-surface">
      <header className="border-b border-blend px-3 md:px-6 h-14 md:h-16 flex items-center gap-2.5 md:gap-3">
        {menu}
        <div className="min-w-0 flex-1">
          <div className="text-[15px] font-semibold text-ink-100 leading-tight">Experts</div>
          <div className="text-[11.5px] text-ink-500">{experts.length}</div>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto px-3 md:px-6 py-4 md:py-6">
        <div className="max-w-5xl mx-auto grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
          {experts.map((e) => (
            <button
              key={e.id}
              onClick={() => onOpen(e.id)}
              className="text-left rounded-xl border border-ink-800 bg-ink-925 hover:bg-ink-900 hover:border-ink-700 p-4 flex gap-3.5 transition"
            >
              <ExpertAvatar
                id={e.id}
                name={e.name}
                className="shrink-0 w-12 h-12 rounded-lg shadow-elev-1"
                textSizeClass="text-[13px]"
              />
              <div className="min-w-0">
                <div className="text-[14.5px] font-medium text-ink-100 leading-snug">{e.name}</div>
                <div className="mt-1 text-[12.5px] text-ink-400 leading-relaxed">{e.description}</div>
              </div>
            </button>
          ))}
        </div>
      </div>
    </main>
  );
}
