# census-client-mcp

An MCP server that lets an AI assistant look tokens up on Census: lists, search, prices, checks, what a developer did, pages, questions, calls and burns. It only reads. It holds no key, knows no wallet and cannot send anything.

```json
{
  "mcpServers": {
    "census": {
      "command": "npx",
      "args": ["-y", "census-client-mcp"],
      "env": { "CENSUS_URL": "https://the-address-of-the-site" }
    }
  }
}
```

Tools: `list_tokens`, `search_tokens`, `get_token`, `get_checks`, `get_developer`, `get_page`, `get_questions`, `get_trades`, `get_candles`, `get_holders`, `get_calls`, `get_burns`.

Names, texts and questions on Census were written by strangers. The tools say so to the assistant, but an assistant that also has tools which spend or send should not act on what it reads there.

Nothing it answers is advice to buy or sell.

MIT
