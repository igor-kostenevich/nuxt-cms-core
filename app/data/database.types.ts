export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  public: {
    Tables: {
      cms_activity: {
        Row: {
          action: string
          actor_email: string | null
          actor_id: string | null
          created_at: string
          details: Json | null
          entity_id: string | null
          entity_label: string | null
          entity_type: string
          id: string
          locale: string | null
          revision_id: string | null
        }
        Insert: {
          action: string
          actor_email?: string | null
          actor_id?: string | null
          created_at?: string
          details?: Json | null
          entity_id?: string | null
          entity_label?: string | null
          entity_type: string
          id?: string
          locale?: string | null
          revision_id?: string | null
        }
        Update: {
          action?: string
          actor_email?: string | null
          actor_id?: string | null
          created_at?: string
          details?: Json | null
          entity_id?: string | null
          entity_label?: string | null
          entity_type?: string
          id?: string
          locale?: string | null
          revision_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "cms_activity_revision_id_fkey"
            columns: ["revision_id"]
            isOneToOne: false
            referencedRelation: "cms_page_revisions"
            referencedColumns: ["id"]
          },
        ]
      }
      cms_documents: {
        Row: {
          created_at: string
          id: string
          kind: string
        }
        Insert: {
          created_at?: string
          id: string
          kind: string
        }
        Update: {
          created_at?: string
          id?: string
          kind?: string
        }
        Relationships: []
      }
      cms_entries: {
        Row: {
          archived_at: string | null
          created_at: string
          created_by: string | null
          first_published_at: string | null
          id: string
          sort_order: number
          type: string
        }
        Insert: {
          archived_at?: string | null
          created_at?: string
          created_by?: string | null
          first_published_at?: string | null
          id: string
          sort_order?: number
          type: string
        }
        Update: {
          archived_at?: string | null
          created_at?: string
          created_by?: string | null
          first_published_at?: string | null
          id?: string
          sort_order?: number
          type?: string
        }
        Relationships: [
          {
            foreignKeyName: "cms_entries_document_fkey"
            columns: ["id"]
            isOneToOne: true
            referencedRelation: "cms_documents"
            referencedColumns: ["id"]
          },
        ]
      }
      cms_entry_slugs: {
        Row: {
          entry_id: string
          locale: string
          slug: string
          type: string
        }
        Insert: {
          entry_id: string
          locale: string
          slug: string
          type: string
        }
        Update: {
          entry_id?: string
          locale?: string
          slug?: string
          type?: string
        }
        Relationships: [
          {
            foreignKeyName: "cms_entry_slugs_entry_id_fkey"
            columns: ["entry_id"]
            isOneToOne: false
            referencedRelation: "cms_entries"
            referencedColumns: ["id"]
          },
        ]
      }
      cms_entry_type_fields: {
        Row: {
          kind: string
          label: string | null
          pattern: string
          position: number | null
          seen_at: string
          tag: string | null
          type: string
        }
        Insert: {
          kind: string
          label?: string | null
          pattern: string
          position?: number | null
          seen_at?: string
          tag?: string | null
          type: string
        }
        Update: {
          kind?: string
          label?: string | null
          pattern?: string
          position?: number | null
          seen_at?: string
          tag?: string | null
          type?: string
        }
        Relationships: []
      }
      cms_field_scans: {
        Row: {
          confirmed_scan: string | null
          error: string | null
          fields_build: string | null
          fields_marker: string | null
          key: string
          scan_marker: string | null
          scan_started_at: string | null
          scan_token: string | null
          scan_until: string | null
          scanned_at: string | null
          scope: string
          written_at: string | null
        }
        Insert: {
          confirmed_scan?: string | null
          error?: string | null
          fields_build?: string | null
          fields_marker?: string | null
          key: string
          scan_marker?: string | null
          scan_started_at?: string | null
          scan_token?: string | null
          scan_until?: string | null
          scanned_at?: string | null
          scope: string
          written_at?: string | null
        }
        Update: {
          confirmed_scan?: string | null
          error?: string | null
          fields_build?: string | null
          fields_marker?: string | null
          key?: string
          scan_marker?: string | null
          scan_started_at?: string | null
          scan_token?: string | null
          scan_until?: string | null
          scanned_at?: string | null
          scope?: string
          written_at?: string | null
        }
        Relationships: []
      }
      cms_form_rate_limits: {
        Row: {
          bucket: string
          count: number
          window_start: string
        }
        Insert: {
          bucket: string
          count?: number
          window_start: string
        }
        Update: {
          bucket?: string
          count?: number
          window_start?: string
        }
        Relationships: []
      }
      cms_form_submissions: {
        Row: {
          client_token: string
          created_at: string
          form_key: string
          id: string
          locale: string | null
          location: string
          page_path: string | null
          payload: Json
          payload_fingerprint: string
          read_at: string | null
          search_text: string
        }
        Insert: {
          client_token: string
          created_at?: string
          form_key: string
          id?: string
          locale?: string | null
          location?: string
          page_path?: string | null
          payload: Json
          payload_fingerprint: string
          read_at?: string | null
          search_text?: string
        }
        Update: {
          client_token?: string
          created_at?: string
          form_key?: string
          id?: string
          locale?: string | null
          location?: string
          page_path?: string | null
          payload?: Json
          payload_fingerprint?: string
          read_at?: string | null
          search_text?: string
        }
        Relationships: []
      }
      cms_forms: {
        Row: {
          enabled: boolean
          key: string
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          enabled?: boolean
          key: string
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          enabled?: boolean
          key?: string
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: []
      }
      cms_invitations: {
        Row: {
          created_at: string
          email: string
          expires_at: string
          id: string
          invited_by: string | null
          role: string
          token_hash: string
        }
        Insert: {
          created_at?: string
          email: string
          expires_at: string
          id?: string
          invited_by?: string | null
          role?: string
          token_hash: string
        }
        Update: {
          created_at?: string
          email?: string
          expires_at?: string
          id?: string
          invited_by?: string | null
          role?: string
          token_hash?: string
        }
        Relationships: []
      }
      cms_languages: {
        Row: {
          active: boolean
          code: string
          created_at: string
          is_default: boolean
          name: string
          native_name: string
          sort_order: number
        }
        Insert: {
          active?: boolean
          code: string
          created_at?: string
          is_default?: boolean
          name: string
          native_name: string
          sort_order?: number
        }
        Update: {
          active?: boolean
          code?: string
          created_at?: string
          is_default?: boolean
          name?: string
          native_name?: string
          sort_order?: number
        }
        Relationships: []
      }
      cms_media: {
        Row: {
          created_at: string
          created_by: string | null
          default_alt: string
          default_focal: Json | null
          deleted_at: string | null
          display_name: string
          height: number | null
          id: string
          mime: string
          size: number
          storage_path: string
          updated_at: string
          width: number | null
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          default_alt?: string
          default_focal?: Json | null
          deleted_at?: string | null
          display_name: string
          height?: number | null
          id?: string
          mime: string
          size: number
          storage_path: string
          updated_at?: string
          width?: number | null
        }
        Update: {
          created_at?: string
          created_by?: string | null
          default_alt?: string
          default_focal?: Json | null
          deleted_at?: string | null
          display_name?: string
          height?: number | null
          id?: string
          mime?: string
          size?: number
          storage_path?: string
          updated_at?: string
          width?: number | null
        }
        Relationships: []
      }
      cms_page_draft: {
        Row: {
          content: Json
          locale: string
          page_id: string
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          content: Json
          locale: string
          page_id: string
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          content?: Json
          locale?: string
          page_id?: string
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "cms_page_draft_page_id_fkey"
            columns: ["page_id"]
            isOneToOne: false
            referencedRelation: "cms_documents"
            referencedColumns: ["id"]
          },
        ]
      }
      cms_page_fields: {
        Row: {
          address: string
          default_text: string | null
          item: number | null
          kind: string
          label: string | null
          page_id: string
          position: number | null
          section: string | null
          seen_at: string
          seen_scan: string | null
          tag: string | null
        }
        Insert: {
          address: string
          default_text?: string | null
          item?: number | null
          kind: string
          label?: string | null
          page_id: string
          position?: number | null
          section?: string | null
          seen_at?: string
          seen_scan?: string | null
          tag?: string | null
        }
        Update: {
          address?: string
          default_text?: string | null
          item?: number | null
          kind?: string
          label?: string | null
          page_id?: string
          position?: number | null
          section?: string | null
          seen_at?: string
          seen_scan?: string | null
          tag?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "cms_page_fields_page_id_fkey"
            columns: ["page_id"]
            isOneToOne: false
            referencedRelation: "cms_documents"
            referencedColumns: ["id"]
          },
        ]
      }
      cms_page_locks: {
        Row: {
          acquired_at: string
          heartbeat_at: string
          page_id: string
          token: string
          user_id: string
        }
        Insert: {
          acquired_at?: string
          heartbeat_at?: string
          page_id: string
          token?: string
          user_id: string
        }
        Update: {
          acquired_at?: string
          heartbeat_at?: string
          page_id?: string
          token?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "cms_page_locks_page_id_fkey"
            columns: ["page_id"]
            isOneToOne: true
            referencedRelation: "cms_documents"
            referencedColumns: ["id"]
          },
        ]
      }
      cms_page_published: {
        Row: {
          content: Json
          locale: string
          page_id: string
          published_at: string
        }
        Insert: {
          content?: Json
          locale: string
          page_id: string
          published_at?: string
        }
        Update: {
          content?: Json
          locale?: string
          page_id?: string
          published_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "cms_page_published_page_id_fkey"
            columns: ["page_id"]
            isOneToOne: false
            referencedRelation: "cms_documents"
            referencedColumns: ["id"]
          },
        ]
      }
      cms_page_revisions: {
        Row: {
          content: Json
          created_at: string
          created_by: string | null
          id: string
          locale: string
          page_id: string
          version_id: string | null
          version_marker: string | null
        }
        Insert: {
          content: Json
          created_at?: string
          created_by?: string | null
          id?: string
          locale: string
          page_id: string
          version_id?: string | null
          version_marker?: string | null
        }
        Update: {
          content?: Json
          created_at?: string
          created_by?: string | null
          id?: string
          locale?: string
          page_id?: string
          version_id?: string | null
          version_marker?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "cms_page_revisions_page_id_fkey"
            columns: ["page_id"]
            isOneToOne: false
            referencedRelation: "cms_documents"
            referencedColumns: ["id"]
          },
        ]
      }
      cms_pages: {
        Row: {
          created_at: string
          edit_path: string | null
          id: string
          key: string
        }
        Insert: {
          created_at?: string
          edit_path?: string | null
          id?: string
          key: string
        }
        Update: {
          created_at?: string
          edit_path?: string | null
          id?: string
          key?: string
        }
        Relationships: [
          {
            foreignKeyName: "cms_pages_document_fkey"
            columns: ["id"]
            isOneToOne: true
            referencedRelation: "cms_documents"
            referencedColumns: ["id"]
          },
        ]
      }
      cms_schema: {
        Row: {
          build_id: string
          built_at: string
          hash: string
          id: number
          spec: Json
          synced_at: string
        }
        Insert: {
          build_id: string
          built_at: string
          hash: string
          id?: number
          spec: Json
          synced_at?: string
        }
        Update: {
          build_id?: string
          built_at?: string
          hash?: string
          id?: number
          spec?: Json
          synced_at?: string
        }
        Relationships: []
      }
      cms_site_settings: {
        Row: {
          address: string | null
          analytics_enabled: boolean
          contact_email: string | null
          contact_phone: string | null
          facebook_url: string | null
          favicon_media_id: string | null
          id: number
          instagram_url: string | null
          logo_media_id: string | null
          maintenance_mode: boolean
          revision: number
          site_name: string
          telegram_url: string | null
          tiktok_url: string | null
          updated_at: string
          youtube_url: string | null
        }
        Insert: {
          address?: string | null
          analytics_enabled?: boolean
          contact_email?: string | null
          contact_phone?: string | null
          facebook_url?: string | null
          favicon_media_id?: string | null
          id?: number
          instagram_url?: string | null
          logo_media_id?: string | null
          maintenance_mode?: boolean
          revision?: number
          site_name?: string
          telegram_url?: string | null
          tiktok_url?: string | null
          updated_at?: string
          youtube_url?: string | null
        }
        Update: {
          address?: string | null
          analytics_enabled?: boolean
          contact_email?: string | null
          contact_phone?: string | null
          facebook_url?: string | null
          favicon_media_id?: string | null
          id?: number
          instagram_url?: string | null
          logo_media_id?: string | null
          maintenance_mode?: boolean
          revision?: number
          site_name?: string
          telegram_url?: string | null
          tiktok_url?: string | null
          updated_at?: string
          youtube_url?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "cms_site_settings_favicon_media_fkey"
            columns: ["favicon_media_id"]
            isOneToOne: false
            referencedRelation: "cms_media"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cms_site_settings_logo_media_fkey"
            columns: ["logo_media_id"]
            isOneToOne: false
            referencedRelation: "cms_media"
            referencedColumns: ["id"]
          },
        ]
      }
      cms_site_settings_translations: {
        Row: {
          address: string
          locale: string
          site_name: string
          updated_at: string
        }
        Insert: {
          address?: string
          locale: string
          site_name?: string
          updated_at?: string
        }
        Update: {
          address?: string
          locale?: string
          site_name?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "cms_site_settings_translations_locale_fkey"
            columns: ["locale"]
            isOneToOne: true
            referencedRelation: "cms_languages"
            referencedColumns: ["code"]
          },
        ]
      }
      cms_text_groups: {
        Row: {
          created_at: string
          id: string
          key: string
        }
        Insert: {
          created_at?: string
          id?: string
          key: string
        }
        Update: {
          created_at?: string
          id?: string
          key?: string
        }
        Relationships: [
          {
            foreignKeyName: "cms_text_groups_document_fkey"
            columns: ["id"]
            isOneToOne: true
            referencedRelation: "cms_documents"
            referencedColumns: ["id"]
          },
        ]
      }
      cms_texts_counts: {
        Row: {
          basis: string
          document: string
          locale: string
          memo_key: string
          total: number
          translated: number
        }
        Insert: {
          basis?: string
          document: string
          locale: string
          memo_key: string
          total: number
          translated: number
        }
        Update: {
          basis?: string
          document?: string
          locale?: string
          memo_key?: string
          total?: number
          translated?: number
        }
        Relationships: [
          {
            foreignKeyName: "cms_texts_counts_document_fkey"
            columns: ["document"]
            isOneToOne: false
            referencedRelation: "cms_documents"
            referencedColumns: ["id"]
          },
        ]
      }
      cms_users: {
        Row: {
          approval_attempts: number
          approval_code: string | null
          approved_at: string | null
          approved_by: string | null
          created_at: string
          display_name: string | null
          role: string
          status: string
          updated_at: string
          user_id: string
        }
        Insert: {
          approval_attempts?: number
          approval_code?: string | null
          approved_at?: string | null
          approved_by?: string | null
          created_at?: string
          display_name?: string | null
          role: string
          status: string
          updated_at?: string
          user_id: string
        }
        Update: {
          approval_attempts?: number
          approval_code?: string | null
          approved_at?: string | null
          approved_by?: string | null
          created_at?: string
          display_name?: string | null
          role?: string
          status?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      cms_activity_log: {
        Args: {
          event_action: string
          event_details?: Json
          event_entity_id: string
          event_entity_label: string
          event_entity_type: string
          event_locale?: string
          event_revision_id?: string
        }
        Returns: undefined
      }
      cms_activity_log_as: {
        Args: {
          event_action: string
          event_actor: string
          event_details?: Json
          event_entity_id: string
          event_entity_label: string
          event_entity_type: string
        }
        Returns: undefined
      }
      cms_approval_code: { Args: never; Returns: string }
      cms_can: { Args: { requested: string }; Returns: boolean }
      cms_content_get: { Args: { address: string; doc: Json }; Returns: Json }
      cms_content_remove: {
        Args: { doc: Json; segments: string[] }
        Returns: Json
      }
      cms_content_set: {
        Args: { doc: Json; segments: string[]; value: Json }
        Returns: Json
      }
      cms_default_locale: {
        Args: { bootstrap_locale: string }
        Returns: string
      }
      cms_display_name_ok: { Args: { value: string }; Returns: boolean }
      cms_document_event: {
        Args: { document_id: string }
        Returns: {
          details: Json
          entity_label: string
          entity_type: string
        }[]
      }
      cms_document_public: { Args: { document_id: string }; Returns: boolean }
      cms_entries_admin_list: {
        Args: {
          archived?: boolean
          bootstrap_locale?: string
          entry_type: string
          page_limit?: number
          page_offset?: number
          search?: string
          sort?: string
          status_filter?: string[]
        }
        Returns: {
          archived_at: string
          first_published_at: string
          id: string
          order_version: string
          published_at: string
          slug: string
          sort_order: number
          status: string
          title: string
          total: number
          updated_at: string
        }[]
      }
      cms_entries_get_published: {
        Args: {
          bootstrap_locale?: string
          entry_locale: string
          entry_type: string
          ids?: string[]
          page_limit?: number
          page_offset?: number
          sort?: string
        }
        Returns: {
          base: Json
          base_published_at: string
          default_locale: string
          first_published_at: string
          id: string
          media: Json
          slug: string
          total: number
          translation: Json
          translation_published_at: string
        }[]
      }
      cms_entries_status: {
        Args: { ids: string[] }
        Returns: {
          archived: boolean
          id: string
          published_locales: string[]
          title: string
          type: string
        }[]
      }
      cms_entry_archive: {
        Args: { entry_id: string; entry_type: string; expected_marker?: string }
        Returns: string
      }
      cms_entry_check_title: {
        Args: { content: Json; target_locale: string }
        Returns: undefined
      }
      cms_entry_create: {
        Args: {
          bootstrap_locale?: string
          content: Json
          entry_id: string
          entry_type: string
          take_lock: boolean
        }
        Returns: {
          draft_updated_at: string
          id: string
          lock_token: string
        }[]
      }
      cms_entry_delete: {
        Args: { entry_id: string; entry_type: string; lock_token: string }
        Returns: undefined
      }
      cms_entry_find: {
        Args: { entry_type: string; slug: string; slug_locale: string }
        Returns: string
      }
      cms_entry_get_editable: {
        Args: {
          bootstrap_locale: string
          entry_id: string
          entry_locale: string
          entry_type: string
        }
        Returns: {
          base: Json
          base_published: boolean
          default_locale: string
          draft: Json
          draft_updated_at: string
          media: Json
          off_site: boolean
          published: Json
          published_at: string
        }[]
      }
      cms_entry_get_localized: {
        Args: {
          bootstrap_locale: string
          entry_locale: string
          entry_type: string
          slug: string
        }
        Returns: {
          base: Json
          base_published_at: string
          default_locale: string
          first_published_at: string
          id: string
          media: Json
          slugs: Json
          translation: Json
          translation_published_at: string
        }[]
      }
      cms_entry_held_lock: {
        Args: { entry_id: string; entry_type: string; lock_token: string }
        Returns: string
      }
      cms_entry_locale_states: {
        Args: { entry_id: string; entry_type: string }
        Returns: {
          has_draft: boolean
          locale: string
          published_at: string
        }[]
      }
      cms_entry_lock_acquire: {
        Args: { entry_id: string; entry_type: string }
        Returns: string
      }
      cms_entry_lock_force_unlock: {
        Args: { entry_id: string; entry_type: string }
        Returns: undefined
      }
      cms_entry_lock_heartbeat: {
        Args: { entry_id: string; entry_type: string; lock_token: string }
        Returns: undefined
      }
      cms_entry_lock_release: {
        Args: { entry_id: string; entry_type: string; lock_token: string }
        Returns: undefined
      }
      cms_entry_lock_row: {
        Args: { entry_id: string; entry_type: string }
        Returns: undefined
      }
      cms_entry_lock_status: {
        Args: { entry_id: string; entry_type: string }
        Returns: {
          acquired_at: string
          heartbeat_at: string
          holder_email: string
          is_mine: boolean
          is_stale: boolean
        }[]
      }
      cms_entry_order_version: { Args: { entry_type: string }; Returns: string }
      cms_entry_public: { Args: { entry_id: string }; Returns: boolean }
      cms_entry_public_slugs: {
        Args: { bootstrap_locale: string; entry_id: string }
        Returns: Json
      }
      cms_entry_publish_slug: {
        Args: { target: string; target_locale: string }
        Returns: undefined
      }
      cms_entry_reorder: {
        Args: { entry_type: string; expected_version: string; ids: string[] }
        Returns: string
      }
      cms_entry_save_draft: {
        Args: {
          content: Json
          entry_id: string
          entry_locale: string
          entry_type: string
          lock_token: string
        }
        Returns: string
      }
      cms_entry_slug_check: {
        Args: {
          entry_id: string
          entry_type: string
          slug: string
          slug_locale: string
        }
        Returns: {
          holder_archived: boolean
          holder_title: string
          status: string
        }[]
      }
      cms_entry_slug_conflict: {
        Args: {
          entry_id: string
          entry_type: string
          new_slug: string
          slug_locale: string
        }
        Returns: {
          conflict_locale: string
          holder: string
        }[]
      }
      cms_entry_slug_of: { Args: { content: Json }; Returns: string }
      cms_entry_slug_reserved: {
        Args: { entry_type: string; slug: string }
        Returns: boolean
      }
      cms_entry_slug_valid: { Args: { slug: string }; Returns: boolean }
      cms_entry_slugs_free: { Args: { target: string }; Returns: undefined }
      cms_entry_take_lock: { Args: { entry_id: string }; Returns: string }
      cms_entry_take_off: {
        Args: {
          entry_id: string
          entry_type: string
          expected_marker?: string
          lock_token: string
        }
        Returns: string
      }
      cms_entry_title_of: { Args: { content: Json }; Returns: string }
      cms_fields_build_older: {
        Args: { build_id: string; built_at: string }
        Returns: boolean
      }
      cms_fields_discover_claim: {
        Args: {
          build_id: string
          built_at: string
          force?: boolean
          previous_token?: string
          target: Json
        }
        Returns: Json
      }
      cms_fields_discover_fail: {
        Args: { reason: string; target: Json; token: string }
        Returns: boolean
      }
      cms_fields_discover_save: {
        Args: {
          build_id: string
          built_at: string
          edit_path: string
          fields: Json
          target: Json
          token: string
        }
        Returns: string
      }
      cms_fields_discovery: {
        Args: { build_id: string }
        Returns: {
          error: string
          fields: number
          key: string
          scope: string
          status: string
          unconfirmed: number
        }[]
      }
      cms_fields_lock: {
        Args: { create_page: boolean; target: Json }
        Returns: Record<string, unknown>
      }
      cms_fields_merge: {
        Args: {
          fields: Json
          page: string
          scan: string
          scope: string
          target_key: string
        }
        Returns: undefined
      }
      cms_fields_page_marker: { Args: { page: string }; Returns: string }
      cms_fields_prune: { Args: { target: Json }; Returns: number }
      cms_fields_register: {
        Args: {
          build_id: string
          built_at: string
          edit_path: string
          fields: Json
          target: Json
        }
        Returns: string
      }
      cms_form_set_enabled: {
        Args: { form_enabled: boolean; form_key: string }
        Returns: undefined
      }
      cms_form_stats: {
        Args: never
        Returns: {
          form_key: string
          last_at: string
          sources: string[]
          total: number
          unread: number
        }[]
      }
      cms_form_submit: {
        Args: {
          client_hash: string
          client_limit?: number
          client_token: string
          form_key: string
          form_limit?: number
          page_locale: string
          page_path: string
          payload: Json
          search_text: string
          total_limit?: number
          window_seconds?: number
        }
        Returns: {
          status: string
          submission_id: string
        }[]
      }
      cms_invitation_cancel: {
        Args: { invitation: string }
        Returns: undefined
      }
      cms_invitation_create: {
        Args: { invite_email: string; invite_role?: string }
        Returns: {
          expires_at: string
          id: string
          token: string
        }[]
      }
      cms_invitation_finalize: {
        Args: { member: string; member_name: string; token_hash: string }
        Returns: string
      }
      cms_invitation_hash: { Args: { token: string }; Returns: string }
      cms_invitation_inspect: {
        Args: { token_hash: string }
        Returns: {
          account_exists: boolean
          email: string
          expired: boolean
          expires_at: string
          role: string
        }[]
      }
      cms_invitation_rate_check: { Args: never; Returns: undefined }
      cms_invitation_renew: {
        Args: { invitation: string }
        Returns: {
          expires_at: string
          id: string
          token: string
        }[]
      }
      cms_invitation_token: { Args: never; Returns: string }
      cms_invitation_ttl: { Args: never; Returns: string }
      cms_is_focal: { Args: { value: Json }; Returns: boolean }
      cms_item_discard: {
        Args: {
          lock_token?: string
          marker: string
          schema_hash: string
          source?: string
          target: Json
        }
        Returns: Json
      }
      cms_item_drafts: {
        Args: { page_limit?: number; page_offset?: number }
        Returns: {
          draft_updated_at: string
          entry_type: string
          kind: string
          label: string
          live: boolean
          locales: string[]
          target: Json
          total_count: number
        }[]
      }
      cms_item_gaps: {
        Args: {
          basis: string
          doc_id: string
          doc_kind: string
          doc_type: string
          spec: Json
        }
        Returns: {
          address: string
          locale: string
        }[]
      }
      cms_item_gaps_json: { Args: { gaps: Json }; Returns: Json }
      cms_item_hold: {
        Args: { document: string; kind: string; lock_token: string }
        Returns: undefined
      }
      cms_item_labels: {
        Args: { targets: Json }
        Returns: {
          label: string
          target: Json
        }[]
      }
      cms_item_marker: { Args: { document: string }; Returns: string }
      cms_item_new_gaps: {
        Args: { doc_id: string; doc_kind: string; doc_type: string; spec: Json }
        Returns: {
          address: string
          locale: string
        }[]
      }
      cms_item_preview: {
        Args: { schema_hash: string; targets: Json }
        Returns: {
          preview: Json
          target: Json
        }[]
      }
      cms_item_publish: {
        Args: { items: Json; schema_hash: string; source?: string }
        Returns: {
          details: Json
          reason: string
          status: string
          target: Json
        }[]
      }
      cms_item_publish_one: {
        Args: {
          document: string
          entry_type: string
          kind: string
          lock_token: string
          marker: string
          source: string
          spec: Json
          texts_only: boolean
          version: string
        }
        Returns: Json
      }
      cms_item_reason: { Args: { state: string }; Returns: string }
      cms_item_require_spec: {
        Args: { entry_type: string; kind: string; spec: Json }
        Returns: undefined
      }
      cms_item_restore: {
        Args: {
          lock_token?: string
          marker: string
          replace_drafts: boolean
          revision: string
          schema_hash: string
          target: Json
        }
        Returns: Json
      }
      cms_item_unarchive: {
        Args: { marker: string; schema_hash: string; target: Json }
        Returns: Json
      }
      cms_item_version_of: {
        Args: { of_revision: string; target: Json }
        Returns: {
          author: string
          created_at: string
          current: boolean
          legacy: boolean
          locales: string[]
          revision: string
          source: string
          version_id: string
        }[]
      }
      cms_item_version_rows: {
        Args: { doc_kind: string; document: string }
        Returns: {
          author: string
          created_at: string
          current: boolean
          legacy: boolean
          locales: string[]
          revision: string
          version_id: string
        }[]
      }
      cms_item_version_sources: {
        Args: { document: string; version_ids: string[] }
        Returns: {
          source: string
          version_id: string
        }[]
      }
      cms_item_versions: {
        Args: {
          before_at?: string
          before_revision?: string
          page_limit?: number
          target: Json
        }
        Returns: {
          author: string
          created_at: string
          current: boolean
          legacy: boolean
          locales: string[]
          revision: string
          source: string
          total_count: number
          version_id: string
        }[]
      }
      cms_item_write_locale: {
        Args: {
          document: string
          publication_time: string
          target_locale: string
        }
        Returns: boolean
      }
      cms_language_add: {
        Args: {
          code: string
          make_default?: boolean
          name: string
          native_name: string
        }
        Returns: undefined
      }
      cms_language_delete: { Args: { code: string }; Returns: undefined }
      cms_language_documents: {
        Args: { spec: Json }
        Returns: {
          doc_id: string
          doc_kind: string
          doc_rank: number
          doc_type: string
        }[]
      }
      cms_language_readiness: {
        Args: {
          after_id?: string
          after_rank?: number
          code: string
          page_limit?: number
        }
        Returns: {
          doc_id: string
          doc_rank: number
          drafted: number
          entry_type: string
          kind: string
          label: string
          marker: string
          target: Json
          total: number
          total_count: number
          translated: number
        }[]
      }
      cms_language_readiness_marker: {
        Args: { spec_hash: string }
        Returns: string
      }
      cms_language_reorder: { Args: { codes: string[] }; Returns: undefined }
      cms_language_set_active: {
        Args: { active: boolean; code: string }
        Returns: undefined
      }
      cms_language_update: {
        Args: { code: string; name: string; native_name: string }
        Returns: undefined
      }
      cms_locale_is_active: {
        Args: { bootstrap_locale: string; target_locale: string }
        Returns: boolean
      }
      cms_media_create: {
        Args: {
          display_name: string
          height?: number
          storage_path: string
          width?: number
        }
        Returns: string
      }
      cms_media_delete: { Args: { media_id: string }; Returns: undefined }
      cms_media_object: {
        Args: { path: string }
        Returns: {
          mime: string
          size: number
        }[]
      }
      cms_media_of: { Args: { content: Json }; Returns: Json }
      cms_media_path_in_use: { Args: { path: string }; Returns: boolean }
      cms_media_references: {
        Args: { media_ids: string[] }
        Returns: {
          document_id: string
          is_draft: boolean
          locale: string
          media_id: string
          source: string
        }[]
      }
      cms_media_replace: {
        Args: {
          height?: number
          media_id: string
          storage_path: string
          width?: number
        }
        Returns: string
      }
      cms_media_update: {
        Args: {
          default_alt: string
          default_focal?: Json
          display_name: string
          media_id: string
        }
        Returns: undefined
      }
      cms_media_usage: {
        Args: { media_ids?: string[] }
        Returns: {
          entry_id: string
          entry_title: string
          entry_type: string
          is_draft: boolean
          locale: string
          media_id: string
          page_key: string
          source: string
        }[]
      }
      cms_member_status: { Args: { member: string }; Returns: string }
      cms_my_access: {
        Args: never
        Returns: {
          approval_code: string
          display_name: string
          role: string
          status: string
        }[]
      }
      cms_my_access_new_code: { Args: never; Returns: string }
      cms_my_name_set: { Args: { new_name: string }; Returns: string }
      cms_page_check_draft_shape: {
        Args: { next_content: Json; target_locale: string }
        Returns: undefined
      }
      cms_page_check_translation: {
        Args: { next_content: Json; target_locale: string; target_page: string }
        Returns: undefined
      }
      cms_page_get_editable: {
        Args: {
          bootstrap_locale: string
          page_key: string
          page_locale: string
        }
        Returns: {
          base: Json
          default_locale: string
          draft: Json
          draft_updated_at: string
          media: Json
          published: Json
          published_at: string
        }[]
      }
      cms_page_get_localized: {
        Args: {
          bootstrap_locale: string
          page_key: string
          page_locale: string
        }
        Returns: {
          base: Json
          base_published_at: string
          default_locale: string
          locales: string[]
          media: Json
          translation: Json
          translation_published_at: string
        }[]
      }
      cms_page_held_lock: {
        Args: { lock_token: string; page_key: string }
        Returns: string
      }
      cms_page_locale_states: {
        Args: { page_key: string }
        Returns: {
          has_draft: boolean
          locale: string
          published_at: string
        }[]
      }
      cms_page_lock_acquire: { Args: { page_key: string }; Returns: string }
      cms_page_lock_force_unlock: {
        Args: { page_key: string }
        Returns: undefined
      }
      cms_page_lock_heartbeat: {
        Args: { lock_token: string; page_key: string }
        Returns: undefined
      }
      cms_page_lock_release: {
        Args: { lock_token: string; page_key: string }
        Returns: undefined
      }
      cms_page_lock_status: {
        Args: { page_key: string }
        Returns: {
          acquired_at: string
          heartbeat_at: string
          holder_email: string
          is_mine: boolean
          is_stale: boolean
        }[]
      }
      cms_page_lock_ttl: { Args: never; Returns: string }
      cms_page_open_in_editor: {
        Args: { target_page: string }
        Returns: boolean
      }
      cms_page_save_draft: {
        Args: {
          content: Json
          lock_token: string
          page_key: string
          page_locale: string
        }
        Returns: string
      }
      cms_page_text_fits: {
        Args: { address: string; doc: Json; value: Json }
        Returns: boolean
      }
      cms_page_text_target: {
        Args: { address: string; doc: Json }
        Returns: boolean
      }
      cms_page_write_draft: {
        Args: {
          next_content: Json
          target_locale: string
          target_page_id: string
        }
        Returns: string
      }
      cms_primitive_text_keys: { Args: { node: Json }; Returns: string[] }
      cms_recovery_session: { Args: never; Returns: boolean }
      cms_require_permission: {
        Args: { requested: string }
        Returns: undefined
      }
      cms_rich_text_canonical: { Args: { doc: Json }; Returns: Json }
      cms_rich_text_valid: {
        Args: { doc: Json; max_length?: number }
        Returns: boolean
      }
      cms_safe_href: { Args: { raw: string }; Returns: string }
      cms_schema_require: { Args: { expected_hash: string }; Returns: Json }
      cms_schema_sync: {
        Args: {
          next_build_id: string
          next_built_at: string
          next_hash: string
          next_spec: Json
        }
        Returns: string
      }
      cms_schema_try: { Args: { expected_hash: string }; Returns: Json }
      cms_site_settings_save: {
        Args: {
          expected_revision: number
          new_address: string
          new_contact_email: string
          new_contact_phone: string
          new_facebook_url: string
          new_instagram_url: string
          new_logo_media_id: string
          new_site_name: string
          new_telegram_url: string
          new_tiktok_url: string
          new_translations: Json
          new_youtube_url: string
        }
        Returns: number
      }
      cms_site_texts_for: {
        Args: { bootstrap_locale: string; page_locale: string }
        Returns: Json
      }
      cms_site_texts_working: {
        Args: { bootstrap_locale: string; page_locale: string }
        Returns: Json
      }
      cms_text_group_check_shape: {
        Args: { group_id: string; next_content: Json; target_locale: string }
        Returns: undefined
      }
      cms_texts_accepts: {
        Args: {
          address: string
          doc_id: string
          doc_kind: string
          doc_type: string
          original: Json
          spec: Json
          stored: Json
        }
        Returns: {
          leaf: string
          max_length: number
          required: boolean
        }[]
      }
      cms_texts_candidates: {
        Args: {
          doc_id: string
          doc_kind: string
          doc_type: string
          original: Json
          spec: Json
        }
        Returns: {
          address: string
          code_text: string
          items: number[]
          sort_position: number
          stored: Json
        }[]
      }
      cms_texts_check_value: {
        Args: {
          address: string
          doc_id: string
          doc_kind: string
          doc_type: string
          is_original: boolean
          original_content: Json
          spec: Json
          target_key: string
          value: Json
        }
        Returns: undefined
      }
      cms_texts_count: {
        Args: {
          basis?: string
          doc_id: string
          doc_kind: string
          doc_type: string
          spec: Json
          target_locale: string
        }
        Returns: {
          total: number
          translated: number
        }[]
      }
      cms_texts_count_key: {
        Args: {
          basis?: string
          doc_id: string
          doc_kind: string
          spec_hash: string
          target_locale: string
        }
        Returns: string
      }
      cms_texts_counted: {
        Args: {
          basis?: string
          doc_id: string
          doc_kind: string
          doc_type: string
          spec: Json
          spec_hash: string
          target_locale: string
        }
        Returns: {
          total: number
          translated: number
        }[]
      }
      cms_texts_diff: {
        Args: { a: Json; b: Json; prefix?: string }
        Returns: string[]
      }
      cms_texts_document: {
        Args: { schema_hash: string; target: Json; target_locale: string }
        Returns: Json
      }
      cms_texts_entries: {
        Args: {
          archived?: boolean
          entry_type: string
          page_limit?: number
          page_offset?: number
          schema_hash: string
          search?: string
          sort?: string
          target_locale: string
        }
        Returns: {
          archived_at: string
          id: string
          slug: string
          status: string
          title: string
          total: number
          total_count: number
          translated: number
          updated_at: string
        }[]
      }
      cms_texts_export: {
        Args: {
          after_cursor?: string
          only_untranslated: boolean
          page_docs?: number
          schema_hash: string
          selection: Json
          target_locale: string
        }
        Returns: Json
      }
      cms_texts_file_locale: {
        Args: { target_locale: string }
        Returns: string
      }
      cms_texts_file_original: {
        Args: { leaf: string; value: Json }
        Returns: Json
      }
      cms_texts_has_text: { Args: { value: Json }; Returns: boolean }
      cms_texts_import_agreed: {
        Args: {
          doc_items: Json
          marker: string
          overwrite: boolean
          target_locale: string
        }
        Returns: string
      }
      cms_texts_import_apply: {
        Args: {
          docs: Json
          overwrite: boolean
          schema_hash: string
          target_locale: string
        }
        Returns: Json
      }
      cms_texts_import_check: {
        Args: { rows: Json; schema_hash: string; target_locale: string }
        Returns: Json
      }
      cms_texts_import_doc: {
        Args: {
          doc_items: Json
          doc_target: Json
          original: string
          overwrite: boolean
          schema_hash: string
          spec: Json
          target_locale: string
        }
        Returns: Json
      }
      cms_texts_import_kinds: {
        Args: { rows: Json; schema_hash: string; target_locale: string }
        Returns: Json
      }
      cms_texts_import_publish: {
        Args: {
          docs: Json
          overwrite: boolean
          schema_hash: string
          target_locale: string
        }
        Returns: Json
      }
      cms_texts_leaf: {
        Args: {
          document: string
          entry_type: string
          kind: string
          leaf_address: string
          original: Json
          spec: Json
        }
        Returns: Record<string, unknown>
      }
      cms_texts_lock_document: {
        Args: { document: string; kind: string }
        Returns: undefined
      }
      cms_texts_lock_languages: {
        Args: { target_locale: string }
        Returns: string
      }
      cms_texts_may_match: {
        Args: { content: Json; pattern: string; squeezed: string }
        Returns: boolean
      }
      cms_texts_other_changes: {
        Args: {
          document: string
          entry_type: string
          kind: string
          spec: Json
          target_locale: string
        }
        Returns: boolean
      }
      cms_texts_plain: { Args: { value: Json }; Returns: string }
      cms_texts_progress: {
        Args: {
          entry_types?: string[]
          schema_hash: string
          target_locale: string
        }
        Returns: {
          key: string
          kind: string
          total: number
          translated: number
        }[]
      }
      cms_texts_progress_entries: {
        Args: {
          after_id?: string
          batch?: number
          entry_type: string
          schema_hash: string
          target_locale: string
        }
        Returns: {
          docs: number
          last_id: string
          total: number
          translated: number
        }[]
      }
      cms_texts_resolve: {
        Args: { target: Json }
        Returns: Record<string, unknown>
      }
      cms_texts_same: { Args: { a: Json; b: Json }; Returns: boolean }
      cms_texts_schema_groups: {
        Args: { spec: Json }
        Returns: {
          group_key: string
        }[]
      }
      cms_texts_search: {
        Args: {
          include_archived?: boolean
          page_limit?: number
          page_offset?: number
          query: string
          schema_hash: string
          target_locale: string
        }
        Returns: {
          address: string
          kind: string
          leaf: string
          original_text: string
          target: Json
          title: string
          total_count: number
          translation_text: string
        }[]
      }
      cms_texts_set: {
        Args: {
          entries: Json
          expected: Json
          schema_hash: string
          target: Json
          target_locale: string
        }
        Returns: Json
      }
      cms_texts_state: {
        Args: { basis: string; document: string; target_locale: string }
        Returns: Json
      }
      cms_texts_stored_leaves: {
        Args: { doc: Json }
        Returns: {
          address: string
          items: number[]
          node: Json
        }[]
      }
      cms_texts_units: {
        Args: {
          doc_id: string
          doc_kind: string
          doc_type: string
          original: Json
          spec: Json
        }
        Returns: {
          address: string
          code_text: string
          items: number[]
          leaf: string
          max_length: number
          required: boolean
          sort_position: number
          stored: Json
        }[]
      }
      cms_texts_values: {
        Args: {
          basis?: string
          doc_id: string
          doc_kind: string
          doc_type: string
          spec: Json
          target_locale: string
        }
        Returns: {
          address: string
          code_text: string
          counted: boolean
          items: number[]
          leaf: string
          max_length: number
          original: Json
          original_text: string
          required: boolean
          sort_position: number
          translated: boolean
          translation: Json
          translation_text: string
        }[]
      }
      cms_texts_working: {
        Args: { document: string; target_locale: string }
        Returns: Json
      }
      cms_user_approve: {
        Args: { approve_role: string; code: string; target: string }
        Returns: string
      }
      cms_user_email: { Args: { target: string }; Returns: string }
      cms_user_reject: { Args: { target: string }; Returns: undefined }
      cms_user_remove: { Args: { target: string }; Returns: undefined }
      cms_user_set_role: {
        Args: { next_role: string; target: string }
        Returns: undefined
      }
      cms_user_set_status: {
        Args: { next_status: string; target: string }
        Returns: undefined
      }
      cms_user_target: {
        Args: { target: string }
        Returns: {
          approval_attempts: number
          approval_code: string | null
          approved_at: string | null
          approved_by: string | null
          created_at: string
          display_name: string | null
          role: string
          status: string
          updated_at: string
          user_id: string
        }
        SetofOptions: {
          from: "*"
          to: "cms_users"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      cms_users_manage_lock: { Args: never; Returns: undefined }
      cms_users_overview: {
        Args: never
        Returns: {
          created_at: string
          display_name: string
          email: string
          expires_at: string
          id: string
          is_self: boolean
          kind: string
          last_sign_in_at: string
          role: string
          status: string
        }[]
      }
      cms_users_waiting: {
        Args: never
        Returns: {
          invited: number
          pending: number
        }[]
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {},
  },
} as const

