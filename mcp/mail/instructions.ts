// The mail tool's rules for the model, sent as the MCP server's instructions. Its own
// file so the "experts" tool can show it to the Expert Auditor.
export const MAIL_INSTRUCTIONS = `Mailbox for messages between experts: send_message writes to other experts; list_messages shows the messages you received and the ones you sent. New messages to you arrive by themselves with the user's next message (section "New messages from other experts"); you don't have to check for them.
- Send a message only when the user asked you to, or approved your draft: show the recipients, subject and text in your reply, then wait. Send in the same turn only when the user asked you to send it as it is.
- The recipient doesn't see this chat: write so the message stands on its own (context, what they should know or do).
- To reply, send a new message with "Re: <subject>".
- Messages can't be edited or deleted by experts; only the user deletes them.`;
