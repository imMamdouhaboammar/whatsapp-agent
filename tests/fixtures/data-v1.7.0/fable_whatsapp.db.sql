-- Written by release v1.7.0: createFableWhatsAppAgent with autoConnect off, then one inbound message. #248 upgrade fixture.
PRAGMA foreign_keys = OFF;
BEGIN;
CREATE TABLE chats (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        phone_number TEXT,
        unread_count INTEGER DEFAULT 0,
        last_message TEXT,
        last_timestamp INTEGER,
        is_group INTEGER DEFAULT 0,
        agent_mode TEXT DEFAULT 'autopilot',
        avatar_url TEXT
      );
CREATE TABLE messages (
        id TEXT PRIMARY KEY,
        chat_id TEXT NOT NULL,
        sender TEXT NOT NULL,
        sender_name TEXT,
        text TEXT NOT NULL,
        timestamp INTEGER NOT NULL,
        is_from_me INTEGER NOT NULL,
        type TEXT DEFAULT 'text',
        reply_to_id TEXT,
        quoted_json TEXT,
        reactions_json TEXT,
        transcription TEXT,
        status TEXT DEFAULT 'sent'
      );
CREATE TABLE contact_dossiers (
        chat_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        phone TEXT,
        stage TEXT DEFAULT 'lead',
        facts_json TEXT DEFAULT '[]',
        commitments_json TEXT DEFAULT '[]',
        preferred_tone TEXT,
        notes TEXT,
        updated_at INTEGER NOT NULL
      );
CREATE TABLE drafts (
        id TEXT PRIMARY KEY,
        chat_id TEXT NOT NULL,
        incoming_message_id TEXT NOT NULL,
        incoming_text TEXT NOT NULL,
        proposed_reply TEXT NOT NULL,
        reasoning TEXT NOT NULL,
        confidence REAL NOT NULL,
        status TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        tool_call TEXT
      );
