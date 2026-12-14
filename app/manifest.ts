import type { MetadataRoute } from "next";

// scope "/" keeps every chat URL inside the home-screen app. Without a manifest, iOS takes the
// scope from the page it was added from (e.g. /c/organizer/), and opening another expert then
// shows in a browser sheet with a close button.
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Expert Chat",
    short_name: "Expert Chat",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#0d0918",
    theme_color: "#0d0918",
    icons: [{ src: "/icon.svg", type: "image/svg+xml", sizes: "any" }],
  };
}
