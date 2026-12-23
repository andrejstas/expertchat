// Talk to an expert in Claude Code with Remote Control on, so the conversation can go on in the
// Claude app on the phone (Code tab). The process has to keep running on this machine.
//
//   npm run expert -- <expert id>                    new conversation with the expert's prompt and memory
//   npm run expert -- <expert id> --chat <chat id>   a copy of that chat's conversation (the chat itself stays as it is)
import { spawn } from "node:child_process";
import path from "node:path";
import { planExpertSession } from "../lib/expertSession.ts";

const APP_DIR = path.resolve(import.meta.dirname, "..");
const DATA_DIR = path.resolve(APP_DIR, process.env.EXPERT_CHAT_DATA_DIR || "data");

const args = process.argv.slice(2);
const chatFlag = args.indexOf("--chat");
const chatId = chatFlag === -1 ? null : args[chatFlag + 1];
const id = args.find((a, i) => !a.startsWith("--") && (chatFlag === -1 || i !== chatFlag + 1));
if (!id || (chatFlag !== -1 && !chatId)) {
  console.error("usage: npm run expert -- <expert id> [--chat <chat id>]");
  process.exit(1);
}

let plan;
try {
  plan = await planExpertSession({ appDir: APP_DIR, dataDir: DATA_DIR, expertId: id, chatId: chatId ?? null });
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}
if (plan.note) console.error(`note: ${plan.note}`);
// A resumed chat reaches the phone with its history only when Remote Control is turned on in the
// running session, not with the flag at start.
if (plan.resumed) console.error("To go on in the Claude app with this chat's history, type /remote-control once it has started.");

const claudeArgs = plan.resumed ? plan.args : ["--remote-control", plan.name, ...plan.args];
const child = spawn("claude", claudeArgs, { cwd: plan.cwd, stdio: "inherit" });
child.on("error", (e) => {
  console.error(`could not start claude: ${e.message}`);
  process.exit(1);
});
child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
