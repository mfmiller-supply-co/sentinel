// Diesel table definitions synchronized with migrations/2026-11-27-000001_initial_schema/up.sql

diesel::table! {
    integrations (id) {
        id -> Text,
        provider_key -> Text,
        name -> Text,
        enabled -> Integer,
        status -> Text,
        encrypted_config -> Text,
        last_sync_at -> Nullable<Text>,
        last_error -> Nullable<Text>,
        reconnect_attempts -> Integer,
        created_at -> Text,
        updated_at -> Text,
    }
}

diesel::table! {
    resources (id) {
        id -> Text,
        integration_instance_id -> Text,
        external_id -> Text,
        name -> Text,
        kind -> Text,
        manufacturer -> Nullable<Text>,
        model -> Nullable<Text>,
        firmware_version -> Nullable<Text>,
        health -> Text,
        trust_state -> Text,
        apple_home_mode -> Text,
        capabilities_json -> Text,
        state_json -> Text,
        metadata_json -> Text,
        last_seen_at -> Nullable<Text>,
        created_at -> Text,
        updated_at -> Text,
    }
}

diesel::table! {
    spaces (id) {
        id -> Text,
        name -> Text,
        kind -> Text,
        parent_id -> Nullable<Text>,
        description -> Nullable<Text>,
        metadata_json -> Text,
        created_at -> Text,
        updated_at -> Text,
    }
}

diesel::table! {
    relationships (id) {
        id -> Text,
        source_id -> Text,
        target_id -> Text,
        kind -> Text,
        metadata_json -> Text,
        created_at -> Text,
    }
}

diesel::table! {
    command_executions (id) {
        id -> Text,
        command_name -> Text,
        resource_id -> Nullable<Text>,
        actor_id -> Text,
        actor_label -> Text,
        transport -> Text,
        correlation_id -> Text,
        idempotency_key -> Nullable<Text>,
        status -> Text,
        input_redacted_json -> Text,
        output_json -> Nullable<Text>,
        error_message -> Nullable<Text>,
        created_at -> Text,
        completed_at -> Nullable<Text>,
    }
}

diesel::table! {
    domain_events (id) {
        id -> Text,
        event_type -> Text,
        schema_version -> Integer,
        source -> Text,
        resource_id -> Nullable<Text>,
        timestamp -> Text,
        correlation_id -> Nullable<Text>,
        causation_id -> Nullable<Text>,
        severity -> Text,
        payload_json -> Text,
    }
}

diesel::table! {
    audit_records (id) {
        id -> Text,
        actor_id -> Text,
        actor_label -> Text,
        transport -> Text,
        action -> Text,
        target_type -> Text,
        target_id -> Nullable<Text>,
        outcome -> Text,
        correlation_id -> Text,
        detail_json -> Text,
        created_at -> Text,
    }
}

diesel::table! {
    automations (id) {
        id -> Text,
        name -> Text,
        description -> Nullable<Text>,
        enabled -> Integer,
        triggers_json -> Text,
        conditions_json -> Text,
        actions_json -> Text,
        policy_json -> Text,
        created_at -> Text,
        updated_at -> Text,
    }
}

diesel::table! {
    automation_runs (id) {
        id -> Text,
        automation_id -> Text,
        automation_name -> Text,
        trigger_event_id -> Nullable<Text>,
        correlation_id -> Text,
        status -> Text,
        invoked_commands_json -> Text,
        summary -> Text,
        started_at -> Text,
        completed_at -> Nullable<Text>,
    }
}

diesel::table! {
    roles (id) {
        id -> Text,
        name -> Text,
        description -> Text,
        color -> Text,
        scopes_json -> Text,
        allowed_sections_json -> Text,
        is_system -> Integer,
        created_at -> Text,
        updated_at -> Text,
    }
}

diesel::table! {
    admin_users (id) {
        id -> Text,
        username -> Text,
        password_hash -> Text,
        role_id -> Text,
        display_name -> Nullable<Text>,
        avatar_data_url -> Nullable<Text>,
        created_at -> Text,
        updated_at -> Text,
    }
}

diesel::table! {
    sessions (token_hash) {
        token_hash -> Text,
        user_id -> Text,
        csrf_token -> Text,
        impersonating_role_id -> Nullable<Text>,
        expires_at -> Text,
        created_at -> Text,
    }
}

diesel::table! {
    push_subscriptions (id) {
        id -> Text,
        user_id -> Text,
        endpoint -> Text,
        p256dh -> Text,
        auth_secret -> Text,
        device_label -> Text,
        notify_doorbell -> Integer,
        notify_detections -> Integer,
        created_at -> Text,
        last_used_at -> Nullable<Text>,
    }
}

