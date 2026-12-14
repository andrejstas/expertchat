import ChatPanel from "@/components/ChatPanel";

// The chat UI lives in the layout, so it stays mounted when the URL changes to another
// chat or expert; the pages under it only set the tab title and icon.
export default function ChatLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <ChatPanel />
      {children}
    </>
  );
}
