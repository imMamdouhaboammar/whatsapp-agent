-- Written by release v1.7.0: createFableWhatsAppAgent with autoConnect off, then one inbound message. #248 upgrade fixture.
PRAGMA foreign_keys = OFF;
BEGIN;
CREATE TABLE ceo_executive_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        ceo_phone TEXT,
        execution_mode TEXT NOT NULL DEFAULT 'approval' CHECK (execution_mode IN ('approval', 'direct')),
        auto_follow_up_enabled INTEGER NOT NULL DEFAULT 0,
        quiet_start_hour INTEGER NOT NULL DEFAULT 21,
        quiet_end_hour INTEGER NOT NULL DEFAULT 9,
        nudge_intervals_json TEXT NOT NULL DEFAULT '[180,360,60]',
        digest_times_json TEXT NOT NULL DEFAULT '["10:00","18:00"]',
        last_digest_slot TEXT,
        updated_at INTEGER NOT NULL
      ) STRICT;
CREATE TABLE ceo_followup_threads (
        chat_id TEXT PRIMARY KEY,
        employee_name TEXT,
        task_summary TEXT NOT NULL,
        ceo_chat_id TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed')),
        state TEXT NOT NULL DEFAULT 'pending',
        eta_at INTEGER,
        nudge_count INTEGER NOT NULL DEFAULT 0,
        next_nudge_at INTEGER,
        snoozed_until INTEGER,
        blocker_reason TEXT,
        waiting_on_member_id TEXT,
        last_employee_reply_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      ) STRICT;
CREATE TABLE team_roster (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        role TEXT NOT NULL,
        phone TEXT NOT NULL,
        chat_id TEXT NOT NULL UNIQUE,
        aliases_json TEXT NOT NULL DEFAULT '[]',
        work_start_hour INTEGER NOT NULL DEFAULT 9,
        work_end_hour INTEGER NOT NULL DEFAULT 21,
        active INTEGER NOT NULL DEFAULT 1,
        updated_at INTEGER NOT NULL
      ) STRICT;
CREATE TABLE team_conflicts (
        id TEXT PRIMARY KEY,
        thread_chat_id TEXT NOT NULL,
        peer_chat_id TEXT,
        summary TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'auto_resolved', 'escalated_to_ceo', 'resolved')),
        options_json TEXT NOT NULL DEFAULT '[]',
        resolution TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      ) STRICT;
COMMIT;