diesel::table! {
    user_passkeys (credential_id) {
        credential_id -> Text,
        user_id -> Text,
        public_key_hex -> Text,
        sign_count -> Integer,
        label -> Text,
        transports_json -> Text,
        created_at -> Text,
        last_used_at -> Nullable<Text>,
    }
}

diesel::table! {
    linked_devices (id) {
        id -> Text,
        user_id -> Text,
        device_name -> Text,
        device_kind -> Text,
        platform -> Nullable<Text>,
        browser -> Nullable<Text>,
        is_pwa -> Integer,
        user_agent -> Nullable<Text>,
        last_ip -> Nullable<Text>,
        session_token_hash -> Nullable<Text>,
        push_muted -> Integer,
        default_route -> Nullable<Text>,
        revoked -> Integer,
        last_seen_at -> Text,
        created_at -> Text,
        updated_at -> Text,
        room_context -> Nullable<Text>,
        wall_config_json -> Text,
        trust_status -> Text,
        trust_expires_at -> Nullable<Text>,
        lan_only -> Integer,
    }
}

diesel::table! {
    access_policies (id) {
        id -> Text,
        name -> Text,
        description -> Text,
        enabled -> Integer,
        priority -> Integer,
        effect -> Text,
        subject_type -> Text,
        subject_id -> Nullable<Text>,
        target_type -> Text,
        target_id -> Nullable<Text>,
        actions_json -> Text,
        conditions_json -> Text,
        created_by -> Text,
        created_at -> Text,
        updated_at -> Text,
    }
}

diesel::table! {
    device_enrollments (id) {
        id -> Text,
        code -> Text,
        label -> Text,
        target_user_id -> Text,
        auto_approve -> Integer,
        trust_expires_at -> Nullable<Text>,
        lan_only -> Integer,
        max_uses -> Integer,
        uses_count -> Integer,
        expires_at -> Text,
        revoked -> Integer,
        created_by -> Text,
        created_at -> Text,
    }
}

diesel::table! {
    access_requests (id) {
        id -> Text,
        request_type -> Text,
        user_id -> Text,
        device_id -> Nullable<Text>,
        device_name -> Nullable<Text>,
        target_type -> Nullable<Text>,
        target_id -> Nullable<Text>,
        target_label -> Nullable<Text>,
        reason -> Text,
        status -> Text,
        decided_by -> Nullable<Text>,
        decided_at -> Nullable<Text>,
        created_at -> Text,
    }
}

diesel::table! {
    camera_bookmarks (id) {
        id -> Text,
        resource_id -> Text,
        timestamp_ms -> BigInt,
        clip_start_ms -> BigInt,
        clip_end_ms -> BigInt,
        tag -> Text,
        title -> Text,
        note -> Text,
        event_id -> Nullable<Text>,
        created_by -> Text,
        created_at -> Text,
    }
}

diesel::table! {
    guest_passes (id) {
        id -> Text,
        label -> Text,
        pass_type -> Text,
        token -> Text,
        expires_at -> Nullable<Text>,
        include_wifi -> Integer,
        include_binder -> Integer,
        revoked -> Integer,
        created_by -> Text,
        created_at -> Text,
        last_used_at -> Nullable<Text>,
    }
}

diesel::table! {
    access_tokens (id) {
        id -> Text,
        name -> Text,
        prefix -> Text,
        token_hash -> Text,
        agent_type -> Text,
        scopes_json -> Text,
        revoked -> Integer,
        last_used_at -> Nullable<Text>,
        expires_at -> Nullable<Text>,
        created_at -> Text,
    }
}

diesel::table! {
    homekit_bridge_state (id) {
        id -> Integer,
        bridge_name -> Text,
        device_id -> Text,
        setup_code -> Text,
        setup_id -> Text,
        config_number -> Integer,
        port -> Integer,
        encrypted_ed25519_seed -> Text,
        created_at -> Text,
        updated_at -> Text,
    }
}

diesel::table! {
    homekit_pairings (controller_id) {
        controller_id -> Text,
        public_key_hex -> Text,
        permissions -> Integer,
        paired_at -> Text,
    }
}

diesel::table! {
    homekit_published_accessories (resource_id) {
        resource_id -> Text,
        aid -> Integer,
        category -> Integer,
        published -> Integer,
        metadata_json -> Text,
        created_at -> Text,
    }
}

diesel::table! {
    user_preferences (pref_key) {
        pref_key -> Text,
        value_json -> Text,
        updated_at -> Text,
    }
}

