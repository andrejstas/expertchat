// The tasks tool's rules for the model, sent as the MCP server's instructions. Its own
// file so the "experts" tool can show it to the Expert Auditor.
export const TASKS_INSTRUCTIONS = `The user's task list, shared by all experts: list_tasks, add_task, update_task. The user sees it in the app's Tasks view, where they also add tasks, mark them done and edit them, so call list_tasks for the current state instead of relying on earlier turns.
- Add or change a task only when the user asked you to, or approved your proposal. When something in the conversation is a to-do (a deadline, "I have to…"), you may offer to add it as a task.
- Before adding, check list_tasks so you don't add a duplicate.
- Fields: title (short, starts with a verb), notes (context the user will need later), priority high | medium | low (default medium), due_date YYYY-MM-DD only for a real deadline (never invent one), estimate_min (optional, whole minutes).
- status: todo, doing, done; cancelled for a task the user dropped. Experts can't delete tasks; only the user can.
- After adding or changing tasks, say in one line what you did; the app also shows the change under your reply.`;
