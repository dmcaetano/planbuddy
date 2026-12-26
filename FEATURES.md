# PlanBuddy features

| Feature | How to use it | Availability |
| --- | --- | --- |
| Buddy web search | Ask Buddy in full chat or the dock about current information, or ask it to look something up. Buddy decides whether to search using a public query; it shows “Searching the web…” while searching and HTTPS source links beneath a sourced answer. Sources remain in conversation history. Proposed changes need your confirmation; applied changes show Undo when available. | Requires the server’s OpenRouter configuration and has a limit of 15 searches per user per UTC day. Set `WEB_SEARCH_ENABLED=false` on the server to disable chat web search. Buddy reports when a search is unavailable, blocked, or the quota is reached. |
| Planning and discovery search | Plan generation and discovery can use OpenRouter parallel web search to inform results. | Requires the server’s OpenRouter configuration. |