diesel::table! {
    launcher_apps (id) {
        id -> Text,
        name -> Text,
        description -> Nullable<Text>,
        url -> Text,
        local_url -> Nullable<Text>,
        external_url -> Nullable<Text>,
        icon_json -> Text,
        categories_json -> Text,
        tags_json -> Text,
        group_name -> Nullable<Text>,
        favorite -> Integer,
        open_mode -> Text,
        shortcut -> Nullable<Text>,
        resource_id -> Nullable<Text>,
        health_check_json -> Nullable<Text>,
        health_status_json -> Text,
        launch_count -> BigInt,
        last_launched_at -> Nullable<Text>,
        archived -> Integer,
        display_order -> Integer,
        display_prefs_json -> Text,
        created_at -> Text,
        updated_at -> Text,
    }
}

diesel::table! {
    launcher_workspaces (id) {
        id -> Text,
        name -> Text,
        slug -> Text,
        icon_json -> Text,
        is_default -> Integer,
        theme_override -> Nullable<Text>,
        background_json -> Text,
        density -> Text,
        schema_version -> Integer,
        revision -> BigInt,
        display_order -> Integer,
        sections_json -> Text,
        created_at -> Text,
        updated_at -> Text,
    }
}

diesel::table! {
    cached_assets (hash) {
        hash -> Text,
        source_url -> Nullable<Text>,
        mime_type -> Text,
        size_bytes -> BigInt,
        etag -> Nullable<Text>,
        last_modified -> Nullable<Text>,
        created_at -> Text,
        last_accessed_at -> Text,
    }
}

diesel::table! {
    custom_themes (id) {
        id -> Text,
        name -> Text,
        schema_version -> Integer,
        base_mode -> Text,
        author -> Nullable<Text>,
        license -> Nullable<Text>,
        is_favorite -> Integer,
        palette_json -> Text,
        tokens_json -> Text,
        created_at -> Text,
        updated_at -> Text,
    }
}

diesel::table! {
    feed_subscriptions (id) {
        id -> Text,
        title -> Text,
        feed_url -> Text,
        site_url -> Nullable<Text>,
        category -> Nullable<Text>,
        collection -> Nullable<Text>,
        refresh_interval_secs -> BigInt,
        etag -> Nullable<Text>,
        last_modified -> Nullable<Text>,
        last_fetched_at -> Nullable<Text>,
        last_error -> Nullable<Text>,
        consecutive_errors -> Integer,
        created_at -> Text,
        updated_at -> Text,
    }
}

diesel::table! {
    feed_articles (id) {
        id -> Text,
        feed_id -> Text,
        guid -> Text,
        title -> Text,
        url -> Text,
        author -> Nullable<Text>,
        summary -> Nullable<Text>,
        sanitized_html -> Nullable<Text>,
        published_at -> Nullable<Text>,
        is_read -> Integer,
        is_saved -> Integer,
        created_at -> Text,
    }
}

diesel::table! {
    app_health_history (id) {
        id -> Text,
        app_id -> Text,
        state -> Text,
        status_code -> Nullable<Integer>,
        latency_ms -> Nullable<BigInt>,
        error -> Nullable<Text>,
        checked_at -> Text,
    }
}

diesel::table! {
    house_systems (id) {
        id -> Text,
        slug -> Text,
        name -> Text,
        description -> Text,
        display_order -> Integer,
        created_at -> Text,
        updated_at -> Text,
    }
}

diesel::table! {
    house_locations (id) {
        id -> Text,
        name -> Text,
        parent_id -> Nullable<Text>,
        description -> Nullable<Text>,
        created_at -> Text,
        updated_at -> Text,
    }
}

diesel::table! {
    house_storage_roots (id) {
        id -> Text,
        label -> Text,
        kind -> Text,
        read_only -> Integer,
        configured_path -> Nullable<Text>,
        description -> Nullable<Text>,
        created_at -> Text,
        updated_at -> Text,
    }
}

diesel::table! {
    house_import_runs (id) {
        id -> Text,
        source_record_id -> Text,
        schema_version -> Text,
        revision -> Integer,
        reviewed_on -> Nullable<Text>,
        title -> Text,
        scope -> Nullable<Text>,
        bundle_filename -> Nullable<Text>,
        status -> Text,
        raw_snapshot_json -> Text,
        property_context_json -> Text,
        evidence_rules_json -> Text,
        calculations_json -> Text,
        integration_plan_json -> Text,
        summary_json -> Text,
        conflicts_json -> Text,
        unresolved_refs_json -> Text,
        created_at -> Text,
        committed_at -> Nullable<Text>,
    }
}

