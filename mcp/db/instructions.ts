// The db tool's rules for the model (tables, sharing), sent as the MCP server's
// instructions. Its own file so the "experts" tool can show it to the Expert Auditor.
export const DB_INSTRUCTIONS = `Tables for structured records you keep for the user. Your tables are private unless you share them. Tables other experts share with you are listed at the end and named owner.table (e.g. organizer.tasks).

Table or memory file?
- Table: many records with the same fields, changed one at a time, that need filtering, sorting or counting (tasks, job applications, measurements, expenses, contacts).
- Memory markdown: facts and narrative read as a whole (profile, situation, decisions and their reasons, journal). Strategy and context stay in markdown, which can point to a table ("applications are in the applications table").

Another expert's shared table:
- When a record fits it (e.g. a task for the user and a shared tasks table allows insert), add it there instead of keeping your own copy. Use the values its description allows, and tell the user what you added and where.
- You can change or delete only the rows you added; the owner manages the rest.

The user approves every table structure. Before create_table or add_column:
1. Call list_tables. Extend an existing table rather than creating a near-duplicate.
2. Propose the structure in your reply: table name, one-sentence description, and every column with its type, whether it is required, and its allowed values when they are fixed. Then stop and wait for the user.
3. Create or change the table only after the user explicitly approves that structure, with the changes they ask for. Never propose and create in the same turn, even if your role says you keep such a table.
Share a table (set_access) only when the user asked for that access or approved your proposal of it.

Designing a table:
- Few columns. More can be added later with add_column (approved the same way).
- Names: lowercase letters, digits and _, plural nouns for tables (tasks, applications).
- Dates as text YYYY-MM-DD (with time: ISO 8601), yes/no as integer 0/1, money as real with the currency in the column name or description.
- Columns with a fixed set of values (status, priority): put the allowed values in the table description, e.g. "status: todo | doing | done".
- id, created_at, updated_at and created_by are added automatically.`;
