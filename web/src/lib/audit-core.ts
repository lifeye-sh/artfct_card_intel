export type AuditAction =
  | "create"
  | "update"
  | "delete"
  | "batch_update"
  | "rollback"
  | "media_upload"
  | "import_apply"
  | "slang_promote"
  | "pipeline_load"
  | "pipeline_rollback"
  | "pipeline_approve";

export interface AuditableTableConfig {
  schema: string;
  table: string;
  pkColumn: string;
  editableColumns: readonly string[];
  lockableColumns: readonly string[];
}

export const AUDITABLE_TABLES: Record<string, AuditableTableConfig> = {
  "catalog.games": {
    schema: "catalog",
    table: "games",
    pkColumn: "game_code",
    editableColumns: ["game_name", "is_active"],
    lockableColumns: ["game_name", "is_active"],
  },
  "catalog.rarities": {
    schema: "catalog",
    table: "rarities",
    pkColumn: "rarity_id",
    editableColumns: ["rarity_code", "rarity_name_tc", "rarity_name_en", "display_order"],
    lockableColumns: ["rarity_name_tc", "rarity_name_en", "display_order"],
  },
  "catalog.sets": {
    schema: "catalog",
    table: "sets",
    pkColumn: "set_id",
    editableColumns: [
      "set_code",
      "series_era",
      "set_name_primary",
      "set_name_jp",
      "set_name_en",
      "set_name_sc",
      "set_name_tc",
      "release_date",
      "release_year",
      "printed_total",
      "max_card_number",
      "card_count",
      "release_group",
      "cover_image_path",
      "cover_type",
      "symbol_image_path",
      "flagship_priority",
    ],
    lockableColumns: [
      "series_era",
      "set_name_primary",
      "set_name_jp",
      "set_name_en",
      "set_name_sc",
      "set_name_tc",
      "release_date",
      "release_year",
      "release_group",
      "cover_image_path",
      "cover_type",
      "symbol_image_path",
      "flagship_priority",
    ],
  },
  "catalog.cards": {
    schema: "catalog",
    table: "cards",
    pkColumn: "canonical_id",
    editableColumns: [
      "set_id",
      "set_code",
      "name_jp",
      "name_en",
      "name_sc",
      "name_tc",
      "card_number",
      "sort_number",
      "rarity",
      "card_type",
      "illustrator",
      "image_path",
      "concept_id",
    ],
    lockableColumns: [
      "set_id",
      "name_jp",
      "name_en",
      "name_sc",
      "name_tc",
      "card_number",
      "sort_number",
      "rarity",
      "card_type",
      "illustrator",
      "image_path",
    ],
  },
  "catalog.card_variants": {
    schema: "catalog",
    table: "card_variants",
    pkColumn: "variant_canonical_id",
    editableColumns: ["variant_label", "variant_name", "finish", "print_edition", "image_path"],
    lockableColumns: ["variant_label", "variant_name", "finish", "print_edition", "image_path"],
  },
  "catalog.sealed_products": {
    schema: "catalog",
    table: "sealed_products",
    pkColumn: "sealed_canonical_id",
    editableColumns: [
      "product_category",
      "set_id",
      "set_code",
      "series_era",
      "name_jp",
      "name_en",
      "name_sc",
      "name_tc",
      "release_date",
      "release_year",
      "msrp_currency",
      "msrp_amount",
      "packs_count",
      "promo_cards_count",
      "shrink_wrap_standard",
      "image_path",
    ],
    lockableColumns: [
      "product_category",
      "set_id",
      "set_code",
      "series_era",
      "name_jp",
      "name_en",
      "name_sc",
      "name_tc",
      "release_date",
      "release_year",
      "msrp_currency",
      "msrp_amount",
      "packs_count",
      "promo_cards_count",
      "shrink_wrap_standard",
      "image_path",
    ],
  },
  "catalog.sealed_product_aliases": {
    schema: "catalog",
    table: "sealed_product_aliases",
    pkColumn: "alias_id",
    editableColumns: ["sealed_canonical_id", "alias_text", "alias_norm", "alias_type", "language"],
    lockableColumns: ["alias_text", "alias_norm", "alias_type", "language"],
  },
  "catalog.search_aliases": {
    schema: "catalog",
    table: "search_aliases",
    pkColumn: "alias_id",
    editableColumns: ["canonical_id", "national_dex", "alias_text", "alias_norm", "alias_type", "language"],
    lockableColumns: ["alias_text", "alias_norm", "alias_type", "language"],
  },
  "catalog.community_slang_entries": {
    schema: "catalog",
    table: "community_slang_entries",
    pkColumn: "slang_id",
    editableColumns: [
      "game_code",
      "category",
      "canonical_name",
      "display_hint",
      "slang_terms",
      "target_queries",
      "target_set_codes",
      "target_card_numbers",
      "canonical_ids",
      "is_active",
    ],
    lockableColumns: [],
  },
  "price_engine.partner_stores": {
    schema: "price_engine",
    table: "partner_stores",
    pkColumn: "store_id",
    editableColumns: ["store_name", "store_type", "region_code", "district", "ingestion_method", "trust_weight", "status"],
    lockableColumns: ["store_name", "trust_weight", "status"],
  },
  "price_engine.owned_external_sales": {
    schema: "price_engine",
    table: "owned_external_sales",
    pkColumn: "sale_id",
    editableColumns: ["is_outlier"],
    lockableColumns: ["is_outlier"],
  },
  "price_engine.external_card_mappings": {
    schema: "price_engine",
    table: "external_card_mappings",
    pkColumn: "mapping_id",
    editableColumns: ["review_status", "refresh_tier", "external_item_id", "match_confidence"],
    lockableColumns: ["review_status", "refresh_tier"],
  },
  "grading_intel.grading_agency_standards": {
    schema: "grading_intel",
    table: "grading_agency_standards",
    pkColumn: "standard_id",
    editableColumns: [
      "grade_label",
      "front_lr_max_ratio",
      "front_tb_max_ratio",
      "back_centering_max_ratio",
      "corners_tolerance",
      "edges_tolerance",
      "surface_tolerance",
      "official_pop_public",
      "rule_confidence",
      "notes",
    ],
    lockableColumns: ["rule_confidence", "notes"],
  },
  "grading_intel.agency_fee_schedules": {
    schema: "grading_intel",
    table: "agency_fee_schedules",
    pkColumn: "grading_company",
    editableColumns: [
      "base_fee_hkd",
      "shipping_insurance_hkd",
      "declared_value_tiers_json",
      "partner_discount_hkd",
      "turnaround_label",
      "is_estimated",
      "notes",
    ],
    lockableColumns: [],
  },
  "grading_intel.card_population_snapshots": {
    schema: "grading_intel",
    table: "card_population_snapshots",
    pkColumn: "snapshot_id",
    editableColumns: [
      "pop_availability_status",
      "total_graded",
      "pop_grade_10_pristine",
      "pop_grade_10_gem",
      "pop_grade_9_5",
      "pop_grade_9",
      "pop_grade_8_and_below",
      "gem_rate",
      "grades_json",
    ],
    lockableColumns: [
      "pop_availability_status",
      "total_graded",
      "pop_grade_10_pristine",
      "pop_grade_10_gem",
      "pop_grade_9_5",
      "pop_grade_9",
      "pop_grade_8_and_below",
      "gem_rate",
    ],
  },
  "grading_intel.psa_refresh_queue": {
    schema: "grading_intel",
    table: "psa_refresh_queue",
    pkColumn: "queue_id",
    editableColumns: ["priority_score", "status", "last_error"],
    lockableColumns: ["priority_score", "status"],
  },
};