diesel::table! {
    house_assets (id) {
        id -> Text,
        source_record_id -> Nullable<Text>,
        source_id -> Nullable<Text>,
        system_id -> Text,
        category -> Text,
        location_id -> Nullable<Text>,
        location_text -> Nullable<Text>,
        name -> Text,
        purpose -> Nullable<Text>,
        manufacturer -> Nullable<Text>,
        model -> Nullable<Text>,
        candidate_model -> Nullable<Text>,
        serial -> Nullable<Text>,
        identification_status -> Text,
        equipment_status -> Text,
        connectivity_status -> Text,
        linked_resource_id -> Nullable<Text>,
        install_date -> Nullable<Text>,
        sentinel_notes_json -> Text,
        configuration_notes_json -> Text,
        extra_fields_json -> Text,
        field_provenance_json -> Text,
        import_conflicts_json -> Text,
        created_at -> Text,
        updated_at -> Text,
    }
}

diesel::table! {
    house_asset_specifications (id) {
        id -> Text,
        asset_id -> Text,
        spec_key -> Text,
        value_json -> Text,
        unit -> Nullable<Text>,
        evidence_status -> Text,
        source_ref -> Nullable<Text>,
        provenance_kind -> Text,
        user_modified -> Integer,
        import_conflict_json -> Nullable<Text>,
        display_order -> Integer,
        created_at -> Text,
        updated_at -> Text,
    }
}

diesel::table! {
    house_circuits (id) {
        id -> Text,
        source_record_id -> Nullable<Text>,
        stable_key -> Text,
        panel_asset_id -> Text,
        positions_json -> Text,
        pole_count -> Integer,
        label_verbatim -> Text,
        amperes -> Nullable<Integer>,
        evidence_file -> Nullable<Text>,
        verification_status -> Text,
        note -> Nullable<Text>,
        load_notes -> Nullable<Text>,
        user_modified -> Integer,
        import_conflict_json -> Nullable<Text>,
        extra_fields_json -> Text,
        created_at -> Text,
        updated_at -> Text,
    }
}

diesel::table! {
    house_relationships (id) {
        id -> Text,
        source_kind -> Text,
        source_id -> Text,
        target_kind -> Text,
        target_id -> Text,
        relationship_type -> Text,
        verification_status -> Text,
        provenance -> Text,
        evidence_ref -> Nullable<Text>,
        notes -> Nullable<Text>,
        user_modified -> Integer,
        created_at -> Text,
        updated_at -> Text,
    }
}

diesel::table! {
    house_attachments (id) {
        id -> Text,
        source_record_id -> Nullable<Text>,
        source_id -> Nullable<Text>,
        kind -> Text,
        title -> Text,
        filename -> Text,
        storage_root_id -> Nullable<Text>,
        root_relative_path -> Nullable<Text>,
        fallback_root_id -> Nullable<Text>,
        fallback_relative_path -> Nullable<Text>,
        mime_type -> Text,
        byte_size -> Nullable<BigInt>,
        source_sha256 -> Nullable<Text>,
        discovered_sha256 -> Nullable<Text>,
        resolution_status -> Text,
        candidate_matches_json -> Text,
        description -> Nullable<Text>,
        captured_at -> Nullable<Text>,
        reviewed_on -> Nullable<Text>,
        source_type -> Nullable<Text>,
        thumbnail_cache_path -> Nullable<Text>,
        extra_fields_json -> Text,
        created_at -> Text,
        updated_at -> Text,
    }
}

diesel::table! {
    house_asset_attachments (asset_id, attachment_id, role) {
        asset_id -> Text,
        attachment_id -> Text,
        role -> Text,
        page_ref -> Nullable<Integer>,
        note -> Nullable<Text>,
        created_at -> Text,
    }
}

diesel::table! {
    house_documents (id) {
        id -> Text,
        source_record_id -> Nullable<Text>,
        source_id -> Nullable<Text>,
        title -> Text,
        document_number -> Nullable<Text>,
        publication_month -> Nullable<Text>,
        url -> Nullable<Text>,
        archive_status -> Text,
        match_scope -> Text,
        applicability -> Nullable<Text>,
        archived_revision -> Nullable<Text>,
        owner_paperwork_revision -> Nullable<Text>,
        revision_match_to_owner_paperwork -> Nullable<Integer>,
        covered_models_json -> Text,
        host_type -> Nullable<Text>,
        checked_on -> Nullable<Text>,
        attachment_id -> Nullable<Text>,
        photo_evidence_ids_json -> Text,
        page_count -> Nullable<Integer>,
        extracted_text_status -> Text,
        extra_fields_json -> Text,
        created_at -> Text,
        updated_at -> Text,
    }
}

