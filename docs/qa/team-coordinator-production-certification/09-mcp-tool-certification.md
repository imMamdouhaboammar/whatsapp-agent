# MCP tool certification (initial source inventory)

Status: Partially Verified. Existing MCP server and full-control test files were rerun with coordinator suite, not every registered tool invoked in normal production runtime. Source inspection of src/mcp/server.ts, tool-registry.ts, tools/team-and-tasks.ts and tools/workspace-and-ops.ts identifies these candidate tools for deeper review:

- whatsapp_memory_smart_search, whatsapp_memory_consolidate
- whatsapp_task_switch, whatsapp_chat_initiate, whatsapp_team_consensus
- whatsapp_get_ceo_settings, whatsapp_update_ceo_settings
- Related operational tools: whatsapp_get_workspace_stats, whatsapp_clean_workspace, whatsapp_reset_workspace, whatsapp_list_external_mcp, whatsapp_call_external_mcp_tool.

These are static source names, not a verified live tool inventory. Complete actual tools/list and every relevant isolated tool invocation with schema, permission, domain service, effects, idempotency, error contract and coverage. Destructive and outbound tools must never be invoked against the live workspace. No tool-level certification claimed.