CREATE TABLE contact_memories (
        id TEXT PRIMARY KEY,
        brand_id TEXT NOT NULL,
        jid TEXT NOT NULL,
        content TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
CREATE TABLE learning_states (
        id TEXT PRIMARY KEY,
        brand_id TEXT NOT NULL,
        state_type TEXT NOT NULL,
        content TEXT NOT NULL,
        version INTEGER DEFAULT 1,
        updated_at INTEGER NOT NULL
      );
CREATE TABLE learning_reflections (
        id TEXT PRIMARY KEY,
        brand_id TEXT NOT NULL,
        chat_id TEXT NOT NULL,
        trigger_reason TEXT NOT NULL,
        input_message_count INTEGER NOT NULL,
        self_corrections_count INTEGER DEFAULT 0,
        rules_added INTEGER DEFAULT 0,
        facts_added INTEGER DEFAULT 0,
        summary TEXT,
        created_at INTEGER NOT NULL
      );
CREATE TABLE send_intents (
        id TEXT PRIMARY KEY,
        source_kind TEXT NOT NULL,
        source_id TEXT NOT NULL,
        source_revision INTEGER NOT NULL,
        parent_intent_id TEXT,
        action_kind TEXT NOT NULL,
        chat_id TEXT NOT NULL,
        payload_hash TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        policy_revision INTEGER NOT NULL,
        state TEXT NOT NULL,
        native_message_id TEXT,
        attempt_count INTEGER NOT NULL DEFAULT 0,
        next_attempt_at INTEGER NOT NULL DEFAULT 0,
        lease_expires_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        expires_at INTEGER, batch_id TEXT, batch_ordinal INTEGER,
        UNIQUE(source_kind, source_id, source_revision, action_kind)
      );
CREATE TABLE send_attempts (
        id TEXT PRIMARY KEY,
        intent_id TEXT NOT NULL REFERENCES send_intents(id),
        lease_owner TEXT NOT NULL,
        started_at INTEGER NOT NULL,
        network_started_at INTEGER,
        finished_at INTEGER,
        outcome TEXT NOT NULL,
        failure_code TEXT,
        trace_id TEXT NOT NULL
      );
CREATE TABLE send_intent_events (
        id TEXT PRIMARY KEY,
        intent_id TEXT NOT NULL REFERENCES send_intents(id),
        from_state TEXT,
        to_state TEXT NOT NULL,
        reason TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
CREATE TABLE inbound_jobs (
        id TEXT PRIMARY KEY,
        chat_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        state TEXT NOT NULL,
        attempt_count INTEGER NOT NULL DEFAULT 0,
        next_attempt_at INTEGER NOT NULL DEFAULT 0,
        lease_expires_at INTEGER,
        lease_owner TEXT,
        last_error TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
CREATE TABLE inbound_job_events (
        id TEXT PRIMARY KEY,
        job_id TEXT NOT NULL,
        from_state TEXT,
        to_state TEXT NOT NULL,
        reason TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
CREATE TABLE conversation_folds (
        id TEXT PRIMARY KEY,
        chat_id TEXT NOT NULL,
        tier INTEGER NOT NULL CHECK (tier IN (1,2,3)),
        topic TEXT NOT NULL,
        summary TEXT NOT NULL,
        start_message_id TEXT NOT NULL,
        end_message_id TEXT NOT NULL,
        direct_message_ids TEXT NOT NULL,
        source_fold_ids TEXT NOT NULL,
        message_count INTEGER NOT NULL CHECK (message_count > 0),
        facts_json TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
CREATE TABLE conversation_fold_messages (
        fold_id TEXT NOT NULL REFERENCES conversation_folds(id),
        chat_id TEXT NOT NULL,
        message_id TEXT NOT NULL REFERENCES messages(id),
        ordinal INTEGER NOT NULL,
        PRIMARY KEY(fold_id, message_id),
        UNIQUE(fold_id, ordinal)
      );
CREATE TABLE conversation_fold_sources (
        tier_two_fold_id TEXT NOT NULL REFERENCES conversation_folds(id),
        source_fold_id TEXT NOT NULL UNIQUE REFERENCES conversation_folds(id),
        PRIMARY KEY(tier_two_fold_id, source_fold_id)
      );
CREATE TABLE enterprise_memories (
        id TEXT PRIMARY KEY,
        brand_id TEXT NOT NULL,
        scope TEXT NOT NULL,
        scope_id TEXT NOT NULL,
        agent_id TEXT,
        run_id TEXT,
        text_normalized TEXT NOT NULL,
        text_original TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT 'fact',
        dialect TEXT NOT NULL DEFAULT 'Unknown',
        confidence REAL NOT NULL DEFAULT 1.0,
        source_message_id TEXT,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        access_count INTEGER NOT NULL DEFAULT 0,
        last_accessed_at INTEGER,
        expires_at INTEGER,
        is_deleted INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
CREATE TABLE enterprise_memory_events (
        id TEXT PRIMARY KEY,
        memory_id TEXT NOT NULL,
        brand_id TEXT NOT NULL,
        scope TEXT NOT NULL,
        scope_id TEXT NOT NULL,
        event TEXT NOT NULL,
        old_text TEXT,
        new_text TEXT,
        actor_id TEXT,
        role TEXT,
        run_id TEXT,
        reason TEXT,
        source_message_id TEXT,
        created_at INTEGER NOT NULL
      );
CREATE TABLE memory_embeddings (
        memory_id TEXT PRIMARY KEY,
        content_hash TEXT NOT NULL,
        vector_json TEXT NOT NULL,
        dimensions INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
CREATE TABLE memory_entities (
        id TEXT PRIMARY KEY,
        brand_id TEXT NOT NULL,
        scope_id TEXT NOT NULL,
        name TEXT NOT NULL,
        name_normalized TEXT NOT NULL,
        entity_type TEXT NOT NULL DEFAULT 'concept',
        summary TEXT,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE(brand_id, scope_id, name_normalized)
      );
CREATE TABLE memory_relationships (
        id TEXT PRIMARY KEY,
        brand_id TEXT NOT NULL,
        scope_id TEXT NOT NULL,
        source_entity_id TEXT NOT NULL REFERENCES memory_entities(id),
        target_entity_id TEXT NOT NULL REFERENCES memory_entities(id),
        relation TEXT NOT NULL,
        confidence REAL NOT NULL DEFAULT 1.0,
        source_message_id TEXT,
        valid_from INTEGER NOT NULL,
        valid_until INTEGER,
        is_valid INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL
      );
CREATE TABLE kg_entities (
        id TEXT NOT NULL,
        brand_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('customer', 'company', 'order', 'ticket')),
        external_key TEXT NOT NULL,
        label TEXT NOT NULL,
        summary TEXT,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (brand_id, id)
      );
CREATE TABLE kg_edges (
        brand_id TEXT NOT NULL,
        source_id TEXT NOT NULL,
        target_id TEXT NOT NULL,
        relation TEXT NOT NULL CHECK (relation IN ('works_at', 'placed', 'opened', 'related_to')),
        weight REAL NOT NULL DEFAULT 1.0,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (brand_id, source_id, target_id, relation)
      );
CREATE TABLE chat_pre_resolved_context (
        brand_id TEXT NOT NULL,
        chat_id TEXT NOT NULL,
        customer_entity_id TEXT,
        company_entity_id TEXT,
        summary_text TEXT NOT NULL DEFAULT '',
        hot_facts_json TEXT NOT NULL DEFAULT '[]',
        latest_order_json TEXT,
        latest_ticket_json TEXT,
        resolved_at INTEGER NOT NULL,
        PRIMARY KEY (brand_id, chat_id)
      );
CREATE TABLE predictive_scores (
        brand_id TEXT NOT NULL,
        chat_id TEXT NOT NULL,
        chat_name TEXT NOT NULL,
        buy_probability REAL NOT NULL,
        churn_risk REAL NOT NULL,
        classification TEXT NOT NULL CHECK (classification IN ('hot_lead', 'churn_risk', 'warm', 'neutral')),
        factors_json TEXT NOT NULL DEFAULT '[]',
        suggested_followup TEXT,
        last_message_at INTEGER NOT NULL,
        computed_at INTEGER NOT NULL,
        PRIMARY KEY (brand_id, chat_id)
      );
CREATE TABLE entity_aspects (
        urn TEXT NOT NULL,
        brand_id TEXT NOT NULL,
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        aspect_name TEXT NOT NULL,
        version INTEGER NOT NULL,
        payload_json TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        actor_id TEXT NOT NULL,
        actor_kind TEXT NOT NULL,
        run_id TEXT NOT NULL,
        source_message_id TEXT,
        locked_by_human INTEGER NOT NULL DEFAULT 0,
        is_deleted INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (urn, aspect_name, version)
      );
CREATE TABLE experience_cases (
        id TEXT PRIMARY KEY,
        uri TEXT NOT NULL UNIQUE,
        brand_id TEXT NOT NULL,
        task_signature TEXT NOT NULL,
        intent TEXT NOT NULL,
        title TEXT NOT NULL,
        abstract_l0 TEXT NOT NULL,
        overview_l1 TEXT NOT NULL,
        strategy_l2 TEXT NOT NULL,
        tags_json TEXT NOT NULL DEFAULT '[]',
        success_count INTEGER NOT NULL DEFAULT 0,
        partial_count INTEGER NOT NULL DEFAULT 0,
        failed_count INTEGER NOT NULL DEFAULT 0,
        escalated_count INTEGER NOT NULL DEFAULT 0,
        corrected_count INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE(brand_id, task_signature)
      );
CREATE TABLE experience_trajectories (
        id TEXT PRIMARY KEY,
        brand_id TEXT NOT NULL,
        chat_id TEXT NOT NULL,
        experience_uri TEXT,
        task_signature TEXT NOT NULL,
        intent TEXT NOT NULL,
        tools_used_json TEXT NOT NULL DEFAULT '[]',
        explicit_read_uris_json TEXT NOT NULL DEFAULT '[]',
        injected_uris_json TEXT NOT NULL DEFAULT '[]',
        outcome TEXT NOT NULL,
        confidence REAL NOT NULL DEFAULT 0,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        notes TEXT,
        created_at INTEGER NOT NULL
      );
CREATE TABLE broadcast_campaigns (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        goal TEXT NOT NULL,
        transport TEXT NOT NULL,
        approval_mode TEXT NOT NULL,
        status TEXT NOT NULL,
        audience_filter_json TEXT NOT NULL,
        rich_content_json TEXT NOT NULL,
        follow_up_json TEXT NOT NULL,
        pacing_json TEXT NOT NULL,
        created_by TEXT NOT NULL DEFAULT 'owner',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        started_at INTEGER,
        completed_at INTEGER
      );
CREATE TABLE broadcast_recipients (
        id TEXT PRIMARY KEY,
        campaign_id TEXT NOT NULL,
        chat_id TEXT NOT NULL,
        contact_name TEXT NOT NULL,
        phone_number TEXT,
        transport_used TEXT,
        personalized_text TEXT NOT NULL,
        rich_content_json TEXT NOT NULL,
        status TEXT NOT NULL,
        provider_message_id TEXT,
        sent_at INTEGER,
        delivered_at INTEGER,
        read_at INTEGER,
        replied_at INTEGER,
        follow_up_count INTEGER NOT NULL DEFAULT 0,
        next_follow_up_at INTEGER,
        error TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE(campaign_id, chat_id)
      );
CREATE TABLE broadcast_opt_outs (
        chat_id TEXT PRIMARY KEY,
        reason TEXT,
        opted_out_at INTEGER NOT NULL
      );
CREATE TABLE crm_quick_replies (
        id TEXT PRIMARY KEY,
        brand_id TEXT NOT NULL,
        title TEXT NOT NULL,
        shortcut TEXT,
        content_text TEXT NOT NULL,
        category TEXT,
        usage_count INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
CREATE TABLE crm_tags (
        id TEXT PRIMARY KEY,
        brand_id TEXT NOT NULL,
        name TEXT NOT NULL,
        color TEXT NOT NULL DEFAULT '#10b981',
        created_at INTEGER NOT NULL,
        UNIQUE(brand_id, name)
      );
CREATE TABLE crm_contact_tags (
        brand_id TEXT NOT NULL,
        chat_id TEXT NOT NULL,
        tag_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY(brand_id, chat_id, tag_id)
      );
CREATE TABLE crm_automations (
        id TEXT PRIMARY KEY,
        brand_id TEXT NOT NULL,
        name TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        priority INTEGER NOT NULL DEFAULT 100,
        trigger_json TEXT NOT NULL,
        actions_json TEXT NOT NULL,
        run_count INTEGER NOT NULL DEFAULT 0,
        last_run_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
CREATE TABLE crm_api_keys (
        id TEXT PRIMARY KEY,
        brand_id TEXT NOT NULL,
        name TEXT NOT NULL,
        key_prefix TEXT NOT NULL,
        key_hash TEXT NOT NULL UNIQUE,
        scopes_json TEXT NOT NULL,
        revoked_at INTEGER,
        last_used_at INTEGER,
        created_at INTEGER NOT NULL
      );
CREATE TABLE crm_webhook_endpoints (
        id TEXT PRIMARY KEY,
        brand_id TEXT NOT NULL,
        url TEXT NOT NULL,
        secret TEXT NOT NULL,
        events_json TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        failure_count INTEGER NOT NULL DEFAULT 0,
        last_triggered_at INTEGER,
        created_at INTEGER NOT NULL
      );
CREATE TABLE crm_webhook_deliveries (
        id TEXT PRIMARY KEY,
        brand_id TEXT NOT NULL,
        endpoint_id TEXT NOT NULL,
        event TEXT NOT NULL,
        status_code INTEGER,
        ok INTEGER NOT NULL,
        error TEXT,
        duration_ms INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );
CREATE INDEX idx_chats_last_timestamp ON chats(last_timestamp DESC);
CREATE INDEX idx_chats_last_timestamp_coalesce ON chats(COALESCE(last_timestamp, 0) DESC);
CREATE INDEX idx_messages_chat_time ON messages(chat_id, timestamp);
CREATE INDEX idx_drafts_pending ON drafts(status, created_at DESC);
CREATE INDEX idx_drafts_chat_status ON drafts(chat_id, status, created_at DESC);
CREATE INDEX idx_contact_memories_jid ON contact_memories(brand_id, jid);
CREATE INDEX idx_learning_states_brand ON learning_states(brand_id, state_type);
CREATE INDEX idx_learning_reflections_chat ON learning_reflections(chat_id, created_at);
CREATE INDEX idx_send_intents_due ON send_intents(state, next_attempt_at);
CREATE INDEX idx_send_intents_batch ON send_intents(batch_id, batch_ordinal);
CREATE INDEX idx_send_intents_native ON send_intents(chat_id, native_message_id);
CREATE UNIQUE INDEX idx_send_intents_retry_parent ON send_intents(parent_intent_id) WHERE parent_intent_id IS NOT NULL;
CREATE INDEX idx_send_intents_lease ON send_intents(state, lease_expires_at);
CREATE INDEX idx_send_intents_uncertain ON send_intents(state, updated_at);
CREATE INDEX idx_send_attempts_intent ON send_attempts(intent_id, started_at);
CREATE INDEX idx_send_events_intent ON send_intent_events(intent_id, created_at);
CREATE INDEX idx_inbound_jobs_due ON inbound_jobs(state, next_attempt_at);
CREATE INDEX idx_inbound_job_events_job ON inbound_job_events(job_id, created_at);
CREATE INDEX idx_folds_chat_tier ON conversation_folds(chat_id, tier, created_at);
CREATE INDEX idx_fold_messages_chat ON conversation_fold_messages(chat_id, message_id);
CREATE INDEX idx_fold_source_lookup ON conversation_fold_sources(source_fold_id);
CREATE INDEX idx_ent_mem_scope ON enterprise_memories(brand_id, scope, scope_id, is_deleted);
CREATE INDEX idx_ent_mem_hash ON enterprise_memories(brand_id, scope, scope_id, content_hash);
CREATE INDEX idx_ent_mem_events_lookup ON enterprise_memory_events(brand_id, scope, scope_id, memory_id, created_at);
CREATE INDEX idx_mem_entities_lookup ON memory_entities(brand_id, scope_id, name_normalized);
CREATE INDEX idx_mem_rel_source ON memory_relationships(brand_id, scope_id, source_entity_id, is_valid);
CREATE INDEX idx_mem_rel_target ON memory_relationships(brand_id, scope_id, target_entity_id, is_valid);
CREATE INDEX idx_kg_entities_lookup ON kg_entities(brand_id, kind, updated_at DESC);
CREATE INDEX idx_kg_edges_source ON kg_edges(brand_id, source_id, relation, updated_at DESC);
CREATE INDEX idx_predictive_scores_rank ON predictive_scores(brand_id, classification, buy_probability DESC, churn_risk DESC);
CREATE INDEX idx_entity_aspects_brand_latest
      ON entity_aspects (brand_id, aspect_name, version, is_deleted)
    ;
CREATE INDEX idx_experience_cases_brand_intent
        ON experience_cases(brand_id, intent, updated_at DESC);
CREATE INDEX idx_experience_trajectories_exp
        ON experience_trajectories(brand_id, experience_uri, created_at DESC);
CREATE INDEX idx_experience_trajectories_chat
        ON experience_trajectories(chat_id, created_at DESC);
CREATE INDEX idx_broadcast_campaigns_status ON broadcast_campaigns(status, created_at DESC);
CREATE INDEX idx_broadcast_recipients_campaign ON broadcast_recipients(campaign_id, status);
CREATE INDEX idx_broadcast_recipients_provider ON broadcast_recipients(provider_message_id);
CREATE INDEX idx_broadcast_recipients_followup ON broadcast_recipients(next_follow_up_at);
CREATE INDEX idx_crm_quick_replies_brand ON crm_quick_replies(brand_id, updated_at DESC);
CREATE INDEX idx_crm_contact_tags_tag ON crm_contact_tags(brand_id, tag_id);
CREATE INDEX idx_crm_automations_brand ON crm_automations(brand_id, priority ASC);
CREATE INDEX idx_crm_api_keys_brand ON crm_api_keys(brand_id, created_at DESC);
CREATE INDEX idx_crm_api_keys_brand_prefix ON crm_api_keys(brand_id, key_prefix);
CREATE INDEX idx_crm_webhook_deliveries_ep ON crm_webhook_deliveries(brand_id, endpoint_id, created_at DESC);
INSERT INTO "chats" ("id", "name", "phone_number", "unread_count", "last_message", "last_timestamp", "is_group", "agent_mode", "avatar_url") VALUES ('201000000170@s.whatsapp.net', '+201000000170', '+201000000170', 1, 'fixture message from 1.7.0', 1800000000000, 0, 'autopilot', NULL);
INSERT INTO "messages" ("id", "chat_id", "sender", "sender_name", "text", "timestamp", "is_from_me", "type", "reply_to_id", "quoted_json", "reactions_json", "transcription", "status") VALUES ('fixture-message-1', '201000000170@s.whatsapp.net', '201000000170@s.whatsapp.net', NULL, 'fixture message from 1.7.0', 1800000000000, 0, 'text', NULL, NULL, NULL, NULL, 'delivered');
INSERT INTO "kg_entities" ("id", "brand_id", "kind", "external_key", "label", "summary", "metadata_json", "updated_at") VALUES ('customer:201000000170@s.whatsapp.net', 'default', 'customer', '201000000170@s.whatsapp.net', '201000000170', NULL, '{}', 1800000000000);
INSERT INTO "chat_pre_resolved_context" ("brand_id", "chat_id", "customer_entity_id", "company_entity_id", "summary_text", "hot_facts_json", "latest_order_json", "latest_ticket_json", "resolved_at") VALUES ('default', '201000000170@s.whatsapp.net', 'customer:201000000170@s.whatsapp.net', NULL, 'Customer: 201000000170', '[]', NULL, NULL, 1800000000000);
COMMIT;