diesel::table! {
    house_asset_documents (asset_id, document_id) {
        asset_id -> Text,
        document_id -> Text,
        applicability_note -> Nullable<Text>,
        created_at -> Text,
    }
}

diesel::table! {
    house_document_pages (id) {
        id -> Text,
        document_id -> Text,
        page_number -> Integer,
        text_content -> Text,
        extracted_at -> Text,
    }
}

diesel::table! {
    house_maintenance_entries (id) {
        id -> Text,
        asset_id -> Text,
        service_date -> Nullable<Text>,
        work_performed -> Text,
        provider -> Nullable<Text>,
        cost_cents -> Nullable<BigInt>,
        notes -> Nullable<Text>,
        attachment_ids_json -> Text,
        created_at -> Text,
        updated_at -> Text,
    }
}

diesel::table! {
    house_maintenance_tasks (id) {
        id -> Text,
        asset_id -> Text,
        title -> Text,
        description -> Nullable<Text>,
        recurrence_days -> Nullable<Integer>,
        recurrence_rule -> Nullable<Text>,
        last_completed_at -> Nullable<Text>,
        next_due_at -> Nullable<Text>,
        status -> Text,
        created_at -> Text,
        updated_at -> Text,
    }
}

diesel::table! {
    house_verification_questions (id) {
        id -> Text,
        source_record_id -> Nullable<Text>,
        source_key -> Nullable<Text>,
        asset_id -> Nullable<Text>,
        system_id -> Nullable<Text>,
        question -> Text,
        status -> Text,
        resolution_answer -> Nullable<Text>,
        resolution_evidence_ref -> Nullable<Text>,
        resolved_at -> Nullable<Text>,
        created_at -> Text,
        updated_at -> Text,
    }
}

diesel::table! {
    house_observations (id) {
        id -> Text,
        asset_id -> Text,
        metric -> Text,
        value_json -> Text,
        unit -> Nullable<Text>,
        source -> Text,
        quality -> Text,
        observed_at -> Text,
        metadata_json -> Text,
    }
}

diesel::joinable!(resources -> integrations (integration_instance_id));
diesel::joinable!(automation_runs -> automations (automation_id));
diesel::joinable!(sessions -> admin_users (user_id));
diesel::joinable!(push_subscriptions -> admin_users (user_id));
diesel::joinable!(user_passkeys -> admin_users (user_id));
diesel::joinable!(linked_devices -> admin_users (user_id));
diesel::joinable!(homekit_published_accessories -> resources (resource_id));
diesel::joinable!(launcher_apps -> resources (resource_id));
diesel::joinable!(feed_articles -> feed_subscriptions (feed_id));
diesel::joinable!(app_health_history -> launcher_apps (app_id));
diesel::joinable!(house_assets -> house_systems (system_id));
diesel::joinable!(house_assets -> house_locations (location_id));
diesel::joinable!(house_assets -> resources (linked_resource_id));
diesel::joinable!(house_asset_specifications -> house_assets (asset_id));
diesel::joinable!(house_circuits -> house_assets (panel_asset_id));
diesel::joinable!(house_asset_attachments -> house_assets (asset_id));
diesel::joinable!(house_asset_attachments -> house_attachments (attachment_id));
diesel::joinable!(house_documents -> house_attachments (attachment_id));
diesel::joinable!(house_asset_documents -> house_assets (asset_id));
diesel::joinable!(house_asset_documents -> house_documents (document_id));
diesel::joinable!(house_document_pages -> house_documents (document_id));
diesel::joinable!(house_maintenance_entries -> house_assets (asset_id));
diesel::joinable!(house_maintenance_tasks -> house_assets (asset_id));
diesel::joinable!(house_verification_questions -> house_assets (asset_id));
diesel::joinable!(house_verification_questions -> house_systems (system_id));
diesel::joinable!(house_observations -> house_assets (asset_id));
diesel::table! {
    stats_daily_rollups (day) {
        day -> Text,
        total_events -> BigInt,
        total_commands -> BigInt,
        automation_runs -> BigInt,
        motion_events -> BigInt,
        smart_detections -> BigInt,
        person_detections -> BigInt,
        vehicle_detections -> BigInt,
        package_detections -> BigInt,
        animal_detections -> BigInt,
        doorbell_rings -> BigInt,
        light_events -> BigInt,
        light_commands -> BigInt,
        climate_events -> BigInt,
        network_events -> BigInt,
        avg_temp_f -> Nullable<Double>,
        min_temp_f -> Nullable<Double>,
        max_temp_f -> Nullable<Double>,
        avg_humidity_pct -> Nullable<Double>,
        avg_poe_watts -> Nullable<Double>,
        peak_poe_watts -> Nullable<Double>,
        peak_clients -> BigInt,
        hourly_activity_json -> Text,
        updated_at -> Text,
    }
}

