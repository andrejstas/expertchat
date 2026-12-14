import { NextResponse, type NextRequest } from "next/server";

// The app has no login, so it only answers requests that come from itself.
//
// Host: a page whose domain is re-pointed at 127.0.0.1 (DNS rebinding) would otherwise be
// same-origin with the app and could read chats and memory. Only local names, Tailscale
// (*.ts.net, for `tailscale serve`) and EXPERT_CHAT_ALLOWED_HOSTS are accepted.
//
// Cross-site writes: a form or a text/plain fetch from any open web page reaches localhost
// without a CORS preflight, and /api/chat runs an expert with file and web tools. Writes are
// accepted only when the browser says they come from the app itself (Sec-Fetch-Site), or,
// for browsers without it, when Origin matches. Requests without either (curl, scripts on
// this machine) pass: whoever runs those already has the files.

const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]"];
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function hostName(host: string): string {
  return host.toLowerCase().replace(/:\d+$/, "");
}

function hostAllowed(host: string | null): boolean {
  if (!host) return false;
  const name = hostName(host);
  const extra = (process.env.EXPERT_CHAT_ALLOWED_HOSTS ?? "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  return LOCAL_HOSTS.includes(name) || name.endsWith(".ts.net") || extra.includes(name);
}

function fromApp(req: NextRequest): boolean {
  const site = req.headers.get("sec-fetch-site");
  if (site) return site === "same-origin" || site === "none";
  const origin = req.headers.get("origin");
  if (!origin) return true;
  let originHost: string;
  try {
    originHost = new URL(origin).host.toLowerCase();
  } catch {
    return false;
  }
  const hosts = [req.headers.get("host"), req.headers.get("x-forwarded-host")]
    .filter((h): h is string => !!h)
    .map((h) => h.toLowerCase());
  return hosts.includes(originHost);
}

export function middleware(req: NextRequest) {
  if (!hostAllowed(req.headers.get("host"))) {
    return new NextResponse("Host not allowed. Add it to EXPERT_CHAT_ALLOWED_HOSTS.", { status: 403 });
  }
  if (!SAFE_METHODS.has(req.method) && !fromApp(req)) {
    return new NextResponse("Cross-site request refused.", { status: 403 });
  }
  return NextResponse.next();
}

export const config = {
  runtime: "nodejs",
  matcher: "/:path*",
};
