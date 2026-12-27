# Mods

Ask an agent to change T3 Code itself, and it writes a mod: a panel, a strip above the message box, a style tweak or a background picture. For example:

- "Add a panel to T3 Code that lists my three open releases and what blocks each."
- "Put a 40 pixel strip above the message box with today's on-call person."
- "Use ~/Pictures/garden.png as T3 Code's background, dim enough to read text."
- "Give my own messages rounder corners in T3 Code."

The agent needs a thread in **Full access** mode. It can look at T3 Code with the mod on before you do, and it checks for unreadable text, covered controls and errors.

## Approve every edit

An agent only proposes. Nothing it writes shows up until you approve it, and that holds for every later edit too: the version you approved stays while a new one waits.

1. Choose **Review** in the thread, or in **Settings → Mods**.
2. Look at the preview and at what changed.
3. Choose **Approve** or **Decline**.

Turning a mod off and deleting it are edits as well when an agent asks for them. When you do either yourself in **Settings → Mods**, it applies at once.

Read what you approve, above all when Review says the mod runs code. An agent with full access runs as you on that machine, so approval guards against surprises, not against an agent that sets out to get around it.

## Pages and code

A **page**, in a panel or strip, is kept apart from T3 Code. It sees the thread's title, project, branch and status, and it can put text in your message box, which it never sends.

A mod can also have **code**, which runs on the machine T3 Code runs on. It is not kept apart: it can read and change your files and use the network, as you can. Ask for it when a mod has to react to what happens:

- "Refuse any command that touches the production database."
- "Add today's date to every message I send."
- "Show a running total in the panel that I can add to."
- "Add a `/standup` command that lists what my threads did today."
- "Give agents a tool that looks up our ticket numbers."
- "Show each test run as a pass or fail bar instead of its command."
- "Suggest our service names when I type a `~`."

Code can change or refuse your messages, and change or refuse the tool calls of Claude, Codex, GitHub Copilot and Pi. Other agents don't let T3 Code check their calls, and neither does Codex before 0.148. T3 Code also can't check subagents that an extension of yours for Pi starts as a program of their own. While a mod wants to check calls, a thread with one of those says so. It can also draw finished tool calls and messages its own way, add to the right-click menu, suggest and change words as you type, show short messages, play sounds, change the instructions T3 Code gives an agent, and make a tool call ask you first in any mode. A row it draws in place of T3 Code's has **Show original**. It can read the conversations on that machine, send a thread a message, stop a turn, change the theme, ask a model, and run an agent in a thread of its own. Messages, models and agents count toward your usage. When it changes or sends something in a thread, the thread says so, and a changed command still asks for your permission wherever the original would have. It can refuse a command such as `/review`, but not change it.

If a mod's code stops, T3 Code restarts it a few times, then **Settings → Mods** says why it isn't running. A mod written to guard something keeps refusing while it is down, so messages or commands may be refused until it is fixed. Turn the mod off to clear that. If T3 Code can't read a mod's files, it refuses in the same way, and the refusal says what to do.

## Where mods show

Mods belong to an environment. Panels and strips show in that environment's threads on every device. Styles, and backgrounds on web and desktop, come from the server that serves the app, as [environment themes](./appearance.md#environment-themes) do.

The phone apps show panels (from the menu in the thread's header), strips, backgrounds, drawn rows, suggestions and short messages. What a mod adds to a thread's header sits above the message box there, and the right-click menu is on web and desktop only. A background shows behind the thread list when the list covers one environment. The phone apps have no styles.

## If a mod gets in the way

Add `?ui-mods=off` to the address to load T3 Code without mods, or run this on the server's machine:

```bash
t3 mods list
t3 mods disable              # Every mod
t3 mods disable garden-plan  # One mod
t3 mods delete garden-plan
```

These work without a running server. `t3 mods enable` turns a mod you approved back on.