diesel::table! {
    article_notes (article_id) {
        article_id -> Text,
        note -> Text,
        highlights_json -> Text,
        updated_at -> Text,
    }
}

diesel::table! {
    camera_event_captions (id) {
        id -> Text,
        resource_id -> Text,
        event_id -> Nullable<Text>,
        timestamp_ms -> BigInt,
        detection_type -> Text,
        caption -> Text,
        tags_json -> Text,
        provider -> Text,
        model -> Text,
        created_at -> Text,
    }
}

diesel::table! {
    ai_chat_sessions (id) {
        id -> Text,
        actor_id -> Text,
        title -> Text,
        created_at -> Text,
        updated_at -> Text,
    }
}

diesel::table! {
    ai_chat_messages (id) {
        id -> Text,
        session_id -> Text,
        role -> Text,
        content -> Text,
        tool_calls_json -> Text,
        created_at -> Text,
        pinned -> Integer,
    }
}

diesel::table! {
    ai_memories (id) {
        id -> Text,
        actor_id -> Nullable<Text>,
        category -> Text,
        memory_key -> Text,
        content -> Text,
        confidence -> Double,
        source -> Text,
        evidence_count -> Integer,
        last_used_at -> Nullable<Text>,
        created_at -> Text,
        updated_at -> Text,
    }
}

diesel::table! {
    ai_model_profiles (id) {
        id -> Text,
        name -> Text,
        provider -> Text,
        base_url -> Text,
        chat_model -> Text,
        vision_model -> Text,
        api_key_encrypted -> Nullable<Text>,
        system_prompt -> Text,
        temperature -> Double,
        max_tool_rounds -> Integer,
        is_default -> Integer,
        created_at -> Text,
        updated_at -> Text,
    }
}

diesel::table! {
    ai_memory_modules (id) {
        id -> Text,
        slug -> Text,
        name -> Text,
        description -> Text,
        icon -> Text,
        kind -> Text,
        activation_mode -> Text,
        trigger_keywords -> Text,
        schedule_window -> Nullable<Text>,
        source_path -> Nullable<Text>,
        content -> Text,
        token_estimate -> Integer,
        enabled -> Integer,
        priority -> Integer,
        last_synced_at -> Nullable<Text>,
        created_at -> Text,
        updated_at -> Text,
    }
}

diesel::table! {
    telemetry_points (id) {
        id -> Text,
        ts -> Text,
        resource_id -> Nullable<Text>,
        asset_id -> Nullable<Text>,
        integration_instance_id -> Nullable<Text>,
        provider_key -> Text,
        metric -> Text,
        value_num -> Nullable<Double>,
        value_text -> Nullable<Text>,
        value_bool -> Nullable<Integer>,
        unit -> Nullable<Text>,
        tags_json -> Text,
        resolution -> Text,
    }
}

diesel::table! {
    vision_subjects (id) {
        id -> Text,
        name -> Text,
        kind -> Text,
        household_member_id -> Nullable<Text>,
        notify_mode -> Text,
        notes -> Nullable<Text>,
        created_at -> Text,
        updated_at -> Text,
    }
}

diesel::table! {
    vision_samples (id) {
        id -> Text,
        subject_id -> Text,
        resource_id -> Nullable<Text>,
        event_id -> Nullable<Text>,
        detection_kind -> Text,
        lighting -> Text,
        embedder_id -> Text,
        embedding_blob -> Binary,
        crop_b64 -> Text,
        is_negative -> Integer,
        source -> Text,
        created_at -> Text,
    }
}

diesel::table! {
    vision_event_matches (id) {
        id -> Text,
        event_id -> Text,
        box_index -> Integer,
        box_x -> Nullable<Double>,
        box_y -> Nullable<Double>,
        box_w -> Nullable<Double>,
        box_h -> Nullable<Double>,
        resource_id -> Text,
        camera_name -> Text,
        detection_kind -> Text,
        lighting -> Text,
        subject_id -> Nullable<Text>,
        subject_name -> Nullable<Text>,
        subject_kind -> Nullable<Text>,
        confidence -> Double,
        status -> Text,
        crop_b64 -> Nullable<Text>,
        embedder_id -> Text,
        embedding_blob -> Nullable<Binary>,
        event_ts_ms -> BigInt,
        created_at -> Text,
        updated_at -> Text,
    }
}