export function resolveAuditableTable(schemaName: string, tableName: string): AuditableTableConfig | null {
  const key = `${schemaName.trim()}.${tableName.trim()}`;
  return AUDITABLE_TABLES[key] ?? null;
}

function stableJsonNormalize(value: unknown): string {
  if (value === undefined) return "null";
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  return JSON.stringify(value);
}

export function diffRecordFields(
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null,
  ignoreFields: readonly string[] = ["updated_at"],
): string[] {
  const ignore = new Set(ignoreFields);
  const keys = new Set<string>([
    ...Object.keys(before ?? {}),
    ...Object.keys(after ?? {}),
  ]);
  const changed: string[] = [];
  for (const key of keys) {
    if (ignore.has(key)) continue;
    const prev = before ? before[key] : undefined;
    const next = after ? after[key] : undefined;
    if (stableJsonNormalize(prev) !== stableJsonNormalize(next)) {
      changed.push(key);
    }
  }
  return changed.sort();
}

export function buildRollbackPlan(input: {
  action: AuditAction;
  schemaName: string;
  tableName: string;
  recordPk: string;
  beforeJson: Record<string, unknown> | null;
  changedFields: string[];
  revertedByLogId: number | null;
}):
  | {
      ok: true;
      strategy: "restore_fields" | "delete_created" | "reinsert_deleted";
      config: AuditableTableConfig;
      restorePatch: Record<string, unknown>;
    }
  | { ok: false; error: string } {
  if (input.revertedByLogId !== null) {
    return { ok: false, error: `该审计记录已被日志 #${input.revertedByLogId} 回滚，禁止重复回滚` };
  }
  if (input.action === "rollback" || input.action === "import_apply") {
    return { ok: false, error: `操作类型 ${input.action} 不支持单条一键回滚` };
  }
  const config = resolveAuditableTable(input.schemaName, input.tableName);
  if (!config) {
    return { ok: false, error: `表 ${input.schemaName}.${input.tableName} 未在允许回滚白名单内` };
  }

  if (input.action === "create" || input.action === "slang_promote") {
    return { ok: true, strategy: "delete_created", config, restorePatch: {} };
  }

  if (!input.beforeJson) {
    return { ok: false, error: "缺少变更前快照（before_json），无法执行回滚" };
  }

  if (input.action === "delete") {
    return {
      ok: true,
      strategy: "reinsert_deleted",
      config,
      restorePatch: { ...input.beforeJson },
    };
  }

  const editableSet = new Set(config.editableColumns);
  const fieldsToRestore =
    input.changedFields.length > 0
      ? input.changedFields.filter((f) => editableSet.has(f))
      : Object.keys(input.beforeJson).filter((f) => editableSet.has(f));

  if (fieldsToRestore.length === 0) {
    return { ok: false, error: "没有可恢复的白名单受控字段" };
  }

  const restorePatch: Record<string, unknown> = {};
  for (const field of fieldsToRestore) {
    restorePatch[field] = input.beforeJson[field] ?? null;
  }
  return { ok: true, strategy: "restore_fields", config, restorePatch };
}