diesel::joinable!(camera_bookmarks -> resources (resource_id));
diesel::joinable!(device_enrollments -> admin_users (target_user_id));
diesel::joinable!(access_requests -> admin_users (user_id));
diesel::joinable!(ai_chat_messages -> ai_chat_sessions (session_id));
diesel::joinable!(telemetry_points -> resources (resource_id));
diesel::joinable!(telemetry_points -> house_assets (asset_id));
diesel::joinable!(telemetry_points -> integrations (integration_instance_id));
diesel::joinable!(vision_samples -> vision_subjects (subject_id));
diesel::joinable!(vision_event_matches -> vision_subjects (subject_id));

diesel::table! {
    uptime_monitors (id) {
        id -> Text,
        slug -> Text,
        name -> Text,
        group_name -> Text,
        kind -> Text,
        target -> Text,
        sni_host -> Nullable<Text>,
        interval_secs -> Integer,
        retries -> Integer,
        timeout_ms -> Integer,
        ignore_tls -> Integer,
        check_tls_expiry_days -> Nullable<Integer>,
        push_token_hash -> Nullable<Text>,
        heartbeat_ttl_secs -> Nullable<Integer>,
        enabled -> Integer,
        sort_order -> Integer,
        created_at -> Text,
    }
}

diesel::table! {
    uptime_checks (id) {
        id -> Integer,
        monitor_id -> Text,
        status -> Text,
        latency_ms -> Nullable<Integer>,
        status_code -> Nullable<Integer>,
        tls_days_remaining -> Nullable<Integer>,
        message -> Nullable<Text>,
        checked_at -> Text,
    }
}

diesel::table! {
    ai_vector_chunks (id) {
        id -> Text,
        source_kind -> Text,
        source_id -> Text,
        title -> Text,
        section -> Text,
        content -> Text,
        content_hash -> Text,
        embedder_id -> Text,
        embedding_dim -> Integer,
        embedding_blob -> Binary,
        metadata_json -> Text,
        updated_at -> Text,
    }
}

diesel::table! {
    ai_chat_summaries (session_id) {
        session_id -> Text,
        summary -> Text,
        summarized_message_count -> Integer,
        updated_at -> Text,
    }
}

diesel::table! {
    ai_pending_actions (id) {
        id -> Text,
        session_id -> Nullable<Text>,
        message_id -> Nullable<Text>,
        trace_index -> Nullable<Integer>,
        actor_id -> Text,
        tool_name -> Text,
        arguments_json -> Text,
        preview_json -> Text,
        status -> Text,
        expires_at -> Text,
        decided_by -> Nullable<Text>,
        decided_at -> Nullable<Text>,
        execution_result_json -> Nullable<Text>,
        created_at -> Text,
    }
}

diesel::table! {
    ai_triage_briefs (id) {
        id -> Text,
        trigger_key -> Text,
        trigger_kind -> Text,
        severity -> Text,
        title -> Text,
        summary -> Text,
        findings_json -> Text,
        recommended_actions_json -> Text,
        status -> Text,
        session_id -> Nullable<Text>,
        created_at -> Text,
    }
}

diesel::table! {
    ai_actor_preferences (actor_id) {
        actor_id -> Text,
        persona -> Text,
        updated_at -> Text,
    }
}

diesel::table! {
    ai_runbook_patch_revisions (id) {
        id -> Text,
        slug -> Text,
        filename -> Text,
        rationale -> Text,
        pre_patch_markdown -> Text,
        post_patch_markdown -> Text,
        unified_diff -> Text,
        trust_tier -> Text,
        status -> Text,
        triage_brief_id -> Nullable<Text>,
        expires_at -> Nullable<Text>,
        created_by -> Text,
        promoted_by -> Nullable<Text>,
        promoted_at -> Nullable<Text>,
        created_at -> Text,
    }
}

diesel::table! {
    ai_scheduled_timers (id) {
        id -> Text,
        actor_id -> Text,
        label -> Text,
        action_tool -> Text,
        action_args_json -> Text,
        duration_secs -> Integer,
        fire_at -> Text,
        status -> Text,
        result_summary -> Nullable<Text>,
        fired_at -> Nullable<Text>,
        created_at -> Text,
    }
}

diesel::table! {
    tv_nodes (id) {
        id -> Text,
        room_slug -> Text,
        display_name -> Text,
        hdmi_primary_phys_addr -> Text,
        hdmi_intermission_phys_addr -> Text,
        tv_driver -> Text,
        tv_ip -> Nullable<Text>,
        infer_url -> Nullable<Text>,
        status -> Text,
        active_state -> Text,
        detected_program_json -> Nullable<Text>,
        active_profile_id -> Nullable<Text>,
        snoozed_until -> Nullable<Text>,
        last_seen_at -> Text,
    }
}

diesel::table! {
    tv_show_profiles (id) {
        id -> Text,
        name -> Text,
        priority -> Integer,
        match_rules_json -> Text,
        action_mode -> Text,
        intermission_layout -> Text,
        lighting_scene_on_ad -> Nullable<Text>,
        auto_skip_max_jumps -> Integer,
        enabled -> Integer,
    }
}

diesel::table! {
    tv_ad_fingerprints (id) {
        id -> Text,
        hash_blob -> Binary,
        label -> Text,
        source_room -> Text,
        hit_count -> BigInt,
        last_matched_at -> Nullable<Text>,
        created_at -> Text,
    }
}

diesel::table! {
    tv_events (id) {
        id -> Text,
        node_id -> Text,
        room_slug -> Text,
        event_type -> Text,
        from_state -> Nullable<Text>,
        to_state -> Nullable<Text>,
        reason -> Text,
        confidence -> Double,
        payload_json -> Text,
        created_at -> Text,
    }
}

diesel::table! {
    tv_classifier_models (room_slug) {
        room_slug -> Text,
        version -> BigInt,
        weights_json -> Text,
        bias -> Double,
        enter_threshold -> Double,
        exit_threshold -> Double,
        true_positives -> BigInt,
        false_positives -> BigInt,
        false_negatives -> BigInt,
        updated_at -> Text,
    }
}

diesel::table! {
    ai_routines (id) {
        id -> Text,
        actor_id -> Text,
        slug -> Text,
        name -> Text,
        description -> Text,
        steps_json -> Text,
        last_run_at -> Nullable<Text>,
        run_count -> Integer,
        created_at -> Text,
        updated_at -> Text,
    }
}

diesel::table! {
    tv_feedback_samples (id) {
        id -> Text,
        event_id -> Nullable<Text>,
        room_slug -> Text,
        verdict -> Text,
        features_json -> Text,
        program_title -> Nullable<Text>,
        duration_secs -> Nullable<BigInt>,
        created_at -> Text,
    }
}

diesel::joinable!(uptime_checks -> uptime_monitors (monitor_id));
diesel::joinable!(ai_chat_summaries -> ai_chat_sessions (session_id));

diesel::allow_tables_to_appear_in_same_query!(
    integrations,
    resources,
    spaces,
    relationships,
    command_executions,
    domain_events,
    audit_records,
    automations,
    automation_runs,
    roles,
    admin_users,
    sessions,
    push_subscriptions,
    user_passkeys,
    linked_devices,
    access_policies,
    device_enrollments,
    access_requests,
    camera_bookmarks,
    guest_passes,
    access_tokens,
    homekit_bridge_state,
    homekit_pairings,
    homekit_published_accessories,
    user_preferences,
    launcher_apps,
    launcher_workspaces,
    cached_assets,
    custom_themes,
    feed_subscriptions,
    feed_articles,
    app_health_history,
    house_systems,
    house_locations,
    house_storage_roots,
    house_import_runs,
    house_assets,
    house_asset_specifications,
    house_circuits,
    house_relationships,
    house_attachments,
    house_asset_attachments,
    house_documents,
    house_asset_documents,
    house_document_pages,
    house_maintenance_entries,
    house_maintenance_tasks,
    house_verification_questions,
    house_observations,
    stats_daily_rollups,
    article_notes,
    camera_event_captions,
    ai_chat_sessions,
    ai_chat_messages,
    ai_memories,
    ai_model_profiles,
    ai_memory_modules,
    telemetry_points,
    vision_subjects,
    vision_samples,
    vision_event_matches,
    uptime_monitors,
    uptime_checks,
    ai_vector_chunks,
    ai_chat_summaries,
    ai_pending_actions,
    ai_triage_briefs,
    ai_actor_preferences,
    ai_runbook_patch_revisions,
    ai_scheduled_timers,
    ai_routines,
    tv_nodes,
    tv_show_profiles,
    tv_ad_fingerprints,
    tv_events,
    tv_classifier_models,
    tv_feedback_samples,
);
